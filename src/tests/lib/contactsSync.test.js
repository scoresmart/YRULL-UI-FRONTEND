import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient } from '@tanstack/react-query';

vi.mock('../../lib/api', () => ({
  conversationsApi: { page: vi.fn(), since: vi.fn(), list: vi.fn() },
  tagsApi: {},
  instagramApi: {},
  studentApi: {},
}));

const { conversationsApi } = await import('../../lib/api');
const { syncContacts, mergeContacts, clearDeviceInboxCache } = await import('../../lib/dataHooks');

const c = (wa, at) => ({ wa_id: wa, name: wa, last_seen: at, last_message_at: at });
const WS = 'ws-1';

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe('mergeContacts', () => {
  it('upserts by wa_id and orders newest first', () => {
    const out = mergeContacts([c('a', '2026-11-01T00:00:00Z'), c('b', '2026-11-02T00:00:00Z')], [
      { ...c('a', '2026-11-03T00:00:00Z'), name: 'A2' },
    ]);
    expect(out.map((x) => x.wa_id)).toEqual(['a', 'b']);
    expect(out[0].name).toBe('A2');
  });
});

describe('syncContacts', () => {
  it('loads the first 25 chats when nothing is on the device, and saves them', async () => {
    const qc = new QueryClient();
    conversationsApi.page.mockResolvedValue({
      items: [c('a', '2026-11-03T00:00:00Z')], hasMore: true, nextBefore: 'x', nextBeforeWaId: 'a', syncAt: 'T1',
    });
    vi.useFakeTimers();
    const list = await syncContacts(qc, WS);
    expect(conversationsApi.page).toHaveBeenCalledWith({ limit: 25 });
    expect(list.map((x) => x.wa_id)).toEqual(['a']);
    expect(qc.getQueryData(['whatsapp_contacts_meta'])).toMatchObject({ syncAt: 'T1', hasMore: true });
    // Saved once things are quiet, not during scrolling.
    expect(localStorage.getItem('wa_contacts_v2_ws-1')).toBeNull();
    vi.advanceTimersByTime(1600);
    vi.useRealTimers();
    expect(JSON.parse(localStorage.getItem('wa_contacts_v2_ws-1')).contacts).toHaveLength(1);
  });

  it('with a list on the device, asks only for what changed', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['whatsapp_contacts'], [c('a', '2026-11-01T00:00:00Z'), c('b', '2026-11-02T00:00:00Z')]);
    qc.setQueryData(['whatsapp_contacts_meta'], { syncAt: 'T1', hasMore: false });
    conversationsApi.since.mockResolvedValue({ items: [c('a', '2026-11-05T00:00:00Z')], full: false, syncAt: 'T2' });
    const list = await syncContacts(qc, WS);
    expect(conversationsApi.since).toHaveBeenCalledWith('T1');
    expect(conversationsApi.page).not.toHaveBeenCalled();
    expect(list.map((x) => x.wa_id)).toEqual(['a', 'b']);
    expect(qc.getQueryData(['whatsapp_contacts_meta']).syncAt).toBe('T2');
  });

  it('starts fresh from the first page when too much changed', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['whatsapp_contacts'], [c('old', '2026-10-01T00:00:00Z')]);
    qc.setQueryData(['whatsapp_contacts_meta'], { syncAt: 'T0', hasMore: false });
    conversationsApi.since.mockResolvedValue({ items: [], full: true, syncAt: 'T9' });
    conversationsApi.page.mockResolvedValue({ items: [c('new', '2026-11-29T00:00:00Z')], hasMore: true, syncAt: 'T9' });
    const list = await syncContacts(qc, WS);
    expect(list.map((x) => x.wa_id)).toEqual(['new']);
  });

  it('falls back to the full list on a backend without sync support', async () => {
    const qc = new QueryClient();
    conversationsApi.page.mockResolvedValue({ items: [], hasMore: false, syncAt: null });
    conversationsApi.list.mockResolvedValue([c('a', '2026-11-01T00:00:00Z'), c('b', '2026-11-02T00:00:00Z')]);
    const list = await syncContacts(qc, WS);
    expect(list).toHaveLength(2);
  });

  it('a save still pending at sign-out is dropped', async () => {
    vi.useFakeTimers();
    const qc = new QueryClient();
    conversationsApi.page.mockResolvedValue({ items: [c('a', '2026-11-03T00:00:00Z')], hasMore: false, syncAt: 'T1' });
    await syncContacts(qc, WS);
    clearDeviceInboxCache();
    vi.advanceTimersByTime(5000);
    vi.useRealTimers();
    expect(localStorage.getItem('wa_contacts_v2_ws-1')).toBeNull();
  });

  it('sign-out clears the chats kept on the device', async () => {
    localStorage.setItem('wa_contacts_v2_ws-1', '{}');
    localStorage.setItem('wa_msgs_v1_ws-1_611', '[]');
    localStorage.setItem('unrelated', '1');
    clearDeviceInboxCache();
    expect(localStorage.getItem('wa_contacts_v2_ws-1')).toBeNull();
    expect(localStorage.getItem('wa_msgs_v1_ws-1_611')).toBeNull();
    expect(localStorage.getItem('unrelated')).toBe('1');
  });
});
