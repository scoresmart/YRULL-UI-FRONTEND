import { describe, it, expect } from 'vitest';
import {
  applyMessageToContacts,
  applyStatusToContacts,
  countContactsPerTag,
  dedupeMessages,
  insertMessage,
  mergeContactRow,
  mergeLatestPage,
  prependOlderPage,
  updateMessage,
} from '../../lib/inboxCache';

const at = (min) => new Date(Date.UTC(2026, 10, 1, 10, min)).toISOString();
const msg = (id, min, extra = {}) => ({
  id,
  wa_id: '61400',
  body: `m${id}`,
  direction: 'inbound',
  created_at: at(min),
  ...extra,
});

describe('mergeLatestPage', () => {
  it('uses the page as-is for an empty cache', () => {
    const page = [msg('b', 2), msg('a', 1)];
    expect(mergeLatestPage(undefined, page, false).rows.map((m) => m.id)).toEqual(['a', 'b']);
  });

  it('keeps older pages the reader loaded when the new page overlaps them', () => {
    const prev = [msg('1', 1), msg('2', 2), msg('3', 3)];
    const page = [msg('3', 3), msg('4', 4)];
    const { rows, keptOlder } = mergeLatestPage(prev, page, true);
    expect(rows.map((m) => m.id)).toEqual(['1', '2', '3', '4']);
    expect(keptOlder).toBe(true);
  });

  it('drops cached rows that do not overlap the page, so there is no silent gap', () => {
    const prev = [msg('1', 1), msg('2', 2)];
    const page = [msg('8', 8), msg('9', 9)];
    const { rows, keptOlder } = mergeLatestPage(prev, page, true);
    expect(rows.map((m) => m.id)).toEqual(['8', '9']);
    expect(keptOlder).toBe(false);
  });

  it('keeps realtime rows newer than the page and unsent placeholders', () => {
    // A placeholder typed just now (stale ones are dropped after 10 minutes).
    const temp = {
      ...msg('temp_1', 6, { direction: 'outbound', body: 'hello' }),
      created_at: new Date().toISOString(),
    };
    const prev = [msg('3', 3), msg('5', 5), temp];
    const page = [msg('3', 3), msg('4', 4)];
    expect(mergeLatestPage(prev, page, false).rows.map((m) => m.id)).toEqual(['3', '4', '5', 'temp_1']);
  });

  it('does not trust realtime rows above the last fetched page to prove overlap', () => {
    // Fetched up to 2, then the socket dropped; 3..9 were missed and 10
    // arrived over realtime. The new page (8..10) must not be joined to 1..2.
    const prev = [msg('1', 1), msg('2', 2), msg('10', 10)];
    const page = [msg('8', 8), msg('9', 9), msg('10', 10)];
    const { rows, keptOlder } = mergeLatestPage(prev, page, true, msg('2', 2));
    expect(rows.map((m) => m.id)).toEqual(['8', '9', '10']);
    expect(keptOlder).toBe(false);
  });

  it('keeps the older region when the last fetched page reaches the new one', () => {
    const prev = [msg('1', 1), msg('2', 2), msg('3', 3), msg('5', 5)];
    const page = [msg('3', 3), msg('4', 4), msg('5', 5)];
    const { rows, keptOlder } = mergeLatestPage(prev, page, true, msg('3', 3));
    expect(rows.map((m) => m.id)).toEqual(['1', '2', '3', '4', '5']);
    expect(keptOlder).toBe(true);
  });

  it('drops the older region when nothing is known about what was fetched', () => {
    const prev = [msg('1', 1), msg('3', 3)];
    const page = [msg('3', 3), msg('4', 4)];
    expect(mergeLatestPage(prev, page, true, null).rows.map((m) => m.id)).toEqual(['3', '4']);
  });

  it('keeps a realtime row that arrived after an empty first read', () => {
    const prev = [msg('r1', 5)];
    expect(mergeLatestPage(prev, [], false, null).rows.map((m) => m.id)).toEqual(['r1']);
  });

  it('orders rows in the same millisecond by microseconds, like the keyset query', () => {
    const a = { ...msg('z', 1), created_at: '2026-11-01T10:01:00.123100+00:00' };
    const b = { ...msg('a', 1), created_at: '2026-11-01T10:01:00.123900+00:00' };
    // Cache holds a (older by microseconds); the page starts at b.
    const { rows } = mergeLatestPage([msg('0', 0), a, b], [b, msg('c', 2)], true, b);
    expect(rows.map((m) => m.id)).toEqual(['0', 'z', 'a', 'c']);
  });

  it('drops a placeholder once its saved row is in the page', () => {
    const prev = [msg('temp_1', 5, { direction: 'outbound', body: 'hello' })];
    const page = [msg('s1', 5, { direction: 'outbound', body: 'hello' })];
    expect(mergeLatestPage(prev, page, false).rows.map((m) => m.id)).toEqual(['s1']);
  });
});

