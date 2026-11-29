import { useCallback, useMemo, useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { ENV } from './env';
import { supabase } from './supabase';
import { mockDb } from './mockData';
import { tagsApi, instagramApi, conversationsApi, studentApi } from './api';
import { useAuthStore } from '../store/authStore';
import {
  compareMessages,
  dedupeMessages,
  isTempMessage,
  mergeLatestPage,
  prependOlderPage,
  sortMessages,
} from './inboxCache';

async function fromSupabase(table, opts = {}) {
  const q = supabase.from(table).select(opts.select ?? '*');
  const { data, error } = opts.limit ? await q.limit(opts.limit) : await q;
  if (error) throw error;
  return data;
}

export function useProfiles({ limit } = {}) {
  return useQuery({
    queryKey: ['profiles', limit],
    queryFn: async () =>
      ENV.USE_MOCK ? mockDb.profiles.slice(0, limit ?? mockDb.profiles.length) : fromSupabase('profiles', { limit }),
  });
}

export function useActivityLogs({ limit } = {}) {
  return useQuery({
    queryKey: ['activity_logs', limit],
    queryFn: async () =>
      ENV.USE_MOCK
        ? mockDb.activity_logs.slice(0, limit ?? mockDb.activity_logs.length)
        : fromSupabase('activity_logs', { limit }),
  });
}

export function useAutomations() {
  return useQuery({
    queryKey: ['automations'],
    queryFn: async () => (ENV.USE_MOCK ? mockDb.automations : fromSupabase('automations')),
  });
}

export function useRules() {
  return useQuery({
    queryKey: ['rules'],
    queryFn: async () => (ENV.USE_MOCK ? mockDb.rules : fromSupabase('rules')),
  });
}

export function useContacts() {
  return useQuery({
    queryKey: ['whatsapp_contacts'],
    // Realtime patches this list in place (see WhatsApp.jsx), so it rarely
    // needs a refetch; remounting the inbox shows the cached list instantly.
    staleTime: 60000,
    gcTime: 30 * 60 * 1000,
    queryFn: async () => {
      if (ENV.USE_MOCK) return mockDb.contacts;
      // Route through workspace-scoped backend endpoint instead of hitting
      // whatsapp_contacts directly with the anon key — backend enforces
      // workspace isolation via @require_workspace.
      const data = await conversationsApi.list();
      return Array.isArray(data) ? data : (data?.data ?? []);
    },
  });
}

export function useTags() {
  return useQuery({
    queryKey: ['tags'],
    queryFn: async () => (ENV.USE_MOCK ? mockDb.tags : tagsApi.list()),
  });
}

export function useContactTags() {
  return useQuery({
    queryKey: ['contact_tags'],
    queryFn: async () => (ENV.USE_MOCK ? mockDb.contact_tags : tagsApi.listContactTags()),
  });
}

// Normalise AU/international phone into a Meta wa_id: digits only, +61 stripped to 61.
function normaliseWaId(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  // AU local "0XXXXXXXXX" -> "61XXXXXXXXX"
  if (digits.startsWith('0') && digits.length === 10) return '61' + digits.slice(1);
  return digits;
}

export function useCreateContact() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload) => {
      const wsId = useAuthStore.getState().profile?.workspace_id;
      if (!wsId) throw new Error('Workspace is not available for this session');

      const waId = normaliseWaId(payload.phone);
      if (!waId) throw new Error('Enter a valid phone number');

      const fullName = `${payload.first_name ?? ''} ${payload.last_name ?? ''}`.trim() || null;
      const metadata = {};
      if (payload.email) metadata.email = payload.email;
      if (payload.notes) metadata.notes = payload.notes;
      if (payload.first_name) metadata.first_name = payload.first_name;
      if (payload.last_name) metadata.last_name = payload.last_name;

      if (ENV.USE_MOCK) {
        const record = {
          id: crypto.randomUUID(),
          workspace_id: wsId,
          wa_id: waId,
          phone: payload.phone,
          name: fullName,
          first_name: payload.first_name || null,
          last_name: payload.last_name || null,
          email: payload.email || null,
          notes: payload.notes || null,
          status: 'active',
          metadata,
          first_seen: new Date().toISOString(),
          last_seen: new Date().toISOString(),
        };
        mockDb.contacts.unshift(record);
        return record;
      }

      // Upsert into whatsapp_contacts so the contact appears in the same list
      // that Contacts page renders and the chat conversation list reads from.
      const { data, error } = await supabase
        .from('whatsapp_contacts')
        .upsert(
          {
            workspace_id: wsId,
            wa_id: waId,
            phone: payload.phone,
            name: fullName,
            source: 'manual',
            metadata,
            first_seen: new Date().toISOString(),
            last_seen: new Date().toISOString(),
          },
          { onConflict: 'workspace_id,wa_id' },
        )
        .select('*')
        .single();

      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['whatsapp_contacts'] });
      toast.success('Contact saved');
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : 'Failed to save contact';
      toast.error(msg);
    },
  });
}

