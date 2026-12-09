/* PWA push notifications: register the service worker, subscribe/unsubscribe,
 * and report the current state. On iPhone this only works once the app has been
 * added to the Home Screen (iOS 16.4+). */
import { pushApi } from './api';
import { ENV } from './env';

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

export function pushSupported() {
  return (
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof window !== 'undefined' &&
    'PushManager' in window &&
    'Notification' in window
  );
}

// Standalone = launched from the Home Screen (how iOS requires push to run).
export function isStandalone() {
  return (
    (typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)').matches) ||
    (typeof navigator !== 'undefined' && navigator.standalone === true)
  );
}

export function isiOS() {
  return typeof navigator !== 'undefined' && /iphone|ipad|ipod/i.test(navigator.userAgent);
}

export async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  try {
    // The worker declines calls from the notification itself, so it needs to
    // know where the backend is.
    const api = ENV.API_BASE_URL ? `?api=${encodeURIComponent(ENV.API_BASE_URL)}` : '';
    return await navigator.serviceWorker.register(`/sw.js${api}`);
  } catch {
    return null;
  }
}

export async function getPushState() {
  if (!pushSupported()) return { supported: false, subscribed: false, permission: 'default' };
  let subscribed = false;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    subscribed = Boolean(sub);
  } catch {
    /* ignore */
  }
  return { supported: true, subscribed, permission: Notification.permission };
}

export async function enablePush() {
  if (!pushSupported()) {
    throw new Error(
      isiOS() && !isStandalone()
        ? 'On iPhone, first add this app to your Home Screen, open it from there, then enable notifications.'
        : 'Notifications are not supported on this browser.',
    );
  }
  const { enabled, key } = await pushApi.vapidKey();
  if (!enabled || !key) throw new Error('Notifications are not configured on the server yet.');

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Notification permission was not granted.');

  await registerServiceWorker();
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(key),
    });
  }
  await pushApi.subscribe(sub.toJSON());
  await reportPresence();
  return true;
}

/* -- Presence ---------------------------------------------------------------
 * While Yrull is on screen this phone tells the server so, and the server sends
 * it no push: someone chatting in the inbox already sees the reply, and the
 * call screen rings on every page. Reported when the app shows or hides, when
 * the page changes, and every PRESENCE_EVERY_MS while on screen (the server
 * forgets a report after 45 s, so a phone locked without saying so is
 * notified again). */

export const PRESENCE_EVERY_MS = 20000;

export function isInboxPath(pathname) {
  return /^\/whatsapp(\/|$)/.test(pathname || '');
}

async function currentEndpoint() {
  if (!pushSupported()) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    return sub?.endpoint || null;
  } catch {
    return null;
  }
}

/** Tell the server whether Yrull is on screen here. Quiet on failure. */
export async function reportPresence() {
  const endpoint = await currentEndpoint();
  if (!endpoint) return false;
  const onScreen = typeof document !== 'undefined' && document.visibilityState === 'visible';
  try {
    await pushApi.presence({
      endpoint,
      on_screen: onScreen,
      inbox: onScreen && isInboxPath(window.location.pathname),
    });
    return true;
  } catch {
    return false;
  }
}

let presenceStarted = false;

/** Start reporting presence for the life of the page (idempotent). */
export function startPresence() {
  if (presenceStarted || typeof document === 'undefined' || !pushSupported()) return;
  presenceStarted = true;
  const report = () => {
    reportPresence();
  };
  document.addEventListener('visibilitychange', report);
  window.addEventListener('pagehide', report);
  window.addEventListener('focus', report);
  setInterval(() => {
    if (document.visibilityState === 'visible') report();
  }, PRESENCE_EVERY_MS);
  report();
}

export async function disablePush() {
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) {
      try {
        await pushApi.unsubscribe(sub.endpoint);
      } catch {
        /* server cleanup is best-effort */
      }
      await sub.unsubscribe();
    }
  } catch {
    /* ignore */
  }
  return true;
}
