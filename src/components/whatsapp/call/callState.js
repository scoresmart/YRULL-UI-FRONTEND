/** Pure helpers for the call screen, kept apart so they can be tested. */

/** How long a dropped connection shows "Reconnecting…" before the call ends. */
export const RECONNECT_GRACE_MS = 20000;

/** whatsapp_calls events after which nobody else should be ringing. */
const OVER_EVENTS = new Set(['terminate', 'staff_accept', 'staff_reject']);
export function isCallOverEvent(event) {
  return OVER_EVENTS.has(String(event || '').toLowerCase());
}

export function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${String(m).padStart(2, '0')}:${sec}`;
}

/**
 * The line under the name, as WhatsApp words it:
 *  - Calling…   our call has not reached their phone (off, no internet)
 *  - Ringing…   their phone is ringing
 *  - Connecting… we answered, audio is being set up
 *  - 02:14      connected
 */
export function callStatusLabel({ callState, outboundPhase, duration, endedLabel }) {
  switch (callState) {
    case 'ringing':
      return 'Incoming voice call';
    case 'dialling':
      return outboundPhase === 'ringing' ? 'Ringing…' : 'Calling…';
    case 'connecting':
      return 'Connecting…';
    case 'active':
      return formatDuration(duration);
    case 'needs_permission':
      return 'Permission needed';
    case 'ended':
      return endedLabel || 'Call ended';
    default:
      return '';
  }
}

/** ?call=<id>&answer=1 from a notification tap, or null. */
export function readCallLink(search) {
  const params = new URLSearchParams(search || '');
  const callId = params.get('call');
  if (!callId) return null;
  return { callId, answer: params.get('answer') === '1' };
}
