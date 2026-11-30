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
  isTempMessage,
  mergeLatestPage,
  prependOlderPage,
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

// The chat list works like WhatsApp's:
//  * the list as last seen is kept on this device (per workspace) and shown
//    the moment the inbox opens;
//  * after that the server is only asked what changed since (?since=), which
//    is a handful of chats rather than all of them;
//  * with nothing on the device, the 25 newest chats load first and more load
//    as the list is scrolled (useLoadMoreContacts).
// Cleared on sign-out (clearDeviceInboxCache).
const CONTACTS_STORE_PREFIX = 'wa_contacts_v2_';
const CONTACTS_STORE_MAX = 400;
export const CONTACTS_PAGE_SIZE = 25;
const contactsMetaKey = ['whatsapp_contacts_meta'];

function readStoredContacts(workspaceId) {
  if (!workspaceId) return null;
  try {
    localStorage.removeItem('wa_contacts_v1_' + workspaceId); // replaced by v2
    const raw = localStorage.getItem(CONTACTS_STORE_PREFIX + workspaceId);
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed?.contacts) && parsed.contacts.length ? parsed : null;
  } catch {
    return null;
  }
}

// Saving up to 400 chats is a large synchronous JSON write; doing it on every
// page loaded while scrolling froze the list. Writes are coalesced and done
// once things are quiet.
const _pendingContactWrites = new Map(); // workspaceId -> { contacts, meta, timer }

function writeStoredContacts(workspaceId, contacts, meta) {
  if (!workspaceId || !Array.isArray(contacts)) return;
  const pending = _pendingContactWrites.get(workspaceId);
  if (pending) clearTimeout(pending.timer);
  const run = () => {
    _pendingContactWrites.delete(workspaceId);
    const idle = typeof window !== 'undefined' && window.requestIdleCallback;
    if (idle) idle(() => writeStoredContactsNow(workspaceId, contacts, meta), { timeout: 3000 });
    else writeStoredContactsNow(workspaceId, contacts, meta);
  };
  _pendingContactWrites.set(workspaceId, { timer: setTimeout(run, 1500) });
}

function writeStoredContactsNow(workspaceId, contacts, meta) {
  try {
    let list = contacts.slice(0, CONTACTS_STORE_MAX);
    let trimmed = list.length < contacts.length;
    const save = () => JSON.stringify({ contacts: list, meta: trimmed ? { ...meta, trimmed: true } : meta });
    let json = save();
    // Stay well inside the browser's storage quota.
    while (json.length > 1_000_000 && list.length > 50) {
      list = list.slice(0, Math.floor(list.length / 2));
      trimmed = true;
      json = save();
    }
    localStorage.setItem(CONTACTS_STORE_PREFIX + workspaceId, json);
  } catch {
    /* quota or private mode: the inbox just loads from the server */
  }
}

/** Newest activity of a chat, for ordering the merged list. */
function contactActivity(c) {
  const t = Date.parse(c?.last_message_at || c?.last_message?.created_at || c?.last_seen || '') || 0;
  return t;
}

/** Upsert `updates` into `list` by wa_id, newest activity first. */
export function mergeContacts(list, updates) {
  const byId = new Map((list ?? []).map((c) => [c.wa_id, c]));
  for (const u of updates ?? []) {
    if (!u?.wa_id) continue;
    byId.set(u.wa_id, { ...(byId.get(u.wa_id) || {}), ...u });
  }
  return [...byId.values()].sort((x, y) => contactActivity(y) - contactActivity(x));
}

export function clearDeviceInboxCache() {
  // A save still waiting must not bring the list back after sign-out.
  for (const { timer } of _pendingContactWrites.values()) clearTimeout(timer);
  _pendingContactWrites.clear();
  try {
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const key = localStorage.key(i);
      if (
        key &&
        (key.startsWith('wa_contacts_') || key.startsWith('wa_status_v1_') || key.startsWith(MSG_STORE_PREFIX))
      ) {
        localStorage.removeItem(key);
      }
    }
  } catch {
    /* ignore */
  }
}

