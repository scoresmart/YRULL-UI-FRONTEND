import { createContext } from 'react';
import { Camera, Contact, EyeOff, FileText, LayoutTemplate, MapPin, Mic, Phone, Video } from 'lucide-react';

/*
 * Message helpers shared by the bubble, the reply bar and the pinned-message
 * bar. Kept out of MessageBubble.jsx so that file only exports components.
 */

// "[image]", "[audio]" … is what the backend stores for media with no caption.
export const PLACEHOLDER_RE = /^\[\w+\]$/;
// Templates sent before the backend recorded their wording were stored as
// "[Template] name", "[template:name]" or "[Template: name] the text…".
// Show the message where there is one, and the template's name otherwise.
const TEMPLATE_PREFIX_RE = /^\[template:?\s*([^\]]*)\]\s*/i;

export function templateParts(body) {
  const text = (body || '').trim();
  const match = TEMPLATE_PREFIX_RE.exec(text);
  if (!match) return { text };
  return { name: match[1].trim(), text: text.slice(match[0].length).trim() };
}

export function captionOf(msg) {
  const body = (msg.body || '').trim();
  return body && !PLACEHOLDER_RE.test(body) ? body : '';
}

// The backend stores a location as "name\naddress\nhttps://maps.google.com/?q=lat,lng".
export function parseLocation(body) {
  const lines = (body || '').split('\n').filter(Boolean);
  const link = lines.find((l) => l.startsWith('https://maps.google.com/?q='));
  const [lat, lng] = (link?.split('?q=')[1] || '').split(',').map(Number);
  return {
    link,
    lat: Number.isFinite(lat) ? lat : null,
    lng: Number.isFinite(lng) ? lng : null,
    lines: lines.filter((l) => l !== link),
  };
}

// Messages that record something rather than say it: no reply, react or forward.
export const RECORD_TYPES = ['call_event', 'call_permission', 'call_permission_request'];

/**
 * What the chat window offers each message: reply, react, forward, star, pin,
 * delete for me and message info. Provided by ChatWindow; null elsewhere, and
 * then the menu keeps to copy and download.
 */
export const MessageActionsContext = createContext(null);

// Meta error 131042: the WhatsApp Business account has an unpaid bill, so
// every send is refused until it is paid.
export const UNPAID_BILL_CODE = 131042;

/** Why an outbound message didn't reach the contact, in a few words; null when it did. */
export function failureReason(msg) {
  if (msg?.direction === 'inbound' || msg?.status !== 'failed') return null;
  if (Number(msg.error_code) === UNPAID_BILL_CODE) return 'Not delivered – WhatsApp bill unpaid';
  return 'Not delivered';
}

const PREVIEW_BY_TYPE = {
  audio: [Mic, 'Voice message'],
  image: [Camera, 'Photo'],
  sticker: [Camera, 'Sticker'],
  video: [Video, 'Video'],
  document: [FileText, 'Document'],
  location: [MapPin, 'Location'],
  contacts: [Contact, 'Contact'],
  template: [LayoutTemplate, 'Template'],
  call_event: [Phone, 'Voice call'],
  unsupported: [EyeOff, 'Message WhatsApp did not share'],
};

// Meta passes some messages to businesses as an empty "unsupported" stub; the
// backend stores "[unsupported_<kind>]" when it can tell which kind it was.
const UNSUPPORTED_KINDS = {
  view_once: 'View-once photo or video',
  poll: 'Poll',
  edit: 'Edited message',
  event: 'Event invite',
};

/** What an unsupported message was, and what to do about it. */
export function unsupportedInfo(msg) {
  const kind = /^\[unsupported_(\w+)\]$/.exec((msg?.body || '').trim())?.[1];
  const what = UNSUPPORTED_KINDS[kind];
  return {
    title: what ? `${what} — WhatsApp doesn't share these with business apps` : "WhatsApp didn't share this message",
    hint: what
      ? 'Ask the contact to send it again as a normal message.'
      : 'Usually a view-once photo, a poll or an edited message. Ask the contact to send it again as a normal message.',
  };
}

/** A one-line summary of a message, for quotes, the reply bar and pins. */
export function messagePreview(msg) {
  if (!msg) return { icon: null, text: 'Message not found' };
  const type = msg.message_type || 'text';
  const [icon, label] = PREVIEW_BY_TYPE[type] || [null, ''];
  let text = captionOf(msg);
  if (type === 'template') text = templateParts(msg.body).text || templateParts(msg.body).name || '';
  if (type === 'location') text = parseLocation(msg.body).lines[0] || '';
  if (type === 'call_event') text = '';
  if (type === 'voice_call') text = text.replace(/^\[Call Button\]\s*/, '');
  return { icon, text: text || label || 'Message' };
}

// Stage of a message sent through an auto-made template (closed 24-hour
// window): step 0 waiting for approval, 1 template approved, 2 delivered;
// -1 failed. null for an ordinary message.
export function templateStage(msg) {
  const state = msg?.template_state;
  if (!state || msg?.direction === 'inbound') return null;
  const status = msg.status;
  if (state === 'failed' || status === 'failed')
    return { step: -1, tone: 'error', label: msg.error_title || 'Not delivered' };
  if (state === 'rejected')
    return {
      step: 0,
      tone: 'warn',
      label: 'Template not approved — it will be sent as soon as they reply',
    };
  if (status === 'delivered' || status === 'read')
    return { step: 2, tone: 'ok', label: status === 'read' ? 'Delivered · Read' : 'Delivered' };
  if (state === 'text') return { step: 1, tone: 'ok', label: 'They replied — sent as a normal message' };
  if (state === 'approved') return { step: 1, tone: 'ok', label: 'Template approved' };
  return { step: 0, tone: 'wait', label: 'Waiting for approval' };
}
