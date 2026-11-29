// Pure helpers for keeping the inbox's React Query caches up to date from
// realtime events and paged fetches, without refetching whole lists.
//
// Cache shapes (unchanged from before, so every existing setQueryData caller
// keeps working):
//   ['whatsapp_messages', waId]  -> ascending array of message rows
//   ['whatsapp_contacts']        -> array of conversation/contact rows

export const isTempMessage = (m) => String(m?.id ?? '').startsWith('temp_');

const ts = (m) => {
  const t = m?.created_at ? Date.parse(m.created_at) : NaN;
  return Number.isFinite(t) ? t : 0;
};

// Postgres keeps microseconds; Date.parse stops at milliseconds. Two rows in
// the same millisecond must still sort the way the keyset query sorts them, or
// a page boundary can fall between them and drop one from the cache.
const tsMicro = (m) => {
  const s = m?.created_at;
  const ms = s ? Date.parse(s) : NaN;
  if (!Number.isFinite(ms)) return 0;
  const frac = /\.(\d+)/.exec(String(s));
  const micro = frac ? Number(`${frac[1]}000000`.slice(3, 6)) : 0;
  return ms * 1000 + micro;
};

// Keyset order: (created_at, id). Same order the page query uses.
export function compareMessages(a, b) {
  const d = tsMicro(a) - tsMicro(b);
  if (d) return d;
  const ai = String(a?.id ?? '');
  const bi = String(b?.id ?? '');
  return ai < bi ? -1 : ai > bi ? 1 : 0;
}

/**
 * Same three-way dedup the full-history fetch used to do (id, then
 * body+created_at+direction twice over), on an ascending array. Optimistic
 * temp_ rows are left to ChatWindow's own placeholder logic.
 */
export function dedupeMessages(rows) {
  const seenIds = new Set();
  const seenContent = new Set();
  const out = [];
  for (const msg of rows) {
    if (!msg) continue;
    if (msg.id) {
      if (seenIds.has(msg.id)) continue;
    }
    const body = (msg.body || '').trim() || '[no body]';
    const contentKey = `${body}_${msg.created_at}_${msg.direction}_${msg.wa_id}`;
    if (!isTempMessage(msg) && seenContent.has(contentKey)) continue;
    if (msg.id) seenIds.add(msg.id);
    if (!isTempMessage(msg)) seenContent.add(contentKey);
    out.push(msg);
  }
  return out;
}

export function sortMessages(rows) {
  return [...rows].sort(compareMessages);
}

/**
 * Merge a freshly fetched newest page into what the cache already holds.
 * Keeps older pages the user scrolled back to, messages that arrived over
 * realtime after the page was read, and optimistic placeholders. If the cache
 * and the page don't overlap (more than a page arrived while the chat was
 * closed), the old rows are dropped so the thread never shows a silent gap.
 *
 * Returns { rows, keptOlder } — keptOlder tells the caller whether the
 * previously loaded older region survived (so its "has older" flag still holds).
 */
// An optimistic placeholder gives way once its saved row is in the page: same
// Meta id, or the same text saved shortly after it was typed (the rule
// ChatWindow uses to hide it). Unmatched ones are kept a while for a slow save.
const TEMP_MAX_AGE_MS = 10 * 60 * 1000;
function tempSuperseded(temp, saved) {
  if (Date.now() - ts(temp) > TEMP_MAX_AGE_MS) return true;
  return saved.some((m) => {
    if (m.direction !== 'outbound') return false;
    if (temp.wa_message_id && m.wa_message_id === temp.wa_message_id) return true;
    const gap = ts(m) - ts(temp);
    return m.body === temp.body && gap > -5000 && gap < 120000;
  });
}

// `contiguousUpTo` is the newest row of the last page actually fetched for
// this chat: rows up to it are known to be gap-free. Rows above it may have
// come in over realtime after a dropped socket (or while the inbox was
// closed), so they can't prove the older region joins the new page. Pass null
// when it is unknown (older region is then dropped); leave it out to fall back
// to the cache's newest row.
export function mergeLatestPage(prev, page, pageHasMore, contiguousUpTo) {
  const fresh = page ?? [];
  if (!prev?.length) return { rows: dedupeMessages(sortMessages(fresh)), keptOlder: false };
  const temps = prev.filter((m) => isTempMessage(m) && !tempSuperseded(m, fresh));
  const saved = prev.filter((m) => !isTempMessage(m));
  const frontier = contiguousUpTo === undefined ? saved[saved.length - 1] : contiguousUpTo;
  if (!fresh.length) {
    // The chat had no messages when the page was read. Keep unsent
    // placeholders and rows that arrived over realtime after that read.
    const late = contiguousUpTo === undefined ? [] : saved.filter((m) => !frontier || compareMessages(m, frontier) > 0);
    return { rows: dedupeMessages(sortMessages([...late, ...temps])), keptOlder: false };
  }
  const oldest = fresh[0];
  const newest = fresh[fresh.length - 1];
  const overlaps = !pageHasMore || Boolean(frontier && compareMessages(frontier, oldest) >= 0);
  const older = overlaps && pageHasMore ? saved.filter((m) => compareMessages(m, oldest) < 0) : [];
  const newer = saved.filter((m) => compareMessages(m, newest) > 0);
  return {
    rows: dedupeMessages(sortMessages([...older, ...fresh, ...newer, ...temps])),
    keptOlder: older.length > 0,
  };
}

/** Prepend an older page (ascending) to the cached rows. */
export function prependOlderPage(prev, older) {
  return dedupeMessages(sortMessages([...(older ?? []), ...(prev ?? [])]));
}

