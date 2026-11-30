import { memo, useCallback, useMemo, useEffect, useLayoutEffect, useState, useRef } from 'react';
import {
  ArrowDownUp,
  Star,
  Camera,
  Check,
  CheckCheck,
  Contact,
  EyeOff,
  FileText,
  LayoutTemplate,
  Loader2,
  MapPin,
  Mic,
  Phone,
  Plus,
  Search,
  Sticker,
  Video,
  X,
} from 'lucide-react';
import { cn, initialsFromName, pastelClassFromString, formatPhone } from '../../lib/utils';
import { tagDot } from '../../lib/tagColors';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../ui/dropdown-menu';
import { useChatStore, DEFAULT_CATEGORY_NAMES } from '../../store/chatStore';
import {
  useContacts,
  useTags,
  useContactTags,
  useLoadMoreContacts,
  useContactSearch,
  useTagContacts,
  useTagCounts,
} from '../../lib/dataHooks';
import { supabase } from '../../lib/supabase';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { conversationsApi } from '../../lib/api';
import { tagIdsByContact } from '../../lib/inboxCache';
import { prefetchMessages } from '../../lib/dataHooks';
import { useQueryClient } from '@tanstack/react-query';

// The list needs each chat's last message and how many inbound messages arrived
// since it was last opened. That used to be two queries per contact, re-run
// every 30s and 5s after any message change — 30+ requests a round with 15
// chats, forever. One page of recent messages answers both for every chat.
const RECENT_MESSAGE_LIMIT = 500;

async function fetchRecentMessages() {
  const { data, error } = await supabase
    .from('whatsapp_messages')
    .select('wa_id, body, created_at, direction, message_type, status')
    .order('created_at', { ascending: false })
    .limit(RECENT_MESSAGE_LIMIT);
  if (error) throw error;
  return data ?? [];
}

// Newer backends send each row's last message (with status) and unread count,
// and realtime keeps both current in the cache; the 500-row recent-messages
// read is then skipped entirely. Older backends don't send unread_count, so
// the list falls back to that read for unread badges.
const serverHasUnread = (contacts) => Boolean(contacts?.length) && 'unread_count' in contacts[0];

// Whichever is newer: the recent-messages read (fallback mode) or the preview
// on the row itself (from the server, then kept live by realtime patches). A
// chat with no messages at all falls back to when it was last seen.
function lastMessageOf(contact, lastMessages) {
  const a = lastMessages[contact.wa_id];
  const b = contact.last_message;
  if (!a) return b ?? null;
  if (!b) return a;
  return Date.parse(b.created_at || 0) > Date.parse(a.created_at || 0) ? b : a;
}

function activityTime(contact, lastMessages) {
  const when = lastMessageOf(contact, lastMessages)?.created_at || contact.last_seen;
  return when ? new Date(when).getTime() : 0;
}

// Unread = the client's messages since our last reply (and since the chat was
// last opened here). Rows come newest first, so once we meet one of ours, the
// client's older messages in that chat have been answered. A send that failed
// never reached them, so it doesn't count as a reply.
function summarise(rows) {
  const lastMessages = {};
  const unreadCounts = {};
  const lastReadCache = {};
  const answered = new Set();
  for (const row of rows) {
    const waId = row.wa_id;
    if (!waId) continue;
    if (!lastMessages[waId]) lastMessages[waId] = row;
    if (answered.has(waId)) continue;
    if (row.direction !== 'inbound') {
      if (row.status !== 'failed') answered.add(waId);
      continue;
    }
    if (!(waId in lastReadCache)) {
      lastReadCache[waId] = localStorage.getItem(`lastRead_${waId}`) || '';
    }
    const lastRead = lastReadCache[waId];
    if (!lastRead || row.created_at > lastRead) {
      unreadCounts[waId] = (unreadCounts[waId] ?? 0) + 1;
    }
  }
  return { lastMessages, unreadCounts };
}

