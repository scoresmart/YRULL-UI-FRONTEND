import { useState } from 'react';
import { ChevronDown, MessageCircle, Mic, MicOff, Phone, PhoneOff, Volume2, Check, WifiOff } from 'lucide-react';
import { cn, initialsFromName, pastelClassFromString } from '../../../lib/utils';

/**
 * The call screen, laid out like WhatsApp's voice call: the person in the
 * middle, what the call is doing under their name, controls at the bottom.
 * Presentational only: IncomingCallNotification owns the call itself.
 *
 * mode:
 *  - incoming   someone is calling us: Decline / Accept
 *  - outgoing   we are calling (Calling… / Ringing…): Speaker, Mute, End
 *  - call       connected (or connecting / reconnecting): Speaker, Mute, Chat, End
 *  - ended      "Call ended" / "Missed" for a moment, then it closes
 *  - permission they have not allowed calls: `children` holds the explanation
 */
export function CallScreen({
  mode,
  name,
  phone,
  status,
  reconnecting = false,
  muted = false,
  speaker = null, // { devices: [{deviceId,label}], current, onSelect } | null
  onAccept,
  onDecline,
  onEnd,
  onMute,
  onMinimize,
  onChat,
  busy = false,
  children,
}) {
  const [speakerMenu, setSpeakerMenu] = useState(false);
  const canMinimize = mode === 'outgoing' || mode === 'call';
  const avatarCls = pastelClassFromString(phone || name || '');

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${mode === 'incoming' ? 'Incoming call from' : 'Call with'} ${name}`}
      className="fixed inset-0 z-[70] flex flex-col bg-gradient-to-b from-[#0b3d2e] via-[#0b2a22] to-[#07191a] text-white pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] animate-in fade-in"
    >
      {/* Top bar */}
      <div className="flex h-14 items-center justify-between px-4">
        {canMinimize ? (
          <button
            type="button"
            onClick={onMinimize}
            className="rounded-full p-2 text-white/80 hover:bg-white/10"
            aria-label="Minimise call"
          >
            <ChevronDown className="h-6 w-6" />
          </button>
        ) : (
          <span />
        )}
        <span className="text-xs tracking-wide text-white/60">WhatsApp voice call</span>
        <span className="w-10" />
      </div>

      {/* Person */}
      <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
        <div className="relative">
          {mode === 'incoming' && (
            <>
              <span className="absolute inset-0 animate-ping rounded-full bg-white/15" />
              <span className="absolute -inset-3 animate-pulse rounded-full border border-white/20" />
            </>
          )}
          <div
            className={cn(
              'relative flex h-28 w-28 items-center justify-center rounded-full text-4xl font-semibold text-gray-800 shadow-xl',
              avatarCls,
            )}
          >
            {initialsFromName(name)}
          </div>
        </div>
        <div className="mt-6 max-w-full truncate text-2xl font-semibold">{name}</div>
        {phone && phone !== name && <div className="mt-1 text-sm text-white/60">{phone}</div>}
        <div
          data-testid="call-status"
          className={cn('mt-3 flex items-center gap-1.5 text-base', reconnecting ? 'text-amber-300' : 'text-white/80')}
        >
          {reconnecting && <WifiOff className="h-4 w-4" />}
          {reconnecting ? 'Reconnecting…' : status}
        </div>
        {muted && mode !== 'incoming' && mode !== 'ended' && (
          <div className="mt-2 flex items-center gap-1 text-xs text-white/60">
            <MicOff className="h-3.5 w-3.5" /> You're muted
          </div>
        )}
        {children && <div className="mt-6 w-full max-w-sm">{children}</div>}
      </div>

      {/* Controls */}
      <div className="px-6 pb-10">
        {mode === 'incoming' && (
          <div className="mx-auto flex max-w-xs items-end justify-between">
            <RoundButton label="Decline" color="red" onClick={onDecline} disabled={busy}>
              <PhoneOff className="h-7 w-7" />
            </RoundButton>
            <RoundButton label="Accept" color="green" onClick={onAccept} disabled={busy} bounce>
              <Phone className="h-7 w-7" />
            </RoundButton>
          </div>
        )}

        {(mode === 'outgoing' || mode === 'call') && (
          <div className="relative mx-auto max-w-sm rounded-3xl bg-white/10 px-4 py-4 backdrop-blur">
            {speakerMenu && speaker && (
              <div className="absolute bottom-full left-0 mb-2 w-64 overflow-hidden rounded-2xl bg-[#1f2c34] text-sm shadow-2xl">
                {speaker.devices.map((d) => (
                  <button
                    type="button"
                    key={d.deviceId}
                    onClick={() => {
                      speaker.onSelect(d.deviceId);
                      setSpeakerMenu(false);
                    }}
                    className="flex w-full items-center justify-between px-4 py-3 text-left hover:bg-white/10"
                  >
                    <span className="truncate">{d.label || 'Speaker'}</span>
                    {speaker.current === d.deviceId && <Check className="h-4 w-4 text-green-400" />}
                  </button>
                ))}
              </div>
            )}
            <div className="flex items-center justify-around">
              {speaker && (
                <ControlButton label="Speaker" active={speakerMenu} onClick={() => setSpeakerMenu((v) => !v)}>
                  <Volume2 className="h-6 w-6" />
                </ControlButton>
              )}
              <ControlButton label={muted ? 'Unmute' : 'Mute'} active={muted} onClick={onMute}>
                {muted ? <MicOff className="h-6 w-6" /> : <Mic className="h-6 w-6" />}
              </ControlButton>
              {mode === 'call' && onChat && (
                <ControlButton label="Chat" onClick={onChat}>
                  <MessageCircle className="h-6 w-6" />
                </ControlButton>
              )}
              <RoundButton label="End" color="red" onClick={onEnd} small>
                <PhoneOff className="h-6 w-6" />
              </RoundButton>
            </div>
          </div>
        )}

        {mode === 'ended' && onEnd && (
          <div className="flex justify-center">
            <button
              type="button"
              onClick={onEnd}
              className="rounded-full bg-white/15 px-8 py-3 text-sm font-medium hover:bg-white/25"
            >
              Close
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function RoundButton({ label, color, onClick, disabled, bounce, small, children }) {
  return (
    <div className="flex flex-col items-center gap-2">
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-label={label}
        className={cn(
          'flex items-center justify-center rounded-full text-white shadow-lg transition-transform active:scale-95 disabled:opacity-60',
          small ? 'h-14 w-14' : 'h-[4.5rem] w-[4.5rem]',
          color === 'red' ? 'bg-red-500 hover:bg-red-600' : 'bg-green-500 hover:bg-green-600',
          bounce && 'animate-bounce',
        )}
      >
        {children}
      </button>
      {!small && <span className="text-sm text-white/80">{label}</span>}
    </div>
  );
}

function ControlButton({ label, active, onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={Boolean(active)}
      className={cn(
        'flex h-14 w-14 items-center justify-center rounded-full transition-colors',
        active ? 'bg-white text-[#0b2a22]' : 'bg-white/10 text-white hover:bg-white/20',
      )}
    >
      {children}
    </button>
  );
}

/** The call shrunk to a bar across the top, as WhatsApp does: tap to go back. */
export function MinimizedCallBar({ name, status, reconnecting, muted, onOpen, onEnd }) {
  return (
    <div className="fixed inset-x-0 top-0 z-[70] pt-[env(safe-area-inset-top)] bg-green-600 text-white shadow-lg">
      <div className="flex h-11 items-center gap-3 px-4">
        <button
          type="button"
          onClick={onOpen}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm"
          aria-label="Return to call"
        >
          <Phone className="h-4 w-4 shrink-0 animate-pulse" />
          <span className="truncate font-medium">{name}</span>
          <span className="shrink-0 text-white/85">· {reconnecting ? 'Reconnecting…' : status}</span>
          {muted && <MicOff className="h-3.5 w-3.5 shrink-0" />}
          <span className="ml-auto hidden shrink-0 text-xs text-white/80 sm:inline">Tap to return to call</span>
        </button>
        <button
          type="button"
          onClick={onEnd}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-red-500 hover:bg-red-600"
          aria-label="End call"
        >
          <PhoneOff className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

/** Someone else calling while we are already on a call. */
export function CallWaitingBanner({ name, onDecline }) {
  return (
    <div className="fixed inset-x-3 top-14 z-[75] mx-auto max-w-sm rounded-2xl bg-[#1f2c34] p-3 text-white shadow-2xl animate-in slide-in-from-top-2">
      <div className="flex items-center gap-3">
        <Phone className="h-5 w-5 animate-pulse text-green-400" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{name}</div>
          <div className="text-xs text-white/60">is calling you…</div>
        </div>
        <button
          type="button"
          onClick={onDecline}
          className="rounded-full bg-red-500 px-3 py-1.5 text-xs font-medium hover:bg-red-600"
        >
          Decline
        </button>
      </div>
    </div>
  );
}
