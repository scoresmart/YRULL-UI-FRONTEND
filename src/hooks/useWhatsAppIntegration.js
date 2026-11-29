import { useState, useEffect, useCallback, useRef, useSyncExternalStore } from 'react';
import { authFetch, whatsappIntegrationApi } from '../lib/api';
import { clearMetaAuthError, isMetaTokenExpired, subscribeMetaAuthStatus } from '../lib/metaAuthStatus';
import { ENV } from '../lib/env';
import { connectWhatsApp } from '../lib/whatsappConnect';
import { useAuthStore } from '../store/authStore';
import toast from 'react-hot-toast';

// The inbox used to sit behind a full-page spinner until /whatsapp/status came
// back (a live Meta call on the server) on every visit. Keep the last answer
// per workspace — in memory for this tab, and in localStorage for the next
// load — show it straight away and revalidate in the background.
const STATUS_FRESH_MS = 2 * 60 * 1000;
const STATUS_STORE_PREFIX = 'wa_status_v1_';
const _statusCache = new Map(); // workspaceId -> { status, at }

function readCachedStatus(workspaceId) {
  if (!workspaceId) return null;
  const mem = _statusCache.get(workspaceId);
  if (mem) return mem;
  try {
    const raw = localStorage.getItem(STATUS_STORE_PREFIX + workspaceId);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed?.status?.connected) {
      // From an earlier load: good enough to render, never fresh.
      const entry = { status: parsed.status, at: 0 };
      _statusCache.set(workspaceId, entry);
      return entry;
    }
  } catch {
    /* storage unavailable or corrupt; fetch as before */
  }
  return null;
}

function writeCachedStatus(workspaceId, status) {
  if (!workspaceId) return;
  // Only a plain "connected" answer is worth rendering from; the number
  // picker and the disconnected states always come from the server.
  if (status?.connected && !status.needs_number) {
    _statusCache.set(workspaceId, { status, at: Date.now() });
    try {
      localStorage.setItem(STATUS_STORE_PREFIX + workspaceId, JSON.stringify({ status }));
    } catch {
      /* quota or private mode */
    }
  } else {
    _statusCache.delete(workspaceId);
    try {
      localStorage.removeItem(STATUS_STORE_PREFIX + workspaceId);
    } catch {
      /* ignore */
    }
  }
}

/**
 * Per-workspace WhatsApp integration hook.
 * Exposes connection status, connect/disconnect flows, and OAuth return handling.
 */
