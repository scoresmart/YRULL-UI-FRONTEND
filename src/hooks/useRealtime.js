import { useEffect, useRef } from 'react';
import { useAuthStore } from '../store/authStore';
import { subscribeToTableMulti } from '../lib/realtime';

/**
 * Inbox realtime: new messages, message updates (delivery/read ticks, edits,
 * pins) and contact changes. onResubscribe fires when a channel comes back
 * after dropping, so the caller can fill the gap with one refetch instead of
 * polling all the time.
 */
export function useRealtime({ enabled, onMessage, onMessageUpdate, onContactUpdate, onResubscribe }) {
  const workspaceId = useAuthStore((s) => s.profile?.workspace_id);

  // Callers typically pass inline arrow functions, so the handlers get a new
  // identity every render. Stash them in refs so the subscription effect can
  // read the latest handler without re-subscribing each render — otherwise the
  // channel was being torn down and re-created in a tight loop, each cycle
  // invalidating queries and re-rendering the page.
  const onMessageRef = useRef(onMessage);
  const onMessageUpdateRef = useRef(onMessageUpdate);
  const onContactUpdateRef = useRef(onContactUpdate);
  const onResubscribeRef = useRef(onResubscribe);
  useEffect(() => {
    onMessageRef.current = onMessage;
    onMessageUpdateRef.current = onMessageUpdate;
    onContactUpdateRef.current = onContactUpdate;
    onResubscribeRef.current = onResubscribe;
  }, [onMessage, onMessageUpdate, onContactUpdate, onResubscribe]);

  useEffect(() => {
    if (!enabled || !workspaceId) return;

    // First SUBSCRIBED is the initial join; any later one is a reconnect.
    const statusWatcher = () => {
      let joined = false;
      let dropped = false;
      return (status) => {
        if (status === 'SUBSCRIBED') {
          if (joined && dropped) onResubscribeRef.current?.();
          joined = true;
          dropped = false;
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          dropped = true;
        }
      };
    };

    const cleanupMessages = subscribeToTableMulti({
      table: 'whatsapp_messages',
      workspaceId,
      listeners: [
        { event: 'INSERT', callback: (payload) => onMessageRef.current?.(payload) },
        { event: 'UPDATE', callback: (payload) => onMessageUpdateRef.current?.(payload) },
      ],
      onStatus: statusWatcher(),
    });

    const cleanupContacts = subscribeToTableMulti({
      table: 'whatsapp_contacts',
      workspaceId,
      listeners: [
        { event: 'INSERT', callback: (payload) => onContactUpdateRef.current?.(payload) },
        { event: 'UPDATE', callback: (payload) => onContactUpdateRef.current?.(payload) },
      ],
      onStatus: statusWatcher(),
    });

    return () => {
      cleanupMessages();
      cleanupContacts();
    };
  }, [enabled, workspaceId]);
}
