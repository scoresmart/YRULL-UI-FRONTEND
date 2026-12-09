/**
 * iPhone cancels a web-push subscription after a few pushes that show no
 * notification ("silent pushes"), so staff found notifications switched off
 * every day. Every push the service worker receives must end in
 * showNotification(), whether the app is on screen or not.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const SRC = readFileSync(fileURLToPath(new URL('../../../public/sw.js', import.meta.url)), 'utf8');

function loadWorker({ visible }) {
  const listeners = {};
  const shown = [];
  const open = [];
  const win = { visibilityState: visible ? 'visible' : 'hidden', postMessage: vi.fn() };
  const self = {
    location: { href: 'https://app.example/sw.js?api=https%3A%2F%2Fapi.example' },
    addEventListener: (type, fn) => {
      listeners[type] = fn;
    },
    skipWaiting: () => {},
    clients: { claim: async () => {}, matchAll: async () => [win] },
    registration: {
      showNotification: async (title, opts) => {
        const n = { title, opts, close: vi.fn() };
        shown.push(n);
        open.push(n);
      },
      getNotifications: async ({ tag }) => open.filter((n) => n.opts.tag === tag),
    },
  };
  vm.runInNewContext(SRC, { self, URL, setTimeout, Promise, console, fetch: vi.fn() });

  async function push(data) {
    let done;
    listeners.push({
      data: { json: () => data, text: () => JSON.stringify(data) },
      waitUntil: (p) => {
        done = p;
      },
    });
    await done;
  }
  return { push, shown, win };
}

const CASES = [
  ['a message', { title: 'Raj', body: 'hi', wa_id: '61400111222' }],
  ['an incoming call', { type: 'call', title: 'Raj', call_id: 'c1', wa_id: '61400111222' }],
  ['a missed call', { type: 'call_ended', title: 'Missed call', call_id: 'c1', answered: false }],
  ['an answered call', { type: 'call_ended', title: 'Raj', call_id: 'c1', answered: true }],
];

describe('every push shows a notification (iPhone revokes silent ones)', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 100 }));
  afterEach(() => vi.useRealTimers());

  describe.each(CASES)('%s', (_name, data) => {
    it('while the app is on screen: shown silently, then closed', async () => {
      const w = loadWorker({ visible: true });
      await w.push(data);
      expect(w.shown).toHaveLength(1);
      expect(w.shown[0].opts.silent).toBe(true);
      expect(w.shown[0].close).toHaveBeenCalled();
    });

    it('while the app is in the background: shown', async () => {
      const w = loadWorker({ visible: false });
      await w.push(data);
      expect(w.shown.length).toBeGreaterThanOrEqual(1);
    });
  });

  it('a message while on screen still nudges the open inbox', async () => {
    const w = loadWorker({ visible: true });
    await w.push({ title: 'Raj', body: 'hi', wa_id: '61400111222' });
    expect(w.win.postMessage).toHaveBeenCalledWith({ type: 'yrull-new-message', wa_id: '61400111222' });
  });

  it('a ringing call in the background keeps its Answer / Decline buttons', async () => {
    const w = loadWorker({ visible: false });
    await w.push({ type: 'call', title: 'Raj', call_id: 'c1' });
    expect(w.shown[0].opts.actions.map((a) => a.action)).toEqual(['decline', 'answer']);
    expect(w.shown[0].opts.silent).toBeUndefined();
  });
});