// How a last message reads in the list: media and cards get an icon and a
// label instead of the "[image]"-style placeholder the backend stores.
const PREVIEW = {
  audio: [Mic, 'Voice message'],
  image: [Camera, 'Photo'],
  video: [Video, 'Video'],
  document: [FileText, 'Document'],
  sticker: [Sticker, 'Sticker'],
  location: [MapPin, 'Location'],
  contacts: [Contact, 'Contact'],
  template: [LayoutTemplate, null],
  call_event: [Phone, 'Voice call'],
  voice_call: [Phone, null],
  unsupported: [EyeOff, 'Message WhatsApp did not share'],
};

// "[Template] name" / "[template:name]" is what older template sends stored.
const TEMPLATE_PREFIX_RE = /^\[template:?\s*([^\]]*)\]\s*/i;

function Preview({ msg }) {
  if (!msg) return <span className="italic">No messages yet</span>;
  const type = msg.message_type || 'text';
  const body = msg.body || '';
  const templatePrefix = TEMPLATE_PREFIX_RE.exec(body.trim());
  const placeholder = /^\[(\w+)\]$/.exec(body);
  const [Icon, label] = PREVIEW[type] || (placeholder && PREVIEW[placeholder[1]]) || [null, null];
  let text = placeholder ? '' : body;
  if (type === 'location') text = body.split('\n')[0]?.startsWith('https://') ? '' : body.split('\n')[0];
  if (type === 'contacts') text = body.split(' · ')[0];
  if (type === 'call_event') text = '';
  if (type === 'voice_call') text = body.replace(/^\[Call Button\]\s*/, '');
  if (templatePrefix) {
    const rest = body.trim().slice(templatePrefix[0].length).trim();
    text = rest || `Template: ${templatePrefix[1].trim()}`;
  }
  const outbound = msg.direction !== 'inbound';

  return (
    <span className="flex min-w-0 items-center gap-1">
      {outbound && type !== 'call_event' ? (
        msg.status === 'read' ? (
          <CheckCheck className="h-4 w-4 shrink-0 text-[#53BDEB]" />
        ) : msg.status === 'delivered' ? (
          <CheckCheck className="h-4 w-4 shrink-0 text-[#8696A0]" />
        ) : (
          <Check className="h-4 w-4 shrink-0 text-[#8696A0]" />
        )
      ) : null}
      {Icon ? <Icon className="h-4 w-4 shrink-0 text-[#8696A0]" /> : null}
      <span className="truncate">{text || label || ''}</span>
    </span>
  );
}

// WhatsApp's list time: clock time today, then "Yesterday", the weekday, a date.
function listTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  const startOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(d)) / 86400000);
  if (days === 0) return d.toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (days === 1) return 'Yesterday';
  if (days < 7) return d.toLocaleDateString('en-AU', { weekday: 'long' });
  return d.toLocaleDateString('en-AU', { day: '2-digit', month: '2-digit', year: 'numeric' });
}


const NO_TAGS = [];
// Off-screen rows skip layout and paint (the list can hold 1000 chats); the
// remembered size keeps the scrollbar steady once a row has been seen.
const ROW_STYLE = { contentVisibility: 'auto', containIntrinsicSize: 'auto 73px' };

// Where the list was scrolled to. On a phone the list is unmounted while a
// chat is open; going back must land on the same chat, not the top.
let savedListScrollTop = 0;

/** Grey placeholder rows while chats load, like WhatsApp's. */
function ConversationSkeleton({ rows = 8 }) {
  return (
    <div aria-hidden="true" data-testid="chat-skeleton">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 py-3 pl-3 pr-4">
          <div className="h-[49px] w-[49px] shrink-0 animate-pulse rounded-full bg-gray-200" />
          <div className="min-w-0 flex-1 space-y-2 border-b border-gray-100 pb-3">
            <div className="flex justify-between gap-4">
              <div className="h-3.5 w-2/5 animate-pulse rounded bg-gray-200" />
              <div className="h-3 w-10 animate-pulse rounded bg-gray-100" />
            </div>
            <div className="h-3 w-3/4 animate-pulse rounded bg-gray-100" />
          </div>
        </div>
      ))}
    </div>
  );
}