describe('message cache updates', () => {
  it('appends a realtime insert, ignoring duplicates', () => {
    const prev = [msg('1', 1)];
    const next = insertMessage(prev, msg('2', 2));
    expect(next.map((m) => m.id)).toEqual(['1', '2']);
    expect(insertMessage(next, msg('2', 2))).toBe(next);
  });

  it('does not create a thread for a chat that was never opened', () => {
    expect(insertMessage(undefined, msg('1', 1))).toBeUndefined();
  });

  it('patches a status update by id', () => {
    const prev = [msg('1', 1, { status: 'sent' })];
    expect(updateMessage(prev, { id: '1', status: 'read' })[0].status).toBe('read');
    expect(updateMessage(prev, { id: 'x', status: 'read' })).toBe(prev);
  });

  it('prepends an older page in order', () => {
    expect(prependOlderPage([msg('3', 3)], [msg('1', 1), msg('2', 2)]).map((m) => m.id)).toEqual(['1', '2', '3']);
  });

  it('dedupes by id and by content', () => {
    const rows = [msg('1', 1), msg('1', 1), msg('2', 1, { body: 'm1' })];
    expect(dedupeMessages(rows).map((m) => m.id)).toEqual(['1']);
  });
});

describe('contact list patches', () => {
  const list = [
    {
      id: 'c1',
      wa_id: '61400',
      name: 'A',
      unread_count: 0,
      last_message: { created_at: at(1), status: 'sent', direction: 'outbound' },
    },
    { id: 'c2', wa_id: '61500', name: 'B' },
  ];

  it('updates the preview and counts unread for an inbound message', () => {
    const { list: next, found } = applyMessageToContacts(list, msg('9', 9));
    expect(found).toBe(true);
    expect(next[0].last_message.body).toBe('m9');
    expect(next[0].unread_count).toBe(1);
    expect(next[1]).toBe(list[1]);
  });

  it('does not count unread for the open chat, and our reply clears it', () => {
    expect(applyMessageToContacts(list, msg('9', 9), { openWaId: '61400' }).list[0].unread_count).toBe(0);
    const withUnread = [{ ...list[0], unread_count: 3 }];
    expect(applyMessageToContacts(withUnread, msg('9', 9, { direction: 'outbound' })).list[0].unread_count).toBe(0);
  });

  it('leaves unread alone when the server does not send it', () => {
    const { list: next } = applyMessageToContacts(list, msg('9', 9, { wa_id: '61500' }));
    expect('unread_count' in next[1]).toBe(false);
  });

  it('reports an unknown chat so the caller can refetch', () => {
    expect(applyMessageToContacts(list, msg('9', 9, { wa_id: '999' })).found).toBe(false);
  });

  it('merges a contact row without losing computed fields', () => {
    const { list: next } = mergeContactRow(list, { wa_id: '61400', name: 'Renamed', last_message: null });
    expect(next[0].name).toBe('Renamed');
    expect(next[0].last_message).toEqual(list[0].last_message);
  });

  it('moves the preview tick on a status update for the last message', () => {
    const next = applyStatusToContacts(list, {
      wa_id: '61400',
      created_at: at(1),
      direction: 'outbound',
      status: 'read',
    });
    expect(next[0].last_message.status).toBe('read');
  });

  it('counts contacts per tag in one pass', () => {
    const contactTags = [
      { contact_id: 'c1', tag_id: 't1' },
      { contact_id: 'c1', tag_id: 't1' },
      { contact_id: 'c2', tag_id: 't1' },
      { contact_id: 'gone', tag_id: 't2' },
    ];
    expect(countContactsPerTag(list, contactTags)).toEqual({ t1: 2 });
  });
});

describe('insertMessage replaces our own placeholder', () => {
  it('swaps the temp_ row for the saved one instead of adding a second', async () => {
    const { insertMessage } = await import('../../lib/inboxCache');
    const temp = { id: 'temp_1', direction: 'outbound', body: 'Hi', created_at: '2026-11-30T10:00:00.000Z', wa_id: '61' };
    const saved = { id: 'row-1', direction: 'outbound', body: 'Hi', created_at: '2026-11-30T10:00:01.000Z', wa_id: '61' };
    const out = insertMessage([temp], saved);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('row-1');
  });
});