export function useAudiences() {
  return useQuery({
    queryKey: ['audiences'],
    queryFn: async () => (ENV.USE_MOCK ? mockDb.audiences : fromSupabase('audiences')),
  });
}

// Removed useConversations() - no conversations table exists

// A chat opens on its newest page and loads older pages on scroll-up, so a
// long history no longer costs a full read (and a full re-read every poll).
export const MESSAGE_PAGE_SIZE = 50;
const WINDOW_MS = 24 * 60 * 60 * 1000;
// The 24h window is worked out from the newest inbound message; if the newest
// page holds none but is itself younger than 24h, keep reading back (bounded)
// so the composer never shows "window closed" for a chat that is open.
const WINDOW_FILL_MAX_PAGES = 8;

const messagesMetaKey = (waId) => ['whatsapp_messages_meta', waId];

// Double-quoted so the timestamp's ':' and '+' are taken literally by PostgREST.
const pgq = (v) => `"${String(v).replace(/"/g, '\\"')}"`;

async function fetchMessagePage(waId, before) {
  const wsId = useAuthStore.getState().profile?.workspace_id;
  let q = supabase.from('whatsapp_messages').select('*').eq('wa_id', waId);
  // RLS scopes it anyway; the explicit filter lets the planner use the
  // (workspace_id, wa_id, created_at) index.
  if (wsId) q = q.eq('workspace_id', wsId);
  if (before?.created_at) {
    q = before.id
      ? q.or(
          `created_at.lt.${pgq(before.created_at)},and(created_at.eq.${pgq(before.created_at)},id.lt.${pgq(before.id)})`,
        )
      : q.lt('created_at', before.created_at);
  }
  const { data, error } = await q
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(MESSAGE_PAGE_SIZE + 1);
  if (error) {
    console.error('Error fetching messages:', error);
    throw error;
  }
  const rows = data ?? [];
  const hasMore = rows.length > MESSAGE_PAGE_SIZE;
  return { rows: rows.slice(0, MESSAGE_PAGE_SIZE).reverse(), hasMore };
}

const oldestSaved = (rows) => (rows ?? []).find((m) => !isTempMessage(m)) ?? null;

function windowNeedsOlder(rows, hasOlder) {
  if (!hasOlder) return false;
  if ((rows ?? []).some((m) => m.direction === 'inbound')) return false;
  const oldest = oldestSaved(rows);
  const t = oldest?.created_at ? Date.parse(oldest.created_at) : 0;
  return Boolean(t) && Date.now() - t < WINDOW_MS;
}

export function useMessages(waId) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: ['whatsapp_messages', waId],
    enabled: Boolean(waId),
    // Realtime INSERT/UPDATE events stream into this cache key, and a socket
    // that reconnects triggers a refetch, so this is only a slow safety net.
    // A refetch reads just the newest page and merges it.
    refetchInterval: 300000,
    refetchIntervalInBackground: false,
    staleTime: 30000,
    gcTime: 600000, // reopening a chat within 10 min shows it instantly
    queryFn: () => prefetchMessages(qc, waId),
  });
}

/**
 * The newest page of a chat merged into whatever is cached, plus enough older
 * pages to know the 24h window. Shared by useMessages and hover prefetch.
 */