/**
 * Add one realtime INSERT to a chat's cached thread. Returns the same array
 * when the row is already there (so React Query doesn't notify observers).
 */
export function insertMessage(prev, row) {
  if (!prev) return prev;
  const exists = prev.some((m) => {
    if (m.id && row.id && m.id === row.id) return true;
    return (
      !isTempMessage(m) &&
      m.body === row.body &&
      m.created_at === row.created_at &&
      m.direction === row.direction &&
      m.wa_id === row.wa_id
    );
  });
  if (exists) return prev;
  // Our own send: the saved row replaces its on-screen placeholder (temp_ id,
  // same text) instead of showing next to it until the next refetch.
  if (row.direction === 'outbound') {
    const i = prev.findIndex((m) => isTempMessage(m) && m.body === row.body);
    if (i !== -1) return sortMessages(prev.map((m, j) => (j === i ? row : m)));
  }
  const last = prev[prev.length - 1];
  // The common case: the new row is the newest, so append without a sort.
  if (!last || compareMessages(last, row) <= 0) return [...prev, row];
  return sortMessages([...prev, row]);
}

/** Merge a realtime UPDATE (status ticks, reactions, pins, edits) by id. */
export function updateMessage(prev, row) {
  if (!prev || !row?.id) return prev;
  let changed = false;
  const next = prev.map((m) => {
    if (m.id !== row.id) return m;
    changed = true;
    return { ...m, ...row };
  });
  return changed ? next : prev;
}

const messagePreview = (row) => ({
  body: row.body ?? null,
  created_at: row.created_at,
  direction: row.direction,
  message_type: row.message_type ?? 'text',
  status: row.status ?? null,
});

/**
 * Reflect a new message on its conversation row: preview, activity time and
 * (when the server sends unread_count) the unread badge. Returns
 * { list, found } — found=false means the contact isn't in the cached list
 * (a brand-new chat, or one this user can't see) and the caller should
 * refetch the list rather than guess.
 */
export function applyMessageToContacts(list, row, { openWaId } = {}) {
  if (!Array.isArray(list) || !row?.wa_id) return { list, found: false };
  const idx = list.findIndex((c) => c.wa_id === row.wa_id);
  if (idx === -1) return { list, found: false };
  const c = list[idx];
  const prevAt = c.last_message?.created_at || c.last_message_at;
  if (prevAt && row.created_at && Date.parse(prevAt) > Date.parse(row.created_at)) {
    return { list, found: true }; // an older message arriving late
  }
  const next = { ...c, last_message: messagePreview(row), last_message_at: row.created_at };
  const inbound = row.direction === 'inbound';
  if (inbound) {
    next.last_inbound_at = row.created_at;
    next.last_seen = row.created_at;
  }
  if ('unread_count' in c) {
    if (inbound) next.unread_count = row.wa_id === openWaId ? 0 : (Number(c.unread_count) || 0) + 1;
    else if (row.status !== 'failed') next.unread_count = 0; // our reply answers them
  }
  const out = list.slice();
  out[idx] = next;
  return { list: out, found: true };
}

/** Keep a conversation row's preview tick in step with a status UPDATE. */
export function applyStatusToContacts(list, row) {
  if (!Array.isArray(list) || !row?.wa_id) return list;
  const idx = list.findIndex((c) => c.wa_id === row.wa_id);
  if (idx === -1) return list;
  const c = list[idx];
  const lm = c.last_message;
  // The list endpoint and realtime may format the same timestamp differently.
  const sameTime = lm && (lm.created_at === row.created_at || Date.parse(lm.created_at) === Date.parse(row.created_at));
  if (!lm || !sameTime || lm.direction !== row.direction || lm.status === row.status) return list;
  const out = list.slice();
  out[idx] = { ...c, last_message: { ...lm, status: row.status ?? lm.status } };
  return out;
}

/**
 * Merge a whatsapp_contacts realtime row into the cached list. The list rows
 * carry computed fields (last_message, unread_count) the table row doesn't,
 * so this merges rather than replaces. Returns { list, found }.
 */
export function mergeContactRow(list, row) {
  if (!Array.isArray(list) || !row?.wa_id) return { list, found: false };
  const idx = list.findIndex((c) => c.wa_id === row.wa_id);
  if (idx === -1) return { list, found: false };
  const merged = { ...list[idx], ...row };
  // A table row never carries these; don't let an explicit null from a
  // future column wipe what the list endpoint computed.
  for (const k of ['last_message', 'unread_count']) {
    if (row[k] == null && list[idx][k] != null) merged[k] = list[idx][k];
  }
  const out = list.slice();
  out[idx] = merged;
  return { list: out, found: true };
}

/** One pass over contact_tags: contact id -> Set of tag ids. */
export function tagIdsByContact(contactTags) {
  const map = new Map();
  for (const ct of contactTags ?? []) {
    if (!ct?.contact_id) continue;
    let s = map.get(ct.contact_id);
    if (!s) map.set(ct.contact_id, (s = new Set()));
    s.add(ct.tag_id);
  }
  return map;
}

/** tag id -> number of listed contacts carrying it. O(contacts + contactTags). */
export function countContactsPerTag(contacts, contactTags) {
  const ids = new Set((contacts ?? []).map((c) => c.id).filter(Boolean));
  const counts = {};
  for (const [contactId, tagIds] of tagIdsByContact(contactTags)) {
    if (!ids.has(contactId)) continue;
    for (const t of tagIds) counts[t] = (counts[t] ?? 0) + 1;
  }
  return counts;
}
