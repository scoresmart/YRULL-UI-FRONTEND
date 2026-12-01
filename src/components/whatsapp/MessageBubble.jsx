import { createContext, memo, useContext, useEffect, useMemo, useRef, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import {
  ArrowLeft,
  Bot,
  Check,
  CheckCheck,
  ChevronDown,
  Clock,
  Contact,
  Camera,
  CornerUpLeft,
  Copy,
  Download,
  ExternalLink,
  EyeOff,
  FileText,
  Forward,
  ImageOff,
  Info,
  LayoutTemplate,
  Loader2,
  MapPin,
  Mic,
  MicOff,
  Pause,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  Pin,
  PinOff,
  Play,
  RotateCcw,
  ShieldCheck,
  Star,
  StarOff,
  Trash2,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { cn } from '../../lib/utils';
import { whatsappApi } from '../../lib/api';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu';
import {
  MessageActionsContext,
  PLACEHOLDER_RE,
  RECORD_TYPES,
  captionOf,
  failureReason,
  messagePreview,
  parseLocation,
  templateParts,
  unsupportedInfo,
  templateStage,
} from './messageHelpers';

/* ── Rich text: links, WhatsApp formatting and search highlights ───────── */

// The in-chat search term, so every text node can mark matches.
const HighlightContext = createContext('');

const URL_RE = /((?:https?:\/\/|www\.)[^\s<]+[^\s<.,:;"')\]!?])/gi;
// WhatsApp's *bold*, _italic_, ~strikethrough~ and ```monospace```. Markers must
// sit at word boundaries, so snake_case_names and 2*3*4 stay as typed.
const FORMAT_RE =
  /```[\s\S]+?```|(?<![\w*])\*(?=\S)[^*\n]*?\S?\*(?![\w*])|(?<![\w_])_(?=\S)[^_\n]*?\S?_(?![\w_])|(?<![\w~])~(?=\S)[^~\n]*?\S?~(?![\w~])/g;

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function Highlighted({ text }) {
  const q = useContext(HighlightContext);
  if (!q || !text) return text;
  return text.split(new RegExp(`(${escapeRegExp(q)})`, 'gi')).map((part, i) =>
    part.toLowerCase() === q.toLowerCase() ? (
      <mark key={i} className="rounded-[2px] bg-[#FFE066] text-inherit">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

function Formatted({ text }) {
  const nodes = [];
  let last = 0;
  for (const match of text.matchAll(FORMAT_RE)) {
    const token = match[0];
    if (token.length < 3) continue;
    if (match.index > last) nodes.push(<Highlighted key={`t${last}`} text={text.slice(last, match.index)} />);
    const key = `f${match.index}`;
    if (token.startsWith('```')) {
      nodes.push(
        <code key={key} className="rounded bg-black/[0.06] px-1 font-mono text-[13px]">
          <Highlighted text={token.slice(3, -3)} />
        </code>,
      );
    } else {
      const inner = <Highlighted text={token.slice(1, -1)} />;
      nodes.push(
        token[0] === '*' ? (
          <strong key={key} className="font-semibold">
            {inner}
          </strong>
        ) : token[0] === '_' ? (
          <em key={key}>{inner}</em>
        ) : (
          <s key={key}>{inner}</s>
        ),
      );
    }
    last = match.index + token.length;
  }
  if (last < text.length) nodes.push(<Highlighted key={`t${last}`} text={text.slice(last)} />);
  return nodes;
}

function RichText({ text }) {
  // split() with a capturing group puts the URLs at the odd indexes.
  return text.split(URL_RE).map((part, i) =>
    i % 2 ? (
      <a
        key={i}
        href={/^https?:\/\//i.test(part) ? part : `https://${part}`}
        target="_blank"
        rel="noopener noreferrer"
        className="break-words text-[#027EB5] hover:underline"
      >
        <Highlighted text={part} />
      </a>
    ) : (
      <Formatted key={i} text={part} />
    ),
  );
}

function formatTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function formatDuration(totalSeconds) {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '0:00';
  const s = Math.floor(totalSeconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function formatCallDuration(seconds) {
  if (!seconds) return 'Missed';
  if (seconds < 60) return `${seconds} sec`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return secs ? `${mins} min ${secs} sec` : `${mins} min`;
}

// Inbound media is stored as Meta's media id, not a URL; fetch the file through
// the backend and hand back an object URL. Rows that already carry media_url
// (and every text message) skip the request entirely.
// True once the element has come within a screen or so of the viewport, and
// stays true. Without IntersectionObserver (old browsers, tests) it is true
// straight away, which is how media always loaded before.
function useNearViewport(ref, enabled) {
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (!enabled || near) return undefined;
    const el = ref.current;
    if (!el) return undefined;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true);
          io.disconnect();
        }
      },
      { rootMargin: '800px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref, enabled, near]);
  return near;
}

const hasFetchableMedia = (msg) => Boolean(msg && !msg.media_url && msg.media_id && msg.wa_message_id);

// visible=false holds the download until the bubble scrolls near the screen,
// so opening a chat no longer pulls every photo and voice note in it at once.
// A file already fetched is served from the cache either way.
function useMediaSrc(msg, visible = true) {
  const fetchable = hasFetchableMedia(msg);
  const needsFetch = fetchable && visible;
  const { data: blob, isLoading, error } = useQuery({
    queryKey: ['wa-media', msg?.wa_message_id],
    queryFn: () => whatsappApi.getMessageMedia(msg.wa_message_id),
    enabled: needsFetch,
    staleTime: Infinity,
    gcTime: 10 * 60 * 1000,
    // 503 = Meta's rate limit: the file is still there, so wait and ask again.
    // Other 4xx (410 expired, 404) won't change.
    retry: (count, err) =>
      err?.status === 503 ? count < 3 : count < 2 && !(err?.status >= 400 && err?.status < 500),
    retryDelay: (attempt, err) => (err?.status === 503 ? 60_000 : Math.min(1000 * 2 ** attempt, 8000)),
  });
  const objectUrl = useMemo(() => (blob ? URL.createObjectURL(blob) : null), [blob]);
  useEffect(() => () => objectUrl && URL.revokeObjectURL(objectUrl), [objectUrl]);
  return {
    src: msg?.media_url || objectUrl,
    // Not yet near the screen counts as loading, so the bubble keeps the
    // media's placeholder size and the thread doesn't jump when it arrives.
    loading: fetchable && (visible ? isLoading : !blob),
    // Older than WhatsApp keeps media (30 days) and never saved by Yrull.
    expired: error?.status === 410,
  };
}

/* ── Media ─────────────────────────────────────────────────────────────── */

function MediaUnavailable({ icon, label }) {
  const Icon = icon;
  return (
    <div className="flex items-center gap-2.5 rounded-md bg-black/[0.04] px-3 py-2.5 text-[13px] text-gray-500">
      <Icon className="h-4 w-4 shrink-0 text-gray-400" />
      <span>{label}</span>
    </div>
  );
}

function MediaLoading({ className }) {
  return (
    <div className={cn('flex items-center justify-center rounded-md bg-black/[0.04]', className)}>
      <Loader2 className="h-5 w-5 animate-spin text-gray-400" />
    </div>
  );
}

function VoiceNote({ src, loading, outbound, expired }) {
  const audioRef = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [rate, setRate] = useState(1);

  if (loading) {
    return (
      <div className="flex w-64 max-w-full items-center gap-3 py-1">
        <div className="flex h-9 w-9 items-center justify-center rounded-full bg-black/[0.06]">
          <Loader2 className="h-4 w-4 animate-spin text-gray-500" />
        </div>
        <div className="h-1 flex-1 rounded-full bg-black/10" />
      </div>
    );
  }
  if (!src)
    return (
      <MediaUnavailable
        icon={MicOff}
        label={expired ? `Voice message expired (WhatsApp keeps media for 30 days)` : 'Voice message unavailable'}
      />
    );

  const toggle = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) el.play().catch(() => setPlaying(false));
    else el.pause();
  };
  const seek = (e) => {
    const el = audioRef.current;
    if (!el || !duration) return;
    el.currentTime = (Number(e.target.value) / 100) * duration;
  };
  const progress = duration ? (current / duration) * 100 : 0;
  const cycleRate = () => {
    const next = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
    setRate(next);
    if (audioRef.current) audioRef.current.playbackRate = next;
  };

  return (
    <div className="flex w-64 max-w-full items-center gap-3 py-1">
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onPlay={(e) => {
          e.currentTarget.playbackRate = rate;
          setPlaying(true);
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setCurrent(0);
        }}
        onTimeUpdate={(e) => setCurrent(e.currentTarget.currentTime)}
        // WhatsApp's ogg/opus files report Infinity until fully read.
        onLoadedMetadata={(e) => Number.isFinite(e.currentTarget.duration) && setDuration(e.currentTarget.duration)}
        onDurationChange={(e) => Number.isFinite(e.currentTarget.duration) && setDuration(e.currentTarget.duration)}
      />
      <button
        type="button"
        onClick={toggle}
        aria-label={playing ? 'Pause voice message' : 'Play voice message'}
        className={cn(
          'flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white transition-colors',
          outbound ? 'bg-[#128C7E] hover:bg-[#0f7a6e]' : 'bg-[#25D366] hover:bg-[#1fb85a]',
        )}
      >
        {playing ? <Pause className="h-4 w-4 fill-current" /> : <Play className="ml-0.5 h-4 w-4 fill-current" />}
      </button>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <input
          type="range"
          min="0"
          max="100"
          step="0.1"
          value={progress}
          onChange={seek}
          aria-label="Seek"
          className="h-1 w-full cursor-pointer appearance-none rounded-full accent-[#128C7E]"
          style={{
            background: `linear-gradient(to right, #128C7E ${progress}%, rgba(0,0,0,0.12) ${progress}%)`,
          }}
        />
        <div className="flex items-center gap-2">
          <span className="text-[11px] tabular-nums text-gray-500">
            {formatDuration(playing || current ? current : duration)}
          </span>
          {playing || current || rate !== 1 ? (
            <button
              type="button"
              onClick={cycleRate}
              aria-label={`Playback speed ${rate}×`}
              title="Playback speed"
              className="rounded-full bg-black/[0.08] px-1.5 text-[11px] font-semibold leading-4 text-gray-600 hover:bg-black/[0.12]"
            >
              {rate}×
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

// Full-screen photo, like WhatsApp's: a back arrow, close and save clear of
// the iPhone notch; tap outside the photo or swipe it down to close; the
// phone's Back gesture closes it instead of leaving the chat. On a phone,
// Save uses the share sheet: a download link opened the photo in place of
// the home-screen app with no way back.
async function savePhoto(src) {
  try {
    const blob = await (await fetch(src)).blob();
    const file = new File([blob], `photo.${(blob.type.split('/')[1] || 'jpg').split(';')[0]}`, { type: blob.type });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file] });
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } catch (e) {
    if (e?.name !== 'AbortError') toast.error('Could not save the photo');
  }
}

function ImageLightbox({ src, open, onOpenChange }) {
  const [dragY, setDragY] = useState(0);
  const startY = useRef(null);
  const closeRef = useRef(onOpenChange);
  useEffect(() => {
    closeRef.current = onOpenChange;
  }, [onOpenChange]);

  // Back gesture / button closes the photo first.
  useEffect(() => {
    if (!open) return undefined;
    window.history.pushState({ waPhoto: true }, '');
    let poppedByBack = false;
    const onPop = () => {
      poppedByBack = true;
      setDragY(0);
      closeRef.current(false);
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      // Closed with a button: drop the entry we pushed.
      if (!poppedByBack && window.history.state?.waPhoto) window.history.back();
    };
  }, [open]);

  const close = () => {
    setDragY(0);
    onOpenChange(false);
  };
  const btn = 'flex h-10 w-10 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/60';
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          className="fixed inset-0 z-[90] bg-black/90"
          style={{ opacity: dragY ? Math.max(0.3, 1 - dragY / 400) : undefined }}
        />
        <DialogPrimitive.Content
          className="fixed inset-0 z-[100] flex items-center justify-center px-2 outline-none sm:p-10"
          style={{ paddingTop: 'calc(env(safe-area-inset-top) + 64px)', paddingBottom: 'calc(env(safe-area-inset-bottom) + 16px)' }}
          onClick={(e) => {
            if (e.target === e.currentTarget) close();
          }}
          onTouchStart={(e) => {
            startY.current = e.touches[0].clientY;
          }}
          onTouchMove={(e) => {
            if (startY.current == null) return;
            setDragY(Math.max(0, e.touches[0].clientY - startY.current));
          }}
          onTouchEnd={() => {
            if (dragY > 120) close();
            else setDragY(0);
            startY.current = null;
          }}
        >
          <DialogPrimitive.Title className="sr-only">Photo</DialogPrimitive.Title>
          <img
            src={src}
            alt=""
            className="max-h-full max-w-full rounded-md object-contain shadow-2xl transition-transform duration-75"
            style={{ transform: dragY ? `translateY(${dragY}px)` : undefined }}
          />
          <div
            className="absolute inset-x-0 top-0 flex items-center justify-between px-3"
            style={{ paddingTop: 'calc(env(safe-area-inset-top) + 10px)' }}
          >
            <button type="button" onClick={close} className={btn} aria-label="Back to chat">
              <ArrowLeft className="h-5 w-5" />
            </button>
            <div className="flex gap-2">
              <button type="button" onClick={() => savePhoto(src)} className={btn} aria-label="Save photo">
                <Download className="h-5 w-5" />
              </button>
              <DialogPrimitive.Close className={btn} aria-label="Close">
                <X className="h-5 w-5" />
              </DialogPrimitive.Close>
            </div>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

// A square preview of a photo or video message, for the contact info panel.
export function MediaThumb({ msg, className }) {
  const media = useMediaSrc(msg);
  const [open, setOpen] = useState(false);
  const isVideo = msg.message_type === 'video';
  return (
    <>
      <button
        type="button"
        onClick={() => media.src && (isVideo ? window.open(media.src, '_blank', 'noopener') : setOpen(true))}
        className={cn('relative overflow-hidden rounded-md bg-[#E9EDEF]', className)}
        aria-label={isVideo ? 'Open video' : 'Open photo'}
        title={media.expired ? 'Expired: WhatsApp keeps media for 30 days' : undefined}
      >
        {media.src ? (
          isVideo ? (
            <>
              <video src={media.src} preload="metadata" muted className="h-full w-full object-cover" />
              <span className="absolute inset-0 flex items-center justify-center">
                <Play className="h-6 w-6 fill-white text-white drop-shadow" />
              </span>
            </>
          ) : (
            <img src={media.src} alt="" className="h-full w-full object-cover" />
          )
        ) : media.loading ? (
          <Loader2 className="absolute left-1/2 top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 animate-spin text-gray-400" />
        ) : (
          <ImageOff className="absolute left-1/2 top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 text-gray-400" />
        )}
      </button>
      {media.src && !isVideo ? <ImageLightbox src={media.src} open={open} onOpenChange={setOpen} /> : null}
    </>
  );
}

function PhotoMessage({ src, loading, sticker, expired }) {
  const [open, setOpen] = useState(false);
  const [broken, setBroken] = useState(false);

  if (loading) return <MediaLoading className="h-60 w-[330px] max-w-full" />;
  if (!src || broken)
    return (
      <MediaUnavailable icon={ImageOff} label={expired ? `Photo expired (WhatsApp keeps media for 30 days)` : 'Photo unavailable'} />
    );

  if (sticker) return <img src={src} alt="Sticker" className="h-32 w-32 object-contain" onError={() => setBroken(true)} />;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="block w-[330px] max-w-full overflow-hidden rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-[#25D366]"
      >
        <img
          src={src}
          alt="Photo"
          className="max-h-[330px] w-full object-cover transition-opacity hover:opacity-95"
          onError={() => setBroken(true)}
        />
      </button>
      <ImageLightbox src={src} open={open} onOpenChange={setOpen} />
    </>
  );
}

function VideoMessage({ src, loading, expired }) {
  if (loading) return <MediaLoading className="h-60 w-[330px] max-w-full" />;
  if (!src)
    return (
      <MediaUnavailable icon={VideoOff} label={expired ? `Video expired (WhatsApp keeps media for 30 days)` : 'Video unavailable'} />
    );
  return <video controls preload="metadata" src={src} className="max-h-[330px] w-[330px] max-w-full rounded-md bg-black" />;
}

function DocumentMessage({ msg, src, loading }) {
  const ext = (msg.media_mime_type || '').split('/').pop()?.split(';')[0]?.toUpperCase();
  return (
    <div className="flex w-72 max-w-full items-center gap-3 rounded-md bg-black/[0.04] p-2.5">
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-white text-[#128C7E] shadow-sm">
        <FileText className="h-5 w-5" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium text-gray-900">{captionOf(msg) || 'Document'}</div>
        <div className="text-[11px] text-gray-500">
          {loading ? 'Loading…' : src ? ext || 'File' : 'Unavailable'}
        </div>
      </div>
      {src ? (
        <a
          href={src}
          download
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Download document"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-gray-500 hover:bg-black/5 hover:text-gray-700"
        >
          <Download className="h-4 w-4" />
        </a>
      ) : null}
    </div>
  );
}

/* ── Non-media content ─────────────────────────────────────────────────── */

function CallEvent({ msg, inbound }) {
  let duration = null;
  let status = 'completed';
  if (msg.body?.startsWith('__call_event__')) {
    for (const part of msg.body.split('|')) {
      if (part.startsWith('status=')) status = part.slice(7);
      if (part.startsWith('duration=')) duration = parseInt(part.slice(9), 10) || 0;
    }
  }
  const missed = !duration || status !== 'COMPLETED';
  const Icon = missed ? PhoneMissed : inbound ? PhoneIncoming : PhoneOutgoing;
  return (
    <div className="flex items-center gap-3 py-0.5 pr-2">
      <div
        className={cn(
          'flex h-9 w-9 shrink-0 items-center justify-center rounded-full',
          missed ? 'bg-red-50 text-red-500' : 'bg-[#25D366]/10 text-[#128C7E]',
        )}
      >
        <Icon className="h-4 w-4" />
      </div>
      <div>
        <div className="text-[14px] font-medium text-gray-900">
          {missed ? 'Missed voice call' : inbound ? 'Incoming voice call' : 'Outgoing voice call'}
        </div>
        <div className="text-[12px] text-gray-500">{missed ? 'Tap to call back' : formatCallDuration(duration)}</div>
      </div>
    </div>
  );
}

// spacer reserves room on the last line for the absolutely-positioned time,
// so short messages keep the time inline the way WhatsApp does.
function BodyText({ children, spacer = 0, className }) {
  return (
    <div className={cn('whitespace-pre-wrap break-words text-[14.2px] leading-[19px] text-gray-900', className)}>
      {typeof children === 'string' ? <RichText text={children} /> : children}
      {spacer ? <span className="inline-block h-3 align-bottom" style={{ width: spacer }} aria-hidden="true" /> : null}
    </div>
  );
}

// A 3×3 block of OpenStreetMap tiles centred on the pin — a map thumbnail
// without a maps API key.
function MapThumb({ lat, lng }) {
  const W = 290;
  const H = 150;
  const z = 15;
  const n = 2 ** z;
  const x = ((lng + 180) / 360) * n;
  const latRad = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  const tx = Math.floor(x);
  const ty = Math.floor(y);
  const left = W / 2 - (x - tx + 1) * 256;
  const top = H / 2 - (y - ty + 1) * 256;
  const tiles = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      tiles.push(
        <img
          key={`${dx},${dy}`}
          src={`https://tile.openstreetmap.org/${z}/${(tx + dx + n) % n}/${ty + dy}.png`}
          alt=""
          draggable={false}
          className="absolute h-64 w-64 max-w-none"
          style={{ left: (dx + 1) * 256, top: (dy + 1) * 256 }}
        />,
      );
    }
  }
  return (
    <div className="relative overflow-hidden rounded-md bg-[#E5E3DF]" style={{ width: W, height: H, maxWidth: '100%' }}>
      <div className="absolute" style={{ left, top, width: 768, height: 768 }}>
        {tiles}
      </div>
      <MapPin className="absolute left-1/2 top-1/2 h-8 w-8 -translate-x-1/2 -translate-y-full fill-[#EA4335] text-white drop-shadow" />
      <span className="absolute bottom-0 right-0 bg-white/80 px-1 text-[9px] text-gray-600">© OpenStreetMap</span>
    </div>
  );
}

function LocationMessage({ msg }) {
  const { link, lat, lng, lines } = parseLocation(msg.body);
  return (
    <a href={link || undefined} target="_blank" rel="noopener noreferrer" className="block w-[290px] max-w-full">
      {lat !== null && lng !== null ? (
        <MapThumb lat={lat} lng={lng} />
      ) : (
        <div className="flex h-24 items-center justify-center rounded-md bg-black/[0.04]">
          <MapPin className="h-6 w-6 text-gray-400" />
        </div>
      )}
      <div className="px-1.5 pb-1 pt-1.5">
        {lines.length ? (
          lines.map((line, i) => (
            <div key={i} className={cn('truncate', i === 0 ? 'text-[14px] text-gray-900' : 'text-[12.5px] text-gray-500')}>
              {line}
            </div>
          ))
        ) : (
          <div className="text-[14px] text-gray-900">Location</div>
        )}
      </div>
    </a>
  );
}

// "Name · +61 400 000 000", one line per shared contact.
function ContactsMessage({ msg }) {
  const cards = (msg.body || '')
    .split('\n')
    .filter((l) => l && !PLACEHOLDER_RE.test(l))
    .map((line) => {
      const [name, phones = ''] = line.split(' · ');
      return { name, phone: phones.split(',')[0]?.trim() };
    });
  if (!cards.length) return <MediaUnavailable icon={Contact} label="Contact card" />;
  return (
    <div className="w-64 max-w-full divide-y divide-black/[0.06]">
      {cards.map((c, i) => (
        <div key={i} className="flex items-center gap-3 py-1.5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#DFE5E7] text-[#8696A0]">
            <Contact className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-[14.5px] text-gray-900">{c.name || c.phone}</div>
            {c.phone && c.name ? <div className="truncate text-[12.5px] text-gray-500">{c.phone}</div> : null}
          </div>
        </div>
      ))}
    </div>
  );
}

function Label({ icon, children }) {
  const Icon = icon;
  return (
    <div className="mb-1 flex items-center gap-1 text-[11px] font-medium uppercase tracking-wide text-gray-500">
      <Icon className="h-3 w-3" />
      {children}
    </div>
  );
}

function MessageContent({ msg, inbound, media, spacer }) {
  const type = msg.message_type || 'text';
  const caption = captionOf(msg);

  switch (type) {
    case 'call_event':
      return <CallEvent msg={msg} inbound={inbound} />;
    case 'audio':
      return <VoiceNote src={media.src} loading={media.loading} outbound={!inbound} expired={media.expired} />;
    case 'image':
    case 'sticker':
      return (
        <div className="flex flex-col gap-1.5">
          <PhotoMessage
            src={media.src}
            loading={media.loading}
            sticker={type === 'sticker'}
            expired={media.expired}
          />
          {caption ? (
            <BodyText spacer={spacer} className="px-1.5 pb-1">
              {caption}
            </BodyText>
          ) : null}
        </div>
      );
    case 'video':
      return (
        <div className="flex flex-col gap-1.5">
          <VideoMessage src={media.src} loading={media.loading} expired={media.expired} />
          {caption ? (
            <BodyText spacer={spacer} className="px-1.5 pb-1">
              {caption}
            </BodyText>
          ) : null}
        </div>
      );
    case 'document':
      // The file name (or caption) is shown on the card itself.
      return <DocumentMessage msg={msg} src={media.src} loading={media.loading} />;
    case 'template': {
      const { name, text } = templateParts(msg.body);
      return (
        <>
          <Label icon={LayoutTemplate}>Template</Label>
          {text ? (
            <BodyText spacer={spacer}>{text}</BodyText>
          ) : (
            <BodyText spacer={spacer} className="italic text-gray-500">
              Sent the “{name}” template
            </BodyText>
          )}
        </>
      );
    }
    case 'voice_call':
      // Message sent with a WhatsApp call button; mirror how the contact sees it.
      return (
        <>
          <BodyText>{(msg.body || '').replace(/^\[Call Button\]\s*/, '')}</BodyText>
          <div className="-mx-2.5 mt-2 flex items-center justify-center gap-2 border-t border-black/[0.08] pt-2 text-[14px] font-medium text-[#027EB5]">
            <Phone className="h-4 w-4" />
            Call ScoreSmart
          </div>
        </>
      );
    case 'call_permission':
    case 'call_permission_request':
      return (
        <div className="flex items-center gap-2 text-[13px] text-gray-700">
          <ShieldCheck className="h-4 w-4 shrink-0 text-[#128C7E]" />
          {(msg.body || '').replace(/^\[|\]$/g, '')}
        </div>
      );
    case 'interactive':
      return caption ? (
        <>
          <Label icon={Info}>Reply</Label>
          <BodyText spacer={spacer}>{caption}</BodyText>
        </>
      ) : (
        <MediaUnavailable icon={Info} label="Interactive message" />
      );
    case 'location':
      return <LocationMessage msg={msg} />;
    case 'contacts':
      return <ContactsMessage msg={msg} />;
    case 'unsupported': {
      const { title, hint } = unsupportedInfo(msg);
      return (
        <div className="flex w-72 max-w-full gap-2.5 rounded-md bg-black/[0.04] px-3 py-2.5">
          <EyeOff className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
          <div>
            <div className="text-[13px] text-gray-700">{title}</div>
            <div className="mt-0.5 text-[12px] text-gray-500">{hint}</div>
          </div>
        </div>
      );
    }
    case 'text':
    case 'automated':
      return <BodyText spacer={spacer}>{caption || msg.body || ''}</BodyText>;
    default:
      return caption ? (
        <BodyText spacer={spacer}>{caption}</BodyText>
      ) : (
        <MediaUnavailable icon={Info} label="This message type isn't supported yet" />
      );
  }
}

function DeliveryStatus({ status }) {
  if (status === 'read') return <CheckCheck className="h-[15px] w-[15px] text-[#53BDEB]" aria-label="Read" />;
  if (status === 'delivered') return <CheckCheck className="h-[15px] w-[15px] text-gray-400" aria-label="Delivered" />;
  if (status === 'failed') return <Info className="h-[13px] w-[13px] text-red-500" aria-label="Failed" />;
  if (status === 'pending') return <Clock className="h-[12px] w-[12px] text-gray-400" aria-label="Sending" />;
  if (status === 'template_pending')
    return <Clock className="h-[12px] w-[12px] text-amber-500" aria-label="Waiting for template approval" />;
  return <Check className="h-[15px] w-[15px] text-gray-400" aria-label="Sent" />;
}

// A message typed to a closed 24-hour window goes out as an auto-made
// template (backend inbox_templates). Under it, one small status pill:
// Awaiting approval -> Approved -> Delivered. Tapping it explains.
const TEMPLATE_STEPS = ['Awaiting approval', 'Template approved', 'Delivered'];
const PILL_TEXT = {
  wait: 'Awaiting approval',
  approved: 'Approved · sending',
  delivered: 'Delivered',
  read: 'Read',
  text: 'Sent',
  warn: 'Not approved',
  error: 'Not delivered',
};

function pillKind(stage, msg) {
  if (stage.tone === 'error') return 'error';
  if (stage.tone === 'warn') return 'warn';
  if (stage.step === 2) return msg.status === 'read' ? 'read' : 'delivered';
  if (msg.template_state === 'text') return 'text';
  if (stage.step === 1) return 'approved';
  return 'wait';
}

function TemplateStages({ msg }) {
  const [open, setOpen] = useState(false);
  const stage = templateStage(msg);
  // Delivered (or read): the bubble's own ticks say so, the pill goes away.
  if (!stage || stage.step === 2) return null;
  const kind = pillKind(stage, msg);
  const style =
    kind === 'error'
      ? 'bg-red-50 text-red-700 ring-red-200'
      : kind === 'warn' || kind === 'wait'
        ? 'bg-amber-50 text-amber-800 ring-amber-200'
        : 'bg-emerald-50 text-emerald-800 ring-emerald-200';
  const Icon = kind === 'error' || kind === 'warn' ? Info : kind === 'wait' ? Clock : kind === 'approved' || kind === 'text' ? Check : CheckCheck;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cn(
          'mt-1 inline-flex items-center gap-1.5 rounded-full px-2 py-[3px] text-[11px] font-medium leading-none ring-1 transition-colors hover:brightness-95',
          style,
        )}
        data-testid="template-stages"
        aria-label={`Template: ${stage.label}`}
      >
        <Icon className={cn('h-3 w-3', kind === 'wait' && 'animate-pulse')} />
        <span>{PILL_TEXT[kind]}</span>
        {kind !== 'error' ? (
          <span className="ml-0.5 flex items-center gap-[3px]" aria-hidden="true">
            {TEMPLATE_STEPS.map((label, i) => (
              <span
                key={label}
                className={cn('h-1.5 w-1.5 rounded-full', i <= stage.step ? 'bg-current' : 'bg-current opacity-25')}
              />
            ))}
          </span>
        ) : null}
      </button>
      <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/40" />
          <DialogPrimitive.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-32px)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-xl bg-white p-5 shadow-xl focus:outline-none">
            <DialogPrimitive.Title className="text-[15px] font-semibold text-gray-900">
              Sent as a WhatsApp template
            </DialogPrimitive.Title>
            <DialogPrimitive.Description className="mt-1.5 text-[13px] leading-relaxed text-gray-600">
              This contact hasn&apos;t messaged in the last 24 hours, so WhatsApp only allows an approved template.
              Your message was turned into one and sent to Meta for approval. It is delivered as soon as Meta
              approves it, or straight away as a normal message if they reply first.
            </DialogPrimitive.Description>
            <ol className="mt-4 space-y-2.5">
              {TEMPLATE_STEPS.map((label, i) => {
                const done = stage.step >= 0 && i <= stage.step;
                const current = i === stage.step;
                return (
                  <li key={label} className="flex items-center gap-2.5 text-[13px]">
                    <span
                      className={cn(
                        'flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold',
                        done ? 'bg-[#25D366] text-white' : 'bg-gray-100 text-gray-400',
                      )}
                    >
                      {done && !current ? <Check className="h-3 w-3" /> : i + 1}
                    </span>
                    <span className={cn(current ? 'font-semibold text-gray-900' : done ? 'text-gray-700' : 'text-gray-400')}>
                      {label}
                    </span>
                  </li>
                );
              })}
            </ol>
            {stage.tone === 'warn' || stage.tone === 'error' ? (
              <p
                className={cn(
                  'mt-4 rounded-lg px-3 py-2 text-[12px] leading-relaxed',
                  stage.tone === 'error' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-800',
                )}
              >
                {stage.label}
                {msg.error_title && stage.tone === 'warn' ? ` (${msg.error_title})` : ''}
              </p>
            ) : null}
            <div className="mt-5 flex justify-end">
              <DialogPrimitive.Close className="rounded-lg bg-[#008069] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#006e5a]">
                Got it
              </DialogPrimitive.Close>
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  );
}

// WhatsApp's quick reactions.
const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

/** The quoted message at the top of a reply, as WhatsApp draws it. */
export function QuotedMessage({ quoted, contactName, onClick, className }) {
  const { icon: Icon, text } = messagePreview(quoted);
  const mine = quoted && quoted.direction !== 'inbound';
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      className={cn(
        'flex w-full min-w-0 overflow-hidden rounded-md bg-black/[0.05] text-left enabled:hover:bg-black/[0.08]',
        className,
      )}
    >
      <span className={cn('w-1 shrink-0', mine ? 'bg-[#06CF9C]' : 'bg-[#53BDEB]')} />
      <span className="min-w-0 flex-1 px-2 py-1.5">
        <span className={cn('block truncate text-[12.5px] font-medium', mine ? 'text-[#06A77D]' : 'text-[#1FA2D8]')}>
          {quoted ? (mine ? 'You' : contactName || 'Contact') : ''}
        </span>
        <span className="flex items-center gap-1 text-[13px] leading-[18px] text-gray-600">
          {Icon ? <Icon className="h-3.5 w-3.5 shrink-0 text-gray-500" /> : null}
          <span className="line-clamp-2 break-words">{text}</span>
        </span>
      </span>
    </button>
  );
}

/** The Meta ad a chat came from (Click-to-WhatsApp), shown above its first message. */
function AdReferralCard({ referral }) {
  const { image_url: image, headline, body, source_url: link } = referral;
  const content = (
    <>
      {image ? <img src={image} alt="" loading="lazy" className="max-h-44 w-full object-cover" /> : null}
      <span className="block px-2.5 py-1.5">
        <span className="block text-[11px] font-medium uppercase tracking-wide text-[#1FA2D8]">Ad</span>
        {headline ? <span className="block text-[13.5px] font-semibold leading-[18px] text-gray-800">{headline}</span> : null}
        {body ? <span className="line-clamp-3 block text-[12.5px] leading-[17px] text-gray-600">{body}</span> : null}
        {link ? (
          <span className="mt-1 inline-flex items-center gap-1 text-[12px] text-[#1FA2D8]">
            <ExternalLink className="h-3 w-3" />
            View ad
          </span>
        ) : null}
      </span>
    </>
  );
  const className = 'mb-1 block overflow-hidden rounded-md border border-black/[0.06] bg-black/[0.03]';
  return link ? (
    <a href={link} target="_blank" rel="noreferrer" className={cn(className, 'hover:bg-black/[0.06]')}>
      {content}
    </a>
  ) : (
    <div className={className}>{content}</div>
  );
}

function MessageMenu({ msg, media, inbound }) {
  const actions = useContext(MessageActionsContext);
  const type = msg.message_type || 'text';
  const text = captionOf(msg);
  const location = type === 'location' ? parseLocation(msg.body) : null;
  const copyable =
    text && !['call_event', 'location', 'call_permission', 'call_permission_request'].includes(type) && !text.startsWith('__');
  const fileName = type === 'document' ? text || 'document' : `whatsapp-${type}-${msg.wa_message_id || msg.id || 'file'}`;
  // A message still being sent has no ids yet.
  const saved = Boolean(msg.id && !String(msg.id).startsWith('temp_'));
  const onWhatsApp = saved && Boolean(msg.wa_message_id) && !RECORD_TYPES.includes(type);
  const windowOpen = actions?.windowOpen;
  const closedHint = 'WhatsApp only allows this within 24 hours of their last message';
  const reacted = msg.reactions?.outbound;

  const items = [
    actions && saved && !inbound && { label: 'Message info', icon: Info, onSelect: () => actions.onInfo(msg) },
    actions && onWhatsApp && {
      label: 'Reply',
      icon: CornerUpLeft,
      disabled: !windowOpen,
      title: windowOpen ? undefined : closedHint,
      onSelect: () => actions.onReply(msg),
    },
    copyable && {
      label: 'Copy',
      icon: Copy,
      onSelect: () =>
        navigator.clipboard
          .writeText(type === 'voice_call' ? text.replace(/^\[Call Button\]\s*/, '') : text)
          .then(() => toast.success('Copied'))
          .catch(() => toast.error('Could not copy')),
    },
    actions && saved && !RECORD_TYPES.includes(type) && type !== 'voice_call' && {
      label: 'Forward',
      icon: Forward,
      onSelect: () => actions.onForward(msg),
    },
    media.src && { label: 'Download', icon: Download, href: media.src, download: fileName },
    location?.link && { label: 'Open in Google Maps', icon: ExternalLink, href: location.link },
    actions && saved && {
      label: msg.pinned_at ? 'Unpin' : 'Pin',
      icon: msg.pinned_at ? PinOff : Pin,
      onSelect: () => actions.onTogglePin(msg),
    },
    actions && saved && {
      label: msg.starred ? 'Unstar' : 'Star',
      icon: msg.starred ? StarOff : Star,
      onSelect: () => actions.onToggleStar(msg),
    },
    // A voice note WhatsApp didn't deliver goes again only when someone asks.
    actions && saved && !inbound && type === 'audio' && msg.status === 'failed' && msg.media_id && {
      label: 'Send again',
      icon: RotateCcw,
      disabled: !windowOpen,
      title: windowOpen ? undefined : closedHint,
      onSelect: () => actions.onResend(msg),
    },
    actions && saved && {
      // Still waiting for its template: deleting it means it is never sent.
      label: msg.template_state === 'pending' ? 'Cancel and delete' : 'Delete for me',
      icon: Trash2,
      danger: true,
      onSelect: () => actions.onDelete(msg),
    },
  ].filter(Boolean);
  if (!items.length) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Message options"
          className={cn(
            'absolute right-1 top-1 z-10 flex h-6 w-6 items-center justify-center rounded-full text-gray-500 opacity-0 transition-opacity focus:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100',
            inbound ? 'bg-white/90' : 'bg-[#D9FDD3]/90',
          )}
        >
          <ChevronDown className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={inbound ? 'start' : 'end'} className="w-56">
        {actions && onWhatsApp ? (
          <div
            className="mb-1 flex items-center justify-between gap-0.5 border-b border-black/[0.06] px-1 pb-1.5 pt-0.5"
            title={windowOpen ? undefined : closedHint}
          >
            {QUICK_REACTIONS.map((emoji) => (
              <DropdownMenuItem
                key={emoji}
                disabled={!windowOpen}
                onSelect={() => actions.onReact(msg, reacted === emoji ? '' : emoji)}
                aria-label={reacted === emoji ? `Remove ${emoji} reaction` : `React ${emoji}`}
                className={cn(
                  'h-8 w-8 justify-center rounded-full p-0 text-[19px]',
                  reacted === emoji && 'bg-black/[0.08]',
                )}
              >
                {emoji}
              </DropdownMenuItem>
            ))}
          </div>
        ) : null}
        {items.map((a) =>
          a.href ? (
            <DropdownMenuItem key={a.label} asChild className="gap-3">
              <a href={a.href} download={a.download} target="_blank" rel="noopener noreferrer">
                <a.icon className="h-4 w-4 text-gray-500" />
                {a.label}
              </a>
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              key={a.label}
              onSelect={a.onSelect}
              disabled={a.disabled}
              title={a.title}
              className={cn('gap-3', a.danger && 'text-red-600 focus:text-red-700')}
            >
              <a.icon className={cn('h-4 w-4', a.danger ? 'text-red-500' : 'text-gray-500')} />
              {a.label}
            </DropdownMenuItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The emoji pill under a message: the contact's reaction and ours. */
function Reactions({ reactions, inbound, onRemoveOwn }) {
  const theirs = reactions?.inbound;
  const ours = reactions?.outbound;
  if (!theirs && !ours) return null;
  const emojis = [...new Set([theirs, ours].filter(Boolean))];
  return (
    <button
      type="button"
      onClick={ours && onRemoveOwn ? onRemoveOwn : undefined}
      title={[theirs && `They reacted ${theirs}`, ours && `You reacted ${ours}${onRemoveOwn ? ' · click to remove' : ''}`]
        .filter(Boolean)
        .join('\n')}
      className={cn(
        'absolute -bottom-3.5 z-10 flex h-[22px] items-center gap-0.5 rounded-full bg-white px-1.5 text-[13px] leading-none shadow-[0_1px_2px_rgba(11,20,26,0.2)]',
        inbound ? 'left-2' : 'right-2',
        !(ours && onRemoveOwn) && 'cursor-default',
      )}
    >
      {emojis.map((e) => (
        <span key={e}>{e}</span>
      ))}
      {theirs && ours && theirs !== ours ? null : theirs && ours ? <span className="ml-0.5 text-[11px] text-gray-500">2</span> : null}
    </button>
  );
}

export const MessageBubble = memo(function MessageBubble({
  msg,
  groupStart = true,
  highlight = '',
  activeMatch = false,
  quoted = null,
}) {
  const rootRef = useRef(null);
  const nearViewport = useNearViewport(rootRef, hasFetchableMedia(msg));
  const media = useMediaSrc(msg, nearViewport);
  const actions = useContext(MessageActionsContext);
  if (!msg) return null;

  const inbound = msg.direction === 'inbound';
  const isAiReply = msg.ai_intent?.startsWith('reply_to_');
  const type = msg.message_type || 'text';
  const visual =
    (['image', 'video', 'sticker'].includes(type) && (media.src || media.loading)) || type === 'location';
  const sticker = type === 'sticker' && media.src;
  const caption = captionOf(msg);
  const overlayTime = visual && !caption && type !== 'location';
  const endsWithText =
    ['text', 'automated', 'template'].includes(type) ||
    (caption && !['location', 'contacts', 'document', 'audio', 'voice_call', 'call_event', 'call_permission', 'call_permission_request'].includes(type));
  const spacer = endsWithText ? (inbound ? 40 : 58) + (isAiReply ? 16 : 0) : 0;

  const hasReactions = Boolean(msg.reactions?.inbound || msg.reactions?.outbound);
  const failed = msg.template_state ? null : failureReason(msg);

  return (
    <div
      ref={rootRef}
      className={cn(
        'flex w-full flex-col',
        inbound ? 'items-start' : 'items-end',
        groupStart ? 'mt-2' : 'mt-0.5',
        hasReactions && 'mb-4',
      )}
    >
      <div
        className={cn(
          'group relative max-w-[85%] sm:max-w-[65%]',
          sticker ? '' : 'rounded-lg shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]',
          activeMatch && 'ring-2 ring-[#FFD000] ring-offset-1 ring-offset-[#EFEAE2]',
          !sticker && (inbound ? 'bg-white' : 'bg-[#D9FDD3]'),
          !sticker && groupStart && (inbound ? 'rounded-tl-none' : 'rounded-tr-none'),
          visual ? 'p-1' : 'px-2.5 pb-1.5 pt-1.5',
        )}
      >
        {!sticker && groupStart ? (
          // Bubble tail, as in WhatsApp: only on the first message of a run.
          <svg
            viewBox="0 0 8 13"
            className={cn(
              'absolute top-0 h-[13px] w-2',
              inbound ? '-left-2 fill-white' : '-right-2 fill-[#D9FDD3] -scale-x-100',
            )}
            aria-hidden="true"
          >
            <path d="M1.533 3.568 8 12.193V1H2.812C1.042 1 .474 2.156 1.533 3.568z" />
          </svg>
        ) : null}

        <MessageMenu msg={msg} media={media} inbound={inbound} />
        {msg.forwarded ? (
          <div className={cn('flex items-center gap-1 text-[12px] italic text-gray-500', visual ? 'px-1.5 pt-0.5' : 'mb-0.5')}>
            <Forward className="h-3 w-3" />
            Forwarded
          </div>
        ) : null}
        {msg.reply_to ? (
          <QuotedMessage
            quoted={quoted}
            contactName={actions?.contactName}
            onClick={quoted && actions ? () => actions.onJump(quoted) : undefined}
            className={cn('mb-1', visual ? '' : 'min-w-[180px]')}
          />
        ) : null}
        {msg.metadata?.referral ? (
          <div className={cn(visual ? 'px-1.5 pt-0.5' : '')}>
            <AdReferralCard referral={msg.metadata.referral} />
          </div>
        ) : null}
        <HighlightContext.Provider value={highlight}>
          <MessageContent msg={msg} inbound={inbound} media={media} spacer={spacer} />
        </HighlightContext.Provider>

        <div
          className={cn(
            'flex items-center justify-end gap-1 text-[11px] leading-none text-gray-500',
            overlayTime
              ? 'absolute bottom-2 right-2.5 rounded-full bg-black/40 px-1.5 py-1 text-white'
              : endsWithText || (type === 'audio' && media.src)
                ? 'absolute bottom-1.5 right-2.5'
                : 'mt-1',
          )}
        >
          {msg.starred ? <Star className="h-3 w-3 fill-current" aria-label="Starred" /> : null}
          {isAiReply ? <Bot className="h-3 w-3" aria-label="AI auto-reply" title="AI auto-reply" /> : null}
          <span className="tabular-nums">{formatTime(msg.created_at)}</span>
          {!inbound && type !== 'call_event' ? <DeliveryStatus status={msg.status} /> : null}
        </div>
        <Reactions
          reactions={msg.reactions}
          inbound={inbound}
          onRemoveOwn={actions?.windowOpen ? () => actions.onReact(msg, '') : undefined}
        />
      </div>
      {!inbound ? <TemplateStages msg={msg} /> : null}
      {failed ? (
        <div className={cn('mt-1 flex items-center gap-1 text-[11px] text-red-600', hasReactions && 'mt-5')}>
          <Info className="h-3 w-3" />
          {failed}
        </div>
      ) : null}
    </div>
  );
});
