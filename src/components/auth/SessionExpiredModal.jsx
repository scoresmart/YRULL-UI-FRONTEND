import { lazy, Suspense, useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../../store/authStore';
import { supabase } from '../../lib/supabase';
import { isRealSupabaseClient } from '../../lib/authConfig';
import { queryClient } from '../../lib/queryClient';

// Radix Dialog is only needed once a session expires; keep it out of the
// startup bundle that every page (including the marketing site) loads.
const SessionExpiredDialog = lazy(() =>
  import('./SessionExpiredDialog').then((m) => ({ default: m.SessionExpiredDialog })),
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