const ConversationRow = memo(function ConversationRow({
  contact,
  lastMessage,
  unreadCount,
  selected,
  onSelect,
  appliedTags = NO_TAGS,
  isFavourite,
  onToggleFavourite,
  onHover,
}) {
  const name = contact?.name || formatPhone(contact?.wa_id) || 'Unknown';
  const avatarCls = pastelClassFromString(contact?.wa_id ?? contact?.id);

  const time = listTime(lastMessage?.created_at || contact?.last_seen);

  return (
    <button
      type="button"
      style={ROW_STYLE}
      className={cn(
        'group flex w-full items-center gap-3 pl-3 text-left transition-colors',
        selected ? 'bg-[#F0F2F5]' : 'hover:bg-[#F5F6F6]',
      )}
      onClick={() => onSelect(contact.wa_id)}
      onMouseEnter={onHover ? () => onHover(contact.wa_id) : undefined}
    >
      <div
        className={cn(
          'flex h-[49px] w-[49px] shrink-0 items-center justify-center rounded-full text-[15px] font-semibold',
          avatarCls,
        )}
      >
        {initialsFromName(name)}
      </div>
      <div className="min-w-0 flex-1 border-b border-[#E9EDEF] py-3 pr-4">
        <div className="flex items-baseline justify-between gap-2">
          <div className="truncate text-[16px] leading-[21px] text-[#111B21]">{name}</div>
          <div className="flex shrink-0 items-center gap-1.5">
            <span
              role="button"
              tabIndex={-1}
              aria-label={isFavourite ? 'Remove from favourites' : 'Add to favourites'}
              onClick={(e) => {
                e.stopPropagation();
                onToggleFavourite?.(contact.wa_id);
              }}
              className={cn(
                'rounded-full p-0.5 transition-opacity',
                isFavourite
                  ? 'text-[#F5B700] opacity-100'
                  : // Hidden until hover on desktop, but always shown on touch
                    // devices: a hover-revealed clickable child makes iOS need a
                    // second tap to open the chat.
                    'text-[#8696A0] opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100',
              )}
            >
              <Star className="h-3.5 w-3.5" fill={isFavourite ? 'currentColor' : 'none'} />
            </span>
            <span
              className={cn(
                'text-[12px] leading-[14px]',
                unreadCount > 0 ? 'font-medium text-[#1DAA61]' : 'text-[#667781]',
              )}
            >
              {time}
            </span>
          </div>
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <div
            className={cn('min-w-0 flex-1 text-[14px] leading-5', unreadCount > 0 ? 'text-[#111B21]' : 'text-[#667781]')}
          >
            <Preview msg={lastMessage} />
          </div>
          {unreadCount > 0 ? (
            <span className="flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-[#25D366] px-1.5 text-[12px] font-semibold text-white">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          ) : null}
        </div>
        {appliedTags.length > 0 ? (
          <div className="mt-1 flex items-center gap-2 overflow-hidden">
            {appliedTags.slice(0, 3).map((tag) => (
              <span key={tag.id} className="inline-flex min-w-0 items-center gap-1 text-[11.5px] text-[#667781]">
                <span {...tagDot(tag.color, 'h-2 w-2 shrink-0 rounded-full')} />
                <span className="truncate">{tag.name}</span>
              </span>
            ))}
            {appliedTags.length > 3 ? (
              <span className="text-[11.5px] text-[#667781]">+{appliedTags.length - 3}</span>
            ) : null}
          </div>
        ) : null}
      </div>
    </button>
  );
});

