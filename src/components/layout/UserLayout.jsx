import { Suspense, useEffect } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { TopNav } from './TopNav';
import { SidebarProvider } from './SidebarContext';
import { cn } from '../../lib/utils';
import { Skeleton } from '../ui/skeleton';
import { IncomingCallNotification } from '../whatsapp/IncomingCallNotification';
import { useIsTutor } from '../../hooks/useIsTutor';
import { teamApi } from '../../lib/api';
import { ENV } from '../../lib/env';

// Shown inside the layout while a page's code downloads, so moving between
// pages keeps the sidebar and top bar instead of blanking the whole screen.
function PageFallback() {
  return (
    <div className="space-y-3">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-4 w-full max-w-md" />
      <Skeleton className="h-4 w-3/4 max-w-md" />
    </div>
  );
}

// "Yrull is open": once on open, when it comes back on screen, and every
// 2 minutes while on screen. Feeds "days on / times opened / time in app".
const SEEN_EVERY_MS = 120000;
function useTeamSeen() {
  useEffect(() => {
    if (ENV.USE_MOCK) return undefined;
    let last = 0;
    const ping = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < 60000) return;
      last = Date.now();
      teamApi.seen().catch(() => {});
    };
    ping();
    const timer = setInterval(ping, SEEN_EVERY_MS);
    document.addEventListener('visibilitychange', ping);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', ping);
    };
  }, []);
}

function UserLayoutContent() {
  const location = useLocation();
  const collapsed = location.pathname.startsWith('/whatsapp');
  // Into or out of the inbox: tell the server straight away, so a message
  // pushes (or stops pushing) to this phone from now on.
  useEffect(() => {
    import('../../lib/push').then((m) => m.reportPresence()).catch(() => {});
  }, [location.pathname]);
  useTeamSeen();
  return (
    <div className={cn('min-h-screen transition-all duration-300', collapsed ? 'lg:ml-16' : 'lg:ml-[260px]')}>
      <TopNav />
      <main className="px-4 py-4 sm:px-6 sm:py-6 lg:px-8 lg:py-8">
        <Suspense fallback={<PageFallback />}>
          <Outlet />
        </Suspense>
      </main>
    </div>
  );
}

export function UserLayout() {
  // Calls ring on every page, not only in the inbox, and keep going while you
  // move around the app (minimised to the green bar).
  const isTutor = useIsTutor();
  return (
    <SidebarProvider>
      <div className="min-h-screen bg-white">
        <Sidebar />
        <UserLayoutContent />
        {!isTutor && <IncomingCallNotification />}
      </div>
    </SidebarProvider>
  );
}