export async function syncContacts(qc, workspaceId) {
  const cached = qc.getQueryData(['whatsapp_contacts']);
  const meta = qc.getQueryData(contactsMetaKey) || readStoredContacts(workspaceId)?.meta || null;

  const firstPage = async () => {
    const page = await conversationsApi.page({ limit: CONTACTS_PAGE_SIZE });
    if (!page.syncAt) {
      // Backend without sync support: the old full list.
      const data = await conversationsApi.list();
      const list = Array.isArray(data) ? data : (data?.data ?? []);
      qc.setQueryData(contactsMetaKey, { syncAt: null, hasMore: false });
      return list;
    }
    // A fresh start: the newest page; older chats load as the list scrolls.
    const list = mergeContacts([], page.items);
    const next = {
      syncAt: page.syncAt,
      hasMore: page.hasMore,
      nextBefore: page.nextBefore,
      nextBeforeWaId: page.nextBeforeWaId,
    };
    qc.setQueryData(contactsMetaKey, next);
    writeStoredContacts(workspaceId, list, next);
    return list;
  };

  if (!cached?.length || !meta?.syncAt) return firstPage();
  const delta = await conversationsApi.since(meta.syncAt);
  if (delta.full || !delta.syncAt) return firstPage();
  const list = delta.items.length ? mergeContacts(cached, delta.items) : cached;
  const next = { ...meta, syncAt: delta.syncAt };
  qc.setQueryData(contactsMetaKey, next);
  writeStoredContacts(workspaceId, list, next);
  return list;
}

export function useContacts() {
  const workspaceId = useAuthStore((st) => st.profile?.workspace_id);
  const qc = useQueryClient();
  return useQuery({
    queryKey: ['whatsapp_contacts'],
    // Realtime patches this list in place (see WhatsApp.jsx); a refetch only
    // asks for what changed, so it is cheap.
    staleTime: 60000,
    gcTime: 30 * 60 * 1000,
    // The device's saved list renders at once; dated 0 so it syncs at once.
    initialData: () => {
      if (ENV.USE_MOCK) return undefined;
      const stored = readStoredContacts(workspaceId);
      if (stored && !qc.getQueryData(contactsMetaKey)) qc.setQueryData(contactsMetaKey, stored.meta || null);
      return stored?.contacts;
    },
    initialDataUpdatedAt: 0,
    queryFn: async () => {
      if (ENV.USE_MOCK) return mockDb.contacts;
      // Workspace-scoped backend endpoint (@require_workspace), never the
      // contacts table directly.
      return syncContacts(qc, workspaceId);
    },
  });
}

/**
 * Older chats, a page at a time, as the list is scrolled down.
 * { hasMore, loading, loadMore }
 */
