/**
 * A phone with Yrull on screen tells the server, which then sends it no push
 * (Priyanka chatting in the inbox was getting a notification for the reply).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const api = vi.hoisted(() => ({ presence: vi.fn() }));
vi.mock('../../lib/api', () => ({ pushApi: api }));

import { reportPresence, isInboxPath } from '../../lib/push';

let subscription = { endpoint: 'https://push.example/abc' };

function setVisible(state) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
}

beforeEach(() => {
  api.presence.mockReset().mockResolvedValue({ ok: true });
  subscription = { endpoint: 'https://push.example/abc' };
  window.PushManager = function PushManager() {};
  window.Notification = function Notification() {};
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      getRegistration: async () => ({ pushManager: { getSubscription: async () => subscription } }),
    },
  });
  window.history.pushState({}, '', '/whatsapp?chat=61400111222');
  setVisible('visible');
});

describe('push presence', () => {
  it('in the inbox: on screen, inbox', async () => {
    expect(await reportPresence()).toBe(true);
    expect(api.presence).toHaveBeenCalledWith({ endpoint: 'https://push.example/abc', on_screen: true, inbox: true });
  });

  it('on another page: on screen, not the inbox', async () => {
    window.history.pushState({}, '', '/settings');
    await reportPresence();
    expect(api.presence).toHaveBeenCalledWith({ endpoint: 'https://push.example/abc', on_screen: true, inbox: false });
  });

  it('hidden (locked, switched away): not on screen', async () => {
    setVisible('hidden');
    await reportPresence();
    expect(api.presence).toHaveBeenCalledWith({ endpoint: 'https://push.example/abc', on_screen: false, inbox: false });
  });

  it('a phone without notifications reports nothing', async () => {
    subscription = null;
    expect(await reportPresence()).toBe(false);
    expect(api.presence).not.toHaveBeenCalled();
  });

  it('a failed report does not throw', async () => {
    api.presence.mockRejectedValue(new Error('offline'));
    await expect(reportPresence()).resolves.toBe(false);
  });

  it.each([
    ['/whatsapp', true],
    ['/whatsapp/', true],
    ['/whatsapp-settings', false],
    ['/settings', false],
    ['', false],
  ])('isInboxPath(%j) is %s', (path, expected) => {
    expect(isInboxPath(path)).toBe(expected);
  });
});
