/**
 * The service worker's rules (public/sw.js):
 *  - Yrull on screen: no notification at all (the server does not even send
 *    one any more; this covers the moment before the app reports itself).
 *  - Away from the app: every push shows something. iPhone cancels the
 *    subscription of a site whose pushes show nothing, so even "a colleague
 *    answered" replaces the ringing notification instead of just closing it.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import vm from 'node:vm';

// vitest runs from the repo root
const SRC = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8');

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

describe('service worker push', () => {
  describe.each(CASES)('%s', (_name, data) => {
    it('while the app is on screen: nothing is shown', async () => {
      const w = loadWorker({ visible: true });
      await w.push(data);
      expect(w.shown).toHaveLength(0);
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
  });

  it('answered elsewhere replaces the ringing notification, quietly', async () => {
    const w = loadWorker({ visible: false });
    await w.push({ type: 'call', title: 'Raj', call_id: 'c1' });
    await w.push({ type: 'call_ended', title: 'Raj', call_id: 'c1', answered: true, tag: 'call-c1' });
    expect(w.shown[0].close).toHaveBeenCalled();
    expect(w.shown[1].opts).toMatchObject({ body: 'Answered on another device', tag: 'call-c1', silent: true });
  });
});
