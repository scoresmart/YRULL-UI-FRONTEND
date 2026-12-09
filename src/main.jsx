import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';
import { Toaster } from 'react-hot-toast';
import './index.css';
import App from './App.jsx';
import { queryClient } from './lib/queryClient';
import { isRealSupabaseClient } from './lib/authConfig';
import { supabase } from './lib/supabase';
import { useAuthStore } from './store/authStore';
import { ErrorBoundary } from './components/ErrorBoundary';
import { checkEnvVars } from './lib/envCheck';
import { useChatStore } from './store/chatStore';
import { preloadRoute } from './lib/routeChunks';

// Register the service worker so the app can receive push notifications
// (and so iOS treats it as an installed PWA). Best-effort; never blocks boot.
// A deploy replaces the hashed /assets files. A page (or the home-screen app,
// left open in the background) that still runs the old build then fails to
// load a screen it hasn't loaded yet, and showed a blank page, e.g. after
// tapping a notification. Reload once to pick up the new build instead.
window.addEventListener('vite:preloadError', (event) => {
  try {
    const last = Number(sessionStorage.getItem('yrull_chunk_reload_at') || 0);
    if (Date.now() - last < 30000) return; // already tried; let the error show
    sessionStorage.setItem('yrull_chunk_reload_at', String(Date.now()));
  } catch {
    /* storage unavailable: still reload once */
  }
  event.preventDefault();
  window.location.reload();
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    // Loaded on demand: push.js pulls in the whole API client, which the
    // startup bundle does not otherwise need.
    import('./lib/push')
      .then(async (m) => {
        await m.registerServiceWorker();
        // While Yrull is on screen, the server sends this phone no push.
        m.startPresence();
      })
      .catch((err) => console.warn('Service worker registration skipped:', err?.message ?? err));
  });

  // Tapping a notification asks the open app to jump to that exact chat.
  navigator.serviceWorker.addEventListener('message', (event) => {
    const d = event.data || {};
    if (d.type !== 'yrull-open-chat') return;
    const waId = String(d.waId || '').replace(/\D/g, '');
    if (!waId) {
      window.location.assign('/whatsapp');
      return;
    }
    if (window.location.pathname.startsWith('/whatsapp')) {
      // Already in the inbox — switch chats in-app, no reload.
      try {
        useChatStore.getState().setSelectedWaId(waId);
      } catch {
        window.location.assign(`/whatsapp?chat=${waId}`);
      }
    } else {
      window.location.assign(`/whatsapp?chat=${waId}`);
    }
  });
}

// Validate env vars on startup
const envResult = checkEnvVars();
if (!envResult.ok) {
  const missing = envResult.missing.map((m) => m.key).join(', ');
  console.error(`❌ Missing required environment variables: ${missing}`);
}

if (isRealSupabaseClient()) {
  supabase.auth.onAuthStateChange((_event, session) => {
    if (!session) {
      useAuthStore.setState({ session: null, status: 'guest', profile: null });
      return;
    }
    const { profile } = useAuthStore.getState();
    if (profile && profile.id === session.user?.id) {
      useAuthStore.setState({ session, status: 'authed' });
      return;
    }
    // On page load this fires before the profile is fetched. Stay in 'loading'
    // until it arrives, otherwise pages render with no workspace and flash
    // "Connect WhatsApp" / the "Team Member" placeholder for a second.
    useAuthStore.setState({ session, status: 'loading' });
    void useAuthStore
      .getState()
      .fetchProfile()
      .finally(() => {
        if (useAuthStore.getState().session) useAuthStore.setState({ status: 'authed' });
      });
  });
}

if (envResult.ok) {
  // Start the session/profile load and the current page's code download now,
  // side by side, rather than waiting for the first render to ask for them:
  // the page chunk used to be requested only once the profile had arrived.
  if (useAuthStore.getState().status === 'idle') void useAuthStore.getState().hydrate();
  preloadRoute(window.location.pathname);
}

function EnvError({ missing }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-50 px-4">
      <div className="w-full max-w-md rounded-2xl border border-red-200 bg-white p-8 text-center shadow-sm">
        <h1 className="text-lg font-semibold text-red-700">Configuration Error</h1>
        <p className="mt-2 text-sm text-gray-600">The following required environment variables are missing:</p>
        <ul className="mt-3 space-y-1">
          {missing.map((m) => (
            <li key={m.key} className="rounded-lg bg-red-50 px-3 py-1.5 font-mono text-xs text-red-800">
              {m.key}
            </li>
          ))}
        </ul>
        <p className="mt-4 text-xs text-gray-400">
          Contact your administrator or check the .env.example file for required variables.
        </p>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary>
      {!envResult.ok ? (
        <EnvError missing={envResult.missing} />
      ) : (
        <QueryClientProvider client={queryClient}>
          <BrowserRouter>
            <App />
            <Toaster
              position="top-right"
              toastOptions={{
                className: 'rounded-xl border border-gray-800 bg-[#111111] text-white shadow-sm',
                duration: 4000,
              }}
            />
          </BrowserRouter>
          {import.meta.env.DEV ? <ReactQueryDevtools initialIsOpen={false} /> : null}
        </QueryClientProvider>
      )}
    </ErrorBoundary>
  </StrictMode>,
);