export function ConversationList({ className }) {
  const search = useChatStore((s) => s.search);
  const debouncedSearch = useDebouncedValue(search, 300);
  const setSearch = useChatStore((s) => s.setSearch);
  const filter = useChatStore((s) => s.conversationFilter);
  const sort = useChatStore((s) => s.sort);
  const tagFilter = useChatStore((s) => s.tagFilter);
  const setTagFilter = useChatStore((s) => s.setTagFilter);
  const categoryTagIds = useChatStore((s) => s.categoryTagIds);
  const setCategoryTagIds = useChatStore((s) => s.setCategoryTagIds);
  const selectedWaId = useChatStore((s) => s.selectedWaId);
  const setSelectedWaId = useChatStore((s) => s.setSelectedWaId);
  const setFilter = useChatStore((s) => s.setFilter);
  const setSort = useChatStore((s) => s.setSort);
  const favouriteWaIds = useChatStore((s) => s.favouriteWaIds);
  const toggleFavourite = useChatStore((s) => s.toggleFavourite);
  const queryClient = useQueryClient();

  const contactsQ = useContacts();
  const more = useLoadMoreContacts();
  const searchQ = useContactSearch(debouncedSearch);
  const tagsQ = useTags();
  const contactTagsQ = useContactTags();
  const tagChatsQ = useTagContacts(tagFilter);

  // Category chips: the labels chosen with "+", or by default Enrolled, New
  // Lead, Prospect, Follow Up and CNP (matched by name).
  const allTags = useMemo(() => (Array.isArray(tagsQ.data) ? tagsQ.data : []), [tagsQ.data]);
  const categories = useMemo(() => {
    const byId = new Map(allTags.map((t) => [t.id, t]));
    if (categoryTagIds) return categoryTagIds.map((id) => byId.get(id)).filter(Boolean);
    const norm = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    return DEFAULT_CATEGORY_NAMES.map((name) => allTags.find((t) => norm(t.name) === name)).filter(Boolean);
  }, [allTags, categoryTagIds]);
  const tagCountsQ = useTagCounts(categories.map((t) => t.id));
  const toggleCategory = useCallback(
    (id) => {
      const current = categories.map((t) => t.id);
      const next = current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
      setCategoryTagIds(next);
      if (!next.includes(tagFilter)) setTagFilter(null);
    },
    [categories, setCategoryTagIds, tagFilter, setTagFilter],
  );
  const contacts = contactsQ.data;
  const serverUnread = serverHasUnread(contacts);
  const hasContacts = Boolean(contacts?.length);
  const [fallbackUnread, setFallbackUnread] = useState({});
  const [lastMessages, setLastMessages] = useState({});
  // Fallback mode: chats opened here since the recent-messages read last ran,
  // so their badge clears straight away.
  const [readOverrides, setReadOverrides] = useState({});

  // Fallback (older backend only): previews and unread counts for every chat
  // from one page of recent messages. It no longer runs on every list change —
  // only on load, when the tab comes back, every 2 minutes, and a few seconds
  // after a burst of activity.
  const inFlightRef = useRef(false);
  const refreshUnreadCounts = useCallback(async () => {
    if (inFlightRef.current || document.hidden) return;
    inFlightRef.current = true;
    try {
      const { lastMessages: messages, unreadCounts: counts } = summarise(await fetchRecentMessages());
      setFallbackUnread(counts);
      setLastMessages(messages);
      setReadOverrides({});
    } catch (err) {
      console.error('Failed to load conversation previews:', err);
    } finally {
      inFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (serverUnread || !hasContacts) return undefined;
    refreshUnreadCounts();
    const interval = setInterval(refreshUnreadCounts, 120000);
    const onVisible = () => {
      if (!document.hidden) refreshUnreadCounts();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [serverUnread, hasContacts, refreshUnreadCounts]);

  // Fallback: realtime patches the list in place, which bumps dataUpdatedAt.
  // Re-read unread counts once per burst, trailing.
  const firstUpdateRef = useRef(true);
  useEffect(() => {
    if (serverUnread || !contactsQ.dataUpdatedAt) return undefined;
    if (firstUpdateRef.current) {
      firstUpdateRef.current = false;
      return undefined;
    }
    const t = setTimeout(refreshUnreadCounts, 4000);
    return () => clearTimeout(t);
  }, [serverUnread, contactsQ.dataUpdatedAt, refreshUnreadCounts]);

  // Server mode reads the (realtime-patched) count on each row; fallback mode
  // uses the recent-messages read, minus chats opened since it ran.
  const unreadCounts = useMemo(() => {
    const out = {};
    if (serverUnread) {
      for (const c of contacts ?? []) {
        const n = Number(c.unread_count) || 0;
        if (n > 0) out[c.wa_id] = n;
      }
    } else {
      for (const [waId, n] of Object.entries(fallbackUnread)) {
        if (n > 0 && !readOverrides[waId]) out[waId] = n;
      }
    }
    return out;
  }, [serverUnread, contacts, fallbackUnread, readOverrides]);

  // Tag chips per contact, computed once per tags/contact_tags change instead
  // of filtering contact_tags inside every row. Arrays stay identical while
  // the data is unchanged, so memoised rows don't re-render.
  const tagsByContact = useMemo(() => {
    const byId = new Map((tagsQ.data ?? []).map((t) => [t.id, t]));
    const out = new Map();
    for (const [contactId, ids] of tagIdsByContact(contactTagsQ.data)) {
      const list = (tagsQ.data ?? []).filter((t) => ids.has(t.id) && byId.has(t.id));
      if (list.length) out.set(contactId, list);
    }
    return out;
  }, [tagsQ.data, contactTagsQ.data]);

  // Warm a chat's newest page on hover so it opens instantly.
  const prefetchTimerRef = useRef(null);
  const onHover = useCallback(
    (waId) => {
      clearTimeout(prefetchTimerRef.current);
      prefetchTimerRef.current = setTimeout(() => {
        const state = queryClient.getQueryState(['whatsapp_messages', waId]);
        if (state?.data && Date.now() - state.dataUpdatedAt < 30000) return;
        queryClient.prefetchQuery({
          queryKey: ['whatsapp_messages', waId],
          queryFn: () => prefetchMessages(queryClient, waId),
          staleTime: 30000,
        });
      }, 150);
    },
    [queryClient],
  );
  useEffect(() => () => clearTimeout(prefetchTimerRef.current), []);

  const items = useMemo(() => {
    let list = [...(contactsQ.data ?? [])];

    if (debouncedSearch) {
      const q = debouncedSearch.toLowerCase();
      list = list.filter((c) => {
        const name = (c.name || '').toLowerCase();
        const phone = formatPhone(c.wa_id || c.phone || '').toLowerCase();
        return name.includes(q) || phone.includes(q);
      });
      // Plus matches from the server: chats not loaded on this device yet.
      const have = new Set(list.map((c) => c.wa_id));
      for (const c of searchQ.data ?? []) if (c?.wa_id && !have.has(c.wa_id)) list.push(c);
    }

    // Filter by filter type
    if (filter === 'unread') {
      list = list.filter((c) => (unreadCounts[c.wa_id] ?? 0) > 0);
    } else if (filter === 'favourites') {
      list = list.filter((c) => favouriteWaIds.has(c.wa_id));
    }

    // Filter by label/tag
    if (tagFilter) {
      // The label's chats from the server too (not only the loaded ones).
      const have = new Set(list.map((c) => c.wa_id));
      for (const c of tagChatsQ.data ?? []) if (c?.wa_id && !have.has(c.wa_id)) list.push(c);
      const taggedContactIds = new Set(
        (contactTagsQ.data ?? [])
          .filter((ct) => ct.tag_id === tagFilter)
          .map((ct) => ct.contact_id),
      );
      list = list.filter(
        (c) => taggedContactIds.has(c.id) || (Array.isArray(c.tags) && c.tags.includes(tagFilter)),
      );
    }

    // Sort list from the toolbar controls. Activity times are worked out once
    // per row, not once per comparison.
    const times = new Map(list.map((c) => [c, activityTime(c, lastMessages)]));
    list.sort((a, b) => {
      const aUnread = unreadCounts[a.wa_id] ?? 0;
      const bUnread = unreadCounts[b.wa_id] ?? 0;
      const aTime = times.get(a);
      const bTime = times.get(b);

      if (sort === 'unread') {
        if (aUnread !== bUnread) return bUnread - aUnread;
        return bTime - aTime;
      }

      if (sort === 'oldest') {
        return aTime - bTime;
      }

      return bTime - aTime;
    });

    return list;
  }, [contactsQ.data, searchQ.data, tagChatsQ.data, debouncedSearch, filter, unreadCounts, lastMessages, sort, tagFilter, contactTagsQ.data, favouriteWaIds]);

  // A tall screen the loaded chats don't fill can't be scrolled, so keep
  // loading pages until it is (or there are no more).
  const listRef = useRef(null);
  // Back from a chat: put the list where it was, once the rows are there.
  const restoredRef = useRef(false);
  const hasRows = items.length > 0;
  useLayoutEffect(() => {
    const el = listRef.current;
    if (restoredRef.current || !el || !hasRows) return;
    el.scrollTop = savedListScrollTop;
    restoredRef.current = true;
  }, [hasRows]);
  useEffect(() => {
    const el = listRef.current;
    if (!el || debouncedSearch || tagFilter || !more.hasMore || more.loading) return;
    if (el.scrollHeight - el.clientHeight < 600) more.loadMore();
  }, [items.length, debouncedSearch, tagFilter, more]);

  const totalUnreadChats = useMemo(
    () => Object.values(unreadCounts).filter((n) => n > 0).length,
    [unreadCounts],
  );

  const onSelect = useCallback(
    (waId) => {
      setSelectedWaId(waId);
      // Mark as read when selected
      localStorage.setItem(`lastRead_${waId}`, new Date().toISOString());
      if (serverUnread) {
        queryClient.setQueryData(['whatsapp_contacts'], (list) =>
          Array.isArray(list)
            ? list.map((c) => (c.wa_id === waId && c.unread_count ? { ...c, unread_count: 0 } : c))
            : list,
        );
      } else {
        setReadOverrides((prev) => (prev[waId] ? prev : { ...prev, [waId]: true }));
      }
    },
    [setSelectedWaId, serverUnread, queryClient],
  );

  // Server read state: tell the backend when the open chat has been seen —
  // on open and whenever a new message lands in it. Fire-and-forget; an older
  // backend without the route just leaves the local fallback in charge.
  const selectedActivity = useMemo(() => {
    const c = (contacts ?? []).find((x) => x.wa_id === selectedWaId);
    return c ? c.last_message?.created_at || c.last_message_at || '' : null;
  }, [contacts, selectedWaId]);
  useEffect(() => {
    if (!serverUnread || !selectedWaId || selectedActivity === null) return undefined;
    const t = setTimeout(() => {
      queryClient.setQueryData(['whatsapp_contacts'], (list) =>
        Array.isArray(list)
          ? list.map((c) => (c.wa_id === selectedWaId && c.unread_count ? { ...c, unread_count: 0 } : c))
          : list,
      );
      conversationsApi.markRead(selectedWaId).catch(() => {});
    }, 500);
    return () => clearTimeout(t);
  }, [serverUnread, selectedWaId, selectedActivity, queryClient]);

  // Don't auto-select - let user choose which conversation to open

  return (
    <div className={cn('flex h-full flex-col border-r border-[#E9EDEF] bg-white', className || 'w-[320px]')}>
      <div className="shrink-0 px-3 pb-2 pt-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#54656F]" />
          <input
            placeholder="Search name or number"
            className="h-9 w-full rounded-lg border-0 bg-[#F0F2F5] pl-11 pr-9 text-[14px] text-[#111B21] placeholder:text-[#667781] focus:outline-none focus:ring-2 focus:ring-[#25D366]/30"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search ? (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-[#54656F] hover:bg-black/[0.06]"
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>
        <div className="mt-2.5 flex items-center gap-2">
          <div className="-mx-1 flex min-w-0 flex-1 items-center gap-2 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {[
              { value: 'all', label: 'All' },
              { value: 'unread', label: 'Unread' },
              { value: 'favourites', label: 'Favourites' },
            ].map((opt) => {
              const active = tagFilter
                ? false
                : opt.value === 'all'
                  ? filter !== 'unread' && filter !== 'favourites'
                  : filter === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    setTagFilter(null);
                    setFilter(opt.value);
                  }}
                  className={cn(
                    'shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-[14px] transition-colors',
                    active ? 'bg-[#E7FCE3] text-[#008069]' : 'bg-[#F0F2F5] text-[#54656F] hover:bg-[#E9EDEF]',
                  )}
                >
                  {opt.label}
                  {opt.value === 'unread' && totalUnreadChats ? ` ${totalUnreadChats}` : ''}
                </button>
              );
            })}
            {categories.map((tag) => {
              const active = tagFilter === tag.id;
              const n = tagCountsQ.data?.[tag.id];
              return (
                <button
                  key={tag.id}
                  type="button"
                  onClick={() => {
                    setFilter('all');
                    setTagFilter(active ? null : tag.id);
                  }}
                  className={cn(
                    'shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-[14px] transition-colors',
                    active ? 'bg-[#E7FCE3] text-[#008069]' : 'bg-[#F0F2F5] text-[#54656F] hover:bg-[#E9EDEF]',
                  )}
                  data-testid="category-chip"
                >
                  {tag.name}
                  {n ? <span className="ml-1 opacity-70">{n}</span> : null}
                </button>
              );
            })}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Add or remove categories"
                  title="Add or remove categories"
                  className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full bg-[#F0F2F5] text-[#54656F] hover:bg-[#E9EDEF]"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="max-h-80 w-56 overflow-y-auto">
                <div className="px-3 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                  Categories
                </div>
                {allTags.length === 0 ? (
                  <div className="px-3 py-2 text-[13px] text-gray-500">No labels yet. Create them in Labels.</div>
                ) : (
                  allTags.map((tag) => {
                    const on = categories.some((t) => t.id === tag.id);
                    return (
                      <DropdownMenuItem
                        key={tag.id}
                        onSelect={(e) => {
                          e.preventDefault();
                          toggleCategory(tag.id);
                        }}
                      >
                        <Check className={cn('mr-2 h-4 w-4', on ? 'opacity-100' : 'opacity-0')} />
                        <span {...tagDot(tag.color, 'mr-2 h-2.5 w-2.5 rounded-full')} />
                        <span className="truncate">{tag.name}</span>
                      </DropdownMenuItem>
                    );
                  })
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <div className="shrink-0">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Sort chats"
                  title="Sort chats"
                  className="flex h-8 w-8 items-center justify-center rounded-full text-[#54656F] hover:bg-black/[0.06]"
                >
                  <ArrowDownUp className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <div className="px-3 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wide text-gray-400">Sort</div>
                {[
                  { value: 'newest', label: 'Newest first' },
                  { value: 'oldest', label: 'Oldest first' },
                  { value: 'unread', label: 'Unread first' },
                ].map((opt) => (
                  <DropdownMenuItem key={opt.value} onClick={() => setSort(opt.value)}>
                    <Check className={cn('mr-2 h-4 w-4', sort === opt.value ? 'opacity-100' : 'opacity-0')} />
                    {opt.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-hidden">
        {contactsQ.isLoading ? (
          <ConversationSkeleton />
        ) : items.length === 0 &&
          ((debouncedSearch && searchQ.isFetching) || (tagFilter && tagChatsQ.isFetching)) ? (
          <ConversationSkeleton rows={3} />
        ) : items.length === 0 ? (
          <div className="px-8 py-12 text-center text-[14px] text-[#667781]">
            {search
              ? 'No chats match your search'
              : tagFilter
                ? 'No chats in this category'
                : filter === 'unread'
                  ? 'No unread chats'
                  : 'No chats yet'}
          </div>
        ) : (
          <div
            ref={listRef}
            className="h-full overflow-auto"
            onScroll={(e) => {
              // Near the bottom: the next page of older chats.
              const el = e.currentTarget;
              if (restoredRef.current) savedListScrollTop = el.scrollTop;
              if (!debouncedSearch && !tagFilter && more.hasMore && el.scrollHeight - el.scrollTop - el.clientHeight < 600) {
                more.loadMore();
              }
            }}
          >
            {items.map((contact) => (
              <ConversationRow
                key={contact.wa_id || contact.id}
                contact={contact}
                lastMessage={lastMessageOf(contact, lastMessages)}
                unreadCount={unreadCounts[contact.wa_id] ?? 0}
                selected={contact.wa_id === selectedWaId}
                onSelect={onSelect}
                appliedTags={(contact.id && tagsByContact.get(contact.id)) || NO_TAGS}
                isFavourite={favouriteWaIds.has(contact.wa_id)}
                onToggleFavourite={toggleFavourite}
                onHover={onHover}
              />
            ))}
            {!debouncedSearch && !tagFilter && more.hasMore ? <ConversationSkeleton rows={3} /> : null}
          </div>
        )}
      </div>
    </div>
  );
}