export async function prefetchMessages(qc, waId) {
  if (!waId) return [];
  if (ENV.USE_MOCK) return mockDb.messages.filter((m) => m.wa_id === waId);

  const page = await fetchMessagePage(waId);
  const prev = qc.getQueryData(['whatsapp_messages', waId]);
  const prevMeta = qc.getQueryData(messagesMetaKey(waId));
  const { rows: merged, keptOlder } = mergeLatestPage(prev, page.rows, page.hasMore);
  let rows = merged;
  let hasOlder = keptOlder ? (prevMeta?.hasOlder ?? true) : page.hasMore;

  for (let i = 0; i < WINDOW_FILL_MAX_PAGES && windowNeedsOlder(rows, hasOlder); i += 1) {
    const older = await fetchMessagePage(waId, oldestSaved(rows));
    rows = prependOlderPage(rows, older.rows);
    hasOlder = older.hasMore;
  }
  // Realtime rows (or a new placeholder) that landed while we were reading.
  const latest = qc.getQueryData(['whatsapp_messages', waId]);
  if (latest && latest !== prev && rows.length) {
    const have = new Set(rows.map((m) => m.id));
    const newest = rows[rows.length - 1];
    const extra = latest.filter(
      (m) => !have.has(m.id) && (isTempMessage(m) || compareMessages(m, newest) > 0),
    );
    if (extra.length) rows = dedupeMessages(sortMessages([...rows, ...extra]));
  }
  qc.setQueryData(messagesMetaKey(waId), { hasOlder });
  return rows;
}

/**
 * Older-history paging for a chat whose newest page useMessages loaded.
 * loadOlder() prepends one page; loadAll() keeps going (bounded) — used by
 * in-chat search and jump-to-quoted so they still see the whole thread.
 */
export function useOlderMessages(waId) {
  const qc = useQueryClient();
  const metaQ = useQuery({
    queryKey: messagesMetaKey(waId),
    queryFn: () => qc.getQueryData(messagesMetaKey(waId)) ?? { hasOlder: false },
    enabled: false,
    staleTime: Infinity,
  });
  const [loadingOlder, setLoadingOlder] = useState(false);
  const inFlight = useRef(null);

  const loadOlder = useCallback(async () => {
    if (!waId || ENV.USE_MOCK) return false;
    if (inFlight.current) return inFlight.current;
    const run = (async () => {
      const meta = qc.getQueryData(messagesMetaKey(waId));
      const rows = qc.getQueryData(['whatsapp_messages', waId]);
      if (!meta?.hasOlder || !rows) return false;
      setLoadingOlder(true);
      try {
        const older = await fetchMessagePage(waId, oldestSaved(rows));
        qc.setQueryData(['whatsapp_messages', waId], (cur) => prependOlderPage(cur ?? [], older.rows));
        qc.setQueryData(messagesMetaKey(waId), { hasOlder: older.hasMore });
        return older.hasMore;
      } catch (err) {
        toast.error(err?.message || 'Could not load older messages');
        return false;
      } finally {
        setLoadingOlder(false);
        inFlight.current = null;
      }
    })();
    inFlight.current = run;
    return run;
  }, [qc, waId]);

  // until(rows) -> true stops early (e.g. the message we want is loaded).
  const loadAll = useCallback(
    async (until, maxPages = 40) => {
      for (let i = 0; i < maxPages; i += 1) {
        const rows = qc.getQueryData(['whatsapp_messages', waId]);
        if (until?.(rows ?? [])) return true;
        const more = await loadOlder();
        if (!more) return Boolean(until?.(qc.getQueryData(['whatsapp_messages', waId]) ?? []));
      }
      return false;
    },
    [qc, waId, loadOlder],
  );

  const hasOlder = Boolean(metaQ.data?.hasOlder);
  return useMemo(() => ({ hasOlder, loadingOlder, loadOlder, loadAll }), [hasOlder, loadingOlder, loadOlder, loadAll]);
}

/**
 * Messages quoted by the loaded page but sitting further back in history, so
 * a reply's quote still shows its text without loading the whole thread.
 */