export function useLoadMoreContacts() {
  const qc = useQueryClient();
  const workspaceId = useAuthStore((st) => st.profile?.workspace_id);
  const metaQ = useQuery({ queryKey: contactsMetaKey, queryFn: () => null, enabled: false, staleTime: Infinity });
  const [loading, setLoading] = useState(false);
  const inFlight = useRef(false);
  const meta = metaQ.data;
  const loadMore = useCallback(async () => {
    const m = qc.getQueryData(contactsMetaKey);
    if (inFlight.current || !m?.hasMore || ENV.USE_MOCK) return;
    inFlight.current = true;
    setLoading(true);
    try {
      let before = m.nextBefore;
      let beforeWaId = m.nextBeforeWaId;
      if (!before && !beforeWaId) {
        // Trimmed device list: continue from the oldest chat it holds.
        const list = qc.getQueryData(['whatsapp_contacts']) ?? [];
        const oldest = list[list.length - 1];
        before = oldest?.last_seen || null;
        beforeWaId = oldest?.wa_id || null;
      }
      const page = await conversationsApi.page({ limit: CONTACTS_PAGE_SIZE, before, beforeWaId });
      const list = mergeContacts(qc.getQueryData(['whatsapp_contacts']) ?? [], page.items);
      const next = {
        ...(qc.getQueryData(contactsMetaKey) || {}),
        hasMore: page.hasMore,
        nextBefore: page.nextBefore,
        nextBeforeWaId: page.nextBeforeWaId,
        trimmed: false,
      };
      qc.setQueryData(['whatsapp_contacts'], list);
      qc.setQueryData(contactsMetaKey, next);
      writeStoredContacts(workspaceId, list, next);
    } catch (e) {
      console.error('Loading more chats failed:', e);
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, [qc, workspaceId]);
  return { hasMore: Boolean(meta?.hasMore), loading, loadMore };
}

/** Chats carrying a label (category chip), from the server: not only loaded ones. */
export function useTagContacts(tagId) {
  return useQuery({
    queryKey: ['whatsapp_contacts_tag', tagId],
    enabled: Boolean(tagId) && !ENV.USE_MOCK,
    staleTime: 30000,
    queryFn: async () => (await conversationsApi.page({ limit: 200, tag: tagId })).items,
  });
}

/** {tag_id: count} for the category chips. */
export function useTagCounts(tagIds) {
  const ids = [...(tagIds || [])].sort();
  return useQuery({
    queryKey: ['whatsapp_tag_counts', ids.join(',')],
    enabled: ids.length > 0 && !ENV.USE_MOCK,
    staleTime: 60000,
    queryFn: () => conversationsApi.tagCounts(ids),
  });
}

/** Server-side chat search, so chats not loaded on this device are found too. */
export function useContactSearch(q) {
  const term = (q || '').trim();
  return useQuery({
    queryKey: ['whatsapp_contacts_search', term],
    enabled: term.length >= 2 && !ENV.USE_MOCK,
    staleTime: 30000,
    queryFn: async () => (await conversationsApi.page({ limit: 50, q: term })).items,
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

// The newest messages of the chats opened most recently, kept on this device
// so reopening one shows it at once, before the network answers (like
// WhatsApp). Per workspace; the last MSG_STORE_CHATS chats, MSG_STORE_PER_CHAT
// messages each, without the bulky OCR / image-understanding text.
const MSG_STORE_PREFIX = 'wa_msgs_v1_';
const MSG_STORE_CHATS = 30;
const MSG_STORE_PER_CHAT = 50;
const MSG_STORE_DROP = ['media_text', 'media_summary'];

function readStoredMessages(workspaceId, waId) {
  if (!workspaceId || !waId) return undefined;
  try {
    const raw = localStorage.getItem(`${MSG_STORE_PREFIX}${workspaceId}_${waId}`);
    const rows = raw ? JSON.parse(raw) : null;
    return Array.isArray(rows) && rows.length ? rows : undefined;
  } catch {
    return undefined;
  }
}

function writeStoredMessages(workspaceId, waId, rows) {
  if (!workspaceId || !waId || !Array.isArray(rows)) return;
  try {
    const keep = rows
      .filter((m) => !String(m.id || '').startsWith('temp_'))
      .slice(-MSG_STORE_PER_CHAT)
      .map((m) => {
        const out = { ...m };
        for (const k of MSG_STORE_DROP) delete out[k];
        return out;
      });
    const indexKey = `${MSG_STORE_PREFIX}${workspaceId}_index`;
    let index = [];
    try {
      index = JSON.parse(localStorage.getItem(indexKey) || '[]');
    } catch {
      index = [];
    }
    index = [waId, ...index.filter((w) => w !== waId)];
    for (const old of index.slice(MSG_STORE_CHATS)) localStorage.removeItem(`${MSG_STORE_PREFIX}${workspaceId}_${old}`);
    index = index.slice(0, MSG_STORE_CHATS);
    localStorage.setItem(`${MSG_STORE_PREFIX}${workspaceId}_${waId}`, JSON.stringify(keep));
    localStorage.setItem(indexKey, JSON.stringify(index));
  } catch {
    /* quota: this chat is just not kept on the device */
  }
}

export function useMessages(waId) {
  const qc = useQueryClient();
  const workspaceId = useAuthStore((st) => st.profile?.workspace_id);
  return useQuery({
    queryKey: ['whatsapp_messages', waId],
    enabled: Boolean(waId),
    // The chat as last seen on this device shows at once; dated 0 so the
    // newest page is read straight away and merged in.
    initialData: () => (ENV.USE_MOCK ? undefined : readStoredMessages(workspaceId, waId)),
    initialDataUpdatedAt: 0,
    // Realtime INSERT/UPDATE events stream into this cache key, and a socket
    // that reconnects triggers a refetch, so this is only a slow safety net.
    // A refetch reads just the newest page and merges it.
    refetchInterval: 300000,
    refetchIntervalInBackground: false,
    staleTime: 30000,
    gcTime: 600000, // reopening a chat within 10 min shows it instantly
    queryFn: async () => {
      const rows = await prefetchMessages(qc, waId);
      writeStoredMessages(workspaceId, waId, rows);
      return rows;
    },
  });
}

/**
 * The newest page of a chat merged into whatever is cached, plus enough older
 * pages to know the 24h window. Shared by useMessages and hover prefetch.
 */
export async function prefetchMessages(qc, waId) {
  if (!waId) return [];
  if (ENV.USE_MOCK) return mockDb.messages.filter((m) => m.wa_id === waId);

  const key = ['whatsapp_messages', waId];
  const page = await fetchMessagePage(waId);
  const pageNewest = page.rows.length ? page.rows[page.rows.length - 1] : null;
  // Merge against the cache as it is now. Called again after the window-fill
  // reads below, so rows that arrived meanwhile (realtime inserts, an older
  // page the reader scrolled to, a new placeholder) are not overwritten.
  const mergeWithCache = () => {
    const meta = qc.getQueryData(messagesMetaKey(waId));
    const cur = qc.getQueryData(key);
    const { rows, keptOlder } = mergeLatestPage(cur, page.rows, page.hasMore, meta?.contiguousUpTo ?? null);
    return { cur, rows, hasOlder: keptOlder ? (meta?.hasOlder ?? true) : page.hasMore };
  };
  let { cur: mergedFrom, rows, hasOlder } = mergeWithCache();

  const fill = [];
  let fillHasMore = hasOlder;
  for (let i = 0; i < WINDOW_FILL_MAX_PAGES && windowNeedsOlder(rows, hasOlder); i += 1) {
    const older = await fetchMessagePage(waId, oldestSaved(rows));
    fill.push(...older.rows);
    rows = prependOlderPage(rows, older.rows);
    hasOlder = older.hasMore;
    fillHasMore = older.hasMore;
  }
  if (qc.getQueryData(key) !== mergedFrom) {
    const again = mergeWithCache();
    rows = fill.length ? prependOlderPage(again.rows, fill) : again.rows;
    hasOlder = again.hasOlder;
    // The fill pages reach further back than anything the cache held.
    const fillOldest = fill.length ? fill.reduce((o, m) => (compareMessages(m, o) < 0 ? m : o)) : null;
    if (fillOldest && oldestSaved(rows)?.id === fillOldest.id) hasOlder = fillHasMore;
  }
  qc.setQueryData(messagesMetaKey(waId), {
    hasOlder,
    // Everything from the oldest loaded row up to here came from page reads.
    contiguousUpTo: pageNewest ?? qc.getQueryData(messagesMetaKey(waId))?.contiguousUpTo ?? null,
  });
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
    // One page read at a time per chat; a read still running for the chat the
    // user just left must not answer for this one.
    if (inFlight.current?.waId === waId) return inFlight.current.run;
    const meta = qc.getQueryData(messagesMetaKey(waId));
    const rows = qc.getQueryData(['whatsapp_messages', waId]);
    if (!meta?.hasOlder || !rows) return false;
    const run = (async () => {
      setLoadingOlder(true);
      try {
        const cursor = oldestSaved(rows);
        const older = await fetchMessagePage(waId, cursor);
        // A refetch that dropped the older region meanwhile would leave this
        // page hanging below a gap; keep it only if it still joins the thread.
        const cur = qc.getQueryData(['whatsapp_messages', waId]);
        if (!cur || !cur.some((m) => m.id === cursor?.id)) return Boolean(qc.getQueryData(messagesMetaKey(waId))?.hasOlder);
        qc.setQueryData(['whatsapp_messages', waId], (c) => prependOlderPage(c ?? [], older.rows));
        qc.setQueryData(messagesMetaKey(waId), (m) => ({ ...m, hasOlder: older.hasMore }));
        return older.hasMore;
      } catch (err) {
        toast.error(err?.message || 'Could not load older messages');
        return false;
      } finally {
        if (inFlight.current?.run === run) {
          inFlight.current = null;
          setLoadingOlder(false);
        }
      }
    })();
    inFlight.current = { waId, run };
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
