import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Bell } from 'lucide-react';
import { enablePush, getPushState, isiOS, isStandalone } from '../../lib/push';

/**
 * Team logins (tutors and staff) have no Settings page, so they turn on this
 * phone's notifications from the inbox. Hidden once this device is subscribed.
 */
export function TeamNotifyBanner() {
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    getPushState().then((s) => alive && setState(s));
    return () => {
      alive = false;
    };
  }, []);

  const needsInstall = isiOS() && !isStandalone();
  if (!state || state.subscribed) return null;
  if (!state.supported && !needsInstall) return null;

  async function turnOn() {
    setBusy(true);
    try {
      await enablePush();
      setState(await getPushState());
      toast.success('Notifications on for this phone');
    } catch (err) {
      toast.error(err.message || 'Could not turn on notifications');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
      <Bell className="h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1">
        {needsInstall
          ? 'To get message alerts: tap Share, then “Add to Home Screen”, and open the app from there.'
          : 'Get an alert on this device when a student messages.'}
      </div>
      {!needsInstall && (
        <button
          type="button"
          onClick={turnOn}
          disabled={busy}
          className="shrink-0 rounded-md bg-amber-600 px-3 py-1 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-60"
        >
          {busy ? 'Turning on…' : 'Turn on'}
        </button>
      )}
    </div>
  );
}
