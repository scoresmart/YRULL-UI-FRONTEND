/* Yrull inbox service worker — Web Push + open-the-exact-chat on tap.
 *
 * Banners only when the app is NOT actively on screen (phone locked, app in
 * the background, or closed). When Yrull is open and visible, the new message
 * already arrives live in the inbox.
 *
 * EVERY push must still end in showNotification(). iPhone (Safari) treats a
 * push that shows nothing as a "silent push" and, after a few of them, quietly
 * cancels the subscription: the person finds notifications switched off and
 * has to enable them again (seen daily on staff phones that keep the inbox
 * open). So when the app is on screen we show a silent notification and
 * close it straight away (showQuietly). */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

const QUIET_TAG = 'yrull-live';

/* A push that must not buzz anyone still has to show something (see top).
 * Silent, then gone half a second later. */
async function showQuietly(title, body) {
  try {
    await self.registration.showNotification(title || 'Yrull', {
      body: body || '',
      tag: QUIET_TAG,
      silent: true,
      icon: '/favicon.svg',
      badge: '/favicon.svg',
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    await closeByTag(QUIET_TAG);
  } catch {
    /* nothing else to do */
  }
}

self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let data = {};
      try {
        data = event.data ? event.data.json() : {};
      } catch (e) {
        data = { body: event.data ? event.data.text() : '' };
      }

      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const appInUse = wins.some((w) => w.visibilityState === 'visible');

      if (data.type === 'call' || data.type === 'call_ended') {
        await handleCallPush(data, wins, appInUse);
        return;
      }

      if (appInUse) {
        // The user is actively using Yrull — don't buzz them; the message shows
        // up live in the inbox. Nudge the open window to refresh, just in case.
        wins.forEach((w) => {
          try {
            w.postMessage({ type: 'yrull-new-message', wa_id: data.wa_id });
          } catch (e) {
            /* ignore */
          }
        });
        await showQuietly(data.title || 'New message', data.body);
        return;
      }

      const title = data.title || 'New message';
      await self.registration.showNotification(title, {
        body: data.body || '',
        tag: data.tag || 'yrull',
        renotify: true,
        icon: '/favicon.svg',
        badge: '/favicon.svg',
        data: { url: data.url || '/whatsapp', wa_id: data.wa_id || '' },
      });
    })(),
  );
});

// -- WhatsApp calls ------------------------------------------------------------
//
// A ringing call shows as a notification with Answer / Decline (Android; an
// iPhone shows no buttons, so tapping it opens the call screen). When the
// call ends the server pushes again with the same tag: "Missed call", or the
// notification simply goes away if somebody answered.

// The backend's address, given when the app registered this worker
// (/sw.js?api=...). Decline is sent straight there, no app needed.
const API_BASE = (() => {
  try {
    return new URL(self.location.href).searchParams.get('api') || '';
  } catch (e) {
    return '';
  }
})();

async function closeByTag(tag) {
  const open = await self.registration.getNotifications({ tag });
  open.forEach((n) => n.close());
}

async function handleCallPush(data, wins, appInUse) {
  const tag = data.tag || `call-${data.call_id || ''}`;
  if (data.type === 'call') {
    // The open app rings on screen; just make sure it has seen the call.
    wins.forEach((w) => {
      try {
        w.postMessage({ type: 'yrull-call', call_id: data.call_id, wa_id: data.wa_id });
      } catch (e) {
        /* ignore */
      }
    });
    if (appInUse) {
      await showQuietly(`📞 ${data.title || 'Incoming call'}`, data.body);
      return;
    }
    await self.registration.showNotification(`📞 ${data.title || 'Incoming call'}`, {
      body: data.body || 'Incoming WhatsApp voice call',
      tag,
      renotify: true,
      requireInteraction: true,
      vibrate: [500, 250, 500, 250, 500],
      icon: '/favicon.svg',
      badge: '/favicon.svg',
      actions: [
        { action: 'decline', title: 'Decline' },
        { action: 'answer', title: 'Answer' },
      ],
      data: {
        type: 'call',
        url: data.url || '/whatsapp',
        wa_id: data.wa_id || '',
        call_id: data.call_id || '',
        decline_token: data.decline_token || '',
      },
    });
    return;
  }
  // call_ended
  await closeByTag(tag);
  if (data.answered || appInUse) {
    await showQuietly(data.answered ? 'Call answered' : data.title || 'Call ended', data.body);
    return;
  }
  await self.registration.showNotification(data.title || 'Missed call', {
    body: data.body || 'Missed WhatsApp voice call',
    tag,
    icon: '/favicon.svg',
    badge: '/favicon.svg',
    data: { url: data.url || '/whatsapp', wa_id: data.wa_id || '' },
  });
}

async function declineCall(info) {
  if (!API_BASE || !info.call_id || !info.decline_token) return false;
  try {
    const r = await fetch(`${API_BASE}/whatsapp/call/decline-from-notification`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ call_id: info.call_id, token: info.decline_token }),
    });
    return r.ok;
  } catch (e) {
    return false;
  }
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const callInfo = event.notification.data || {};
  if (callInfo.type === 'call') {
    if (event.action === 'decline') {
      event.waitUntil(
        (async () => {
          if (await declineCall(callInfo)) return;
          // Could not decline from here: open the call so it can be done there.
          if (self.clients.openWindow) await self.clients.openWindow(callInfo.url || '/whatsapp');
        })(),
      );
      return;
    }
    const answer = event.action === 'answer';
    const target = `${callInfo.url || '/whatsapp'}${answer ? '&answer=1' : ''}`;
    event.waitUntil(
      (async () => {
        const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const win of wins) {
          try {
            await win.focus();
            win.postMessage({ type: answer ? 'yrull-answer-call' : 'yrull-call', call_id: callInfo.call_id });
            return;
          } catch (e) {
            /* try a fresh window */
          }
        }
        if (self.clients.openWindow) await self.clients.openWindow(target);
      })(),
    );
    return;
  }
  const info = event.notification.data || {};
  const waId = info.wa_id || '';
  const target = info.url || (waId ? `/whatsapp?chat=${waId}` : '/whatsapp');

  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const win of wins) {
        // An app window is already open: focus it and route it to the chat
        // in-app (no reload). If it can't be brought to the front (iOS may
        // have frozen it), open the chat in a fresh window instead of
        // leaving a blank screen.
        let focused = false;
        try {
          await win.focus();
          focused = true;
        } catch (e) {
          /* fall through to openWindow */
        }
        if (!focused) break;
        try {
          win.postMessage({ type: 'yrull-open-chat', waId, url: target });
        } catch (e) {
          if (win.navigate) await win.navigate(target);
        }
        return;
      }
      // Nothing open — launch the app straight at the chat.
      if (self.clients.openWindow) {
        await self.clients.openWindow(target);
      }
    })(),
  );
});