export function useQuotedMessages(waId, messages) {
  const missing = useMemo(() => {
    const have = new Set();
    for (const m of messages ?? []) if (m.wa_message_id) have.add(m.wa_message_id);
    const want = new Set();
    for (const m of messages ?? []) if (m.reply_to && !have.has(m.reply_to)) want.add(m.reply_to);
    return [...want].sort();
  }, [messages]);
  return useQuery({
    queryKey: ['whatsapp_quoted', waId, missing.join(',')],
    enabled: Boolean(waId) && missing.length > 0 && !ENV.USE_MOCK,
    staleTime: Infinity,
    gcTime: 600000,
    placeholderData: (prev) => prev,
    queryFn: async () => {
      const wsId = useAuthStore.getState().profile?.workspace_id;
      let q = supabase
        .from('whatsapp_messages')
        .select('*')
        .eq('wa_id', waId)
        .in('wa_message_id', missing.slice(0, 100));
      if (wsId) q = q.eq('workspace_id', wsId);
      const { data, error } = await q;
      if (error) throw error;
      return data ?? [];
    },
  });
}

export function useStudent(waId) {
  return useQuery({
    queryKey: ['student', waId],
    enabled: Boolean(waId),
    staleTime: 300000, // LMS data changes slowly; cache 5 min
    gcTime: 600000,
    retry: 1,
    queryFn: () => studentApi.get(waId),
  });
}

export function useInstagramContacts() {
  return useQuery({
    queryKey: ['instagram_contacts'],
    queryFn: async () => {
      if (ENV.USE_MOCK) return [];
      return instagramApi.getConversations(50);
    },
  });
}

export function useInstagramMessages(igUserId) {
  return useQuery({
    queryKey: ['instagram_messages', igUserId],
    enabled: Boolean(igUserId),
    refetchInterval: 30000,
    staleTime: 10000,
    queryFn: async () => {
      if (!igUserId) return [];
      if (ENV.USE_MOCK) return [];
      return instagramApi.getMessages(igUserId);
    },
  });
}

// -- Instagram Comments hooks -------------------------------------------------

export function useComments({ postId, status } = {}) {
  return useQuery({
    queryKey: ['instagram_comments', postId, status],
    staleTime: 15000,
    refetchInterval: 60000,
    queryFn: async () => {
      if (ENV.USE_MOCK) return [];
      const result = await instagramApi.listComments({ post_id: postId, status });
      return Array.isArray(result) ? result : (result?.data ?? []);
    },
  });
}

export function useMentions() {
  return useQuery({
    queryKey: ['instagram_mentions'],
    staleTime: 15000,
    refetchInterval: 60000,
    queryFn: async () => {
      if (ENV.USE_MOCK) return [];
      const result = await instagramApi.listMentions();
      return Array.isArray(result) ? result : (result?.data ?? []);
    },
  });
}

export function useInstagramPosts() {
  return useQuery({
    queryKey: ['instagram_posts'],
    staleTime: 60000,
    queryFn: async () => {
      if (ENV.USE_MOCK) return [];
      const result = await instagramApi.listPosts();
      return Array.isArray(result) ? result : (result?.data ?? []);
    },
  });
}

export function useReplyToComment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ commentId, message }) => instagramApi.replyToComment({ commentId, message }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['instagram_comments'] });
      toast.success('Reply sent');
    },
    onError: (err) => toast.error(err.message || 'Failed to send reply'),
  });
}

export function useHideComment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (commentId) => instagramApi.hideComment(commentId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['instagram_comments'] });
      toast.success('Comment hidden');
    },
    onError: (err) => toast.error(err.message || 'Failed to hide comment'),
  });
}

export function useUnhideComment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (commentId) => instagramApi.unhideComment(commentId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['instagram_comments'] });
      toast.success('Comment unhidden');
    },
    onError: (err) => toast.error(err.message || 'Failed to unhide comment'),
  });
}

export function useDeleteComment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (commentId) => instagramApi.deleteComment(commentId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['instagram_comments'] });
      toast.success('Comment deleted');
    },
    onError: (err) => toast.error(err.message || 'Failed to delete comment'),
  });
}
