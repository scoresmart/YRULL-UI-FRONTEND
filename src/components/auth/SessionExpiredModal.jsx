import { lazy, Suspense, useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../../store/authStore';
import { supabase } from '../../lib/supabase';
import { isRealSupabaseClient } from '../../lib/authConfig';
import { queryClient } from '../../lib/queryClient';

// Radix Dialog is only needed once a session expires; keep it out of the
// startup bundle that every page (including the marketing site) loads.
// Sessions usually expire long after boot, often after a deploy has replaced
// the hashed chunk files. If the dialog's chunk can no longer be fetched, do
// what its button would do with a full page load (which also picks up the new
// build) instead of letting the failed import reach the error boundary.
function ReloadToLogin() {
  useEffect(() => {
    useAuthStore.setState({ session: null, profile: null, status: 'guest', workspaces: [], activeWorkspaceId: null });
    queryClient.clear();
    window.location.assign('/login');
  }, []);
  return null;
}

const SessionExpiredDialog = lazy(() =>
  import('./SessionExpiredDialog')
    .then((m) => ({ default: m.SessionExpiredDialog }))
    .catch((err) => {
      console.warn('Session-expired dialog failed to load; reloading to /login:', err?.message ?? err);
      return { default: ReloadToLogin };
    }),
);

export function SessionExpiredModal() {
  const [show, setShow] = useState(false);
  const navigate = useNavigate();
  const status = useAuthStore((s) => s.status);

  useEffect(() => {
    if (!isRealSupabaseClient()) return;

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'TOKEN_REFRESHED') return;
      if (event === 'SIGNED_OUT' && status === 'authed' && !useAuthStore.getState().loggingOut) {
        setShow(true);
      }
    });

    return () => subscription?.unsubscribe();
  }, [status]);

  function handleLogin() {
    setShow(false);
    useAuthStore.setState({ session: null, profile: null, status: 'guest', workspaces: [], activeWorkspaceId: null });
    queryClient.clear();
    navigate('/login', { replace: true });
  }

  if (!show) return null;
  return (
    <Suspense fallback={null}>
      <SessionExpiredDialog open={show} onOpenChange={setShow} onLogin={handleLogin} />
    </Suspense>
  );
}