export function useWhatsAppIntegration() {
  const profile = useAuthStore((s) => s.profile);
  const authStatus = useAuthStore((s) => s.status); // idle | loading | authed | guest
  const workspaceId = profile?.workspace_id;

  const [status, setStatus] = useState(() => readCachedStatus(workspaceId)?.status ?? null);
  const [loading, setLoading] = useState(() => !readCachedStatus(workspaceId));
  const [error, setError] = useState(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [chooseNumberState, setChooseNumberState] = useState(null);
  const didHandleOAuth = useRef(false);
  const tokenExpired = useSyncExternalStore(subscribeMetaAuthStatus, isMetaTokenExpired, () => false);

  const refresh = useCallback(async () => {
    if (!workspaceId) {
      setLoading(false);
      return;
    }
    try {
      setError(null);
      const data = await whatsappIntegrationApi.getStatus();
      writeCachedStatus(workspaceId, data);
      setStatus(data);
      // The account is linked but no number is chosen — a reconnect that found
      // several leaves the choice to us. Without this the page fell back to
      // "Connect your WhatsApp Business account", which restarts the OAuth
      // that just ran and returns to the same screen: a loop with no way out
      // and an inbox that looks empty.
      if (data?.needs_number && data.available_numbers?.length) {
        setChooseNumberState({ numbers: data.available_numbers, workspaceId });
      }
    } catch (err) {
      setError(err.message || 'Failed to load WhatsApp status');
      _statusCache.delete(workspaceId);
      setStatus(null);
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  // Runs on mount and again whenever workspace_id changes (the auth store can
  // hydrate after this hook mounts). A cached answer renders at once and is
  // revalidated in the background unless it is only seconds old.
  useEffect(() => {
    const cached = readCachedStatus(workspaceId);
    if (cached) {
      setStatus(cached.status);
      setLoading(false);
      if (Date.now() - cached.at < STATUS_FRESH_MS) return;
    } else {
      setLoading(true);
    }
    refresh();
  }, [workspaceId, refresh]);

  // Handle OAuth return via URL hash
  useEffect(() => {
    if (didHandleOAuth.current) return;
    const hash = window.location.hash;
    if (!hash) return;

    const params = new URLSearchParams(hash.slice(1));
    const oauthStatus = params.get('status');
    if (!oauthStatus) return;

    didHandleOAuth.current = true;

    if (oauthStatus === 'whatsapp_connected') {
      toast.success('WhatsApp Business account connected successfully!', { duration: 5000, id: 'wa-oauth-success' });
      setChooseNumberState(null);
      clearMetaAuthError();
      refresh();
    } else if (oauthStatus === 'choose_number') {
      const numbersParam = params.get('numbers') || '';
      const wsId = params.get('workspace_id') || '';
      try {
        const normalized = numbersParam.replace(/-/g, '+').replace(/_/g, '/');
        const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
        const json = atob(padded);
        const availableNumbers = JSON.parse(json);
        setChooseNumberState({ numbers: availableNumbers, workspaceId: wsId });
      } catch (err) {
        console.error('OAuth hash parse failed:', err, { hash: window.location.hash });
        toast.error(`Failed to parse available numbers: ${err.message}. Please reconnect.`);
      }
    } else if (oauthStatus === 'error') {
      const errorMsg = params.get('error') || 'Connection failed';
      toast.error(`WhatsApp connection failed: ${errorMsg}`, { duration: 7000, id: 'wa-oauth-error' });
      setError(errorMsg);
    }

    // Clean hash so refreshes don't replay
    if (window.history.replaceState) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }, [refresh]);

  const connect = useCallback(async () => {
    if (!workspaceId) {
      toast.error('No workspace found. Please sign in again.');
      return;
    }
    setLoading(true);
    try {
      const result = await connectWhatsApp(authFetch, ENV.API_BASE_URL);
      toast.success(`WhatsApp connected! ${result.verified_name || result.display_phone || ''}`.trim());
      clearMetaAuthError();
      await refresh();
    } catch (err) {
      toast.error(err.message || 'Failed to connect WhatsApp');
    } finally {
      setLoading(false);
    }
  }, [workspaceId, refresh]);

  const disconnect = useCallback(async () => {
    if (!workspaceId) return;

    const previous = status;
    setDisconnecting(true);

    // Optimistic update
    setStatus((prev) => (prev ? { ...prev, connected: false } : prev));

    try {
      await whatsappIntegrationApi.disconnect();
      toast.success('WhatsApp disconnected', { id: 'wa-disconnect' });
      await refresh();
    } catch (err) {
      // Rollback on failure
      setStatus(previous);
      toast.error(err.message || 'Failed to disconnect WhatsApp', { id: 'wa-disconnect' });
    } finally {
      setDisconnecting(false);
    }
  }, [workspaceId, status, refresh]);

  const selectNumber = useCallback(
    async (phoneNumberId) => {
      setLoading(true);
      try {
        const result = await whatsappIntegrationApi.registerNumber(phoneNumberId);
        setChooseNumberState(null);
        clearMetaAuthError();
        toast.success(`Connected: ${result.display_phone}`);
        await refresh();
      } catch (err) {
        toast.error(err.message || 'Failed to connect number');
      } finally {
        setLoading(false);
      }
    },
    [refresh],
  );

  return {
    status,
    // Keep loading true while auth store is still hydrating so the UI never
    // briefly flashes the "Connect WhatsApp" card on refresh.
    loading: loading || authStatus === 'idle' || authStatus === 'loading',
    error,
    connected: Boolean(status?.connected),
    // The backend reports `connected` from cached rows, so it stays true after
    // Meta expires the token. Surface that separately rather than flipping
    // `connected` — cached conversations are still worth showing.
    tokenExpired,
    disconnecting,
    workspaceId,
    chooseNumberState,
    connect,
    selectNumber,
    disconnect,
    refresh,
  };
}
