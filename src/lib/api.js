import { ENV } from './env';
import toast from 'react-hot-toast';
import { supabase } from './supabase';
import { markMetaAuthError } from './metaAuthStatus';

/**
 * Authenticated fetch wrapper - attaches Supabase JWT + workspace context.
 */
// The profile arrives a moment after the first render, so a page that fires its
// query on mount used to send no X-Workspace-Id at all and the backend answered
// 400 — "Failed to load templates" with nothing to retry against, because the
// query key never changed once the profile did land. Fetch the profile once and
// let every caller wait on the same promise rather than stampeding.
let _profilePromise = null;

async function workspaceId() {
  const { useAuthStore } = await import('../store/authStore');
  const existing = useAuthStore.getState().profile?.workspace_id;
  if (existing) return existing;
  if (!_profilePromise) {
    _profilePromise = useAuthStore
      .getState()
      .fetchProfile()
      .finally(() => {
        _profilePromise = null;
      });
  }
  await _profilePromise;
  return useAuthStore.getState().profile?.workspace_id;
}

export async function authFetch(url, options = {}) {
  const { data } = await supabase.auth.getSession();
  const token = data?.session?.access_token;
  const headers = { ...options.headers };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (!headers['Content-Type'] && options.body) headers['Content-Type'] = 'application/json';
  try {
    // Only worth waiting on when we are actually signed in; a guest request has
    // no workspace to resolve and should not block on one.
    const wsId = token ? await workspaceId() : null;
    if (wsId) headers['X-Workspace-Id'] = wsId;
  } catch {
    /* ignore */
  }
  return fetch(url, { ...options, headers });
}

/**
 * Wrapper that performs an authFetch, parses JSON, and on failure logs the raw
 * response body to the console and throws an Error carrying the backend's
 * own error/message field (never the generic placeholder). This is the only
 * sanctioned way to talk to our API — never swallow with `.catch(() => ({}))`.
 */
async function apiJSON(method, path, init = {}) {
  return (await apiJSONWithHeaders(method, path, init)).body;
}

/** apiJSON that also returns the response headers (paging / sync cursors). */
async function apiJSONWithHeaders(method, path, init = {}) {
  const url = `${ENV.API_BASE_URL}${path}`;
  const response = await authFetch(url, { method, ...init });
  let body = null;
  const text = await response.text();
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text };
    }
  } else {
    body = {};
  }
  if (!response.ok) {
    console.error(`API ${method} ${path} → ${response.status}`, body);
    const msg =
      (body && (body.error || body.message || body.detail)) ||
      `${response.status} ${response.statusText || 'Request failed'}`;
    const error = new ApiError(msg, { status: response.status, body, method, path });
    // A live Graph call is the only thing that actually proves the token state,
    // so latch it here — /whatsapp/status reads cached rows and can't tell us.
    if (isMetaAuthError(error)) markMetaAuthError();
    throw error;
  }
  return { body, headers: response.headers };
}

/**
 * Error thrown by apiJSON. Carries the HTTP status and the parsed body so
 * callers can branch on *why* a call failed (e.g. an expired Meta token)
 * instead of only having a message string to pattern-match.
 */
export class ApiError extends Error {
  constructor(message, { status, body, method, path } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
    this.method = method;
    this.path = path;
  }
}

/**
 * True when a failure is Meta rejecting our stored WhatsApp/Facebook access
 * token (OAuthException code 190 — expired, revoked, or password changed).
 * Retrying can never fix this; the workspace has to reconnect Facebook.
 */
export function isMetaAuthError(error) {
  // Meta types nearly every Graph failure as an OAuthException, whatever it is
  // about: a malformed call parameter (131009) and "call already ongoing with
  // this receiver" (138003) both arrive wearing it. Matching on the type put
  // "Reconnect required" in the header over a call that simply failed, and the
  // latch is sticky, so the banner stayed until a reload.
  //
  // Code 190 is the one that genuinely means the token is dead. When the body
  // names a different code, it is not an auth problem, so the loose message
  // check below is skipped rather than given a second chance to guess.
  const meta = error?.body?.meta_error;
  if (meta && typeof meta.code !== 'undefined') return meta.code === 190;
  return /token has expired|session has been invalidated/i.test(error?.message ?? '');
}

// -- Unified Facebook OAuth (login + connect, all Meta scopes) ----------------

export const facebookIntegrationApi = {
  /** Public login/signup — no JWT. Backend requests all 18 Meta scopes. */
  async startLogin() {
    const returnOrigin = window.location.origin;
    const qs = `?mode=login&return_origin=${encodeURIComponent(returnOrigin)}`;
    const response = await fetch(`${ENV.API_BASE_URL}/oauth/facebook/authorize${qs}`);
    let body = {};
    const text = await response.text();
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = { raw: text };
      }
    }
    if (!response.ok) {
      const msg = body.error || body.message || `${response.status} Failed to start Facebook login`;
      throw new Error(msg);
    }
    if (!body.auth_url) throw new Error('Backend did not return an auth_url');
    return body.auth_url;
  },

  /** Dashboard reconnect — requires signed-in user + workspace. */
  async startConnect() {
    const returnOrigin = window.location.origin;
    const qs = `?mode=connect&return_origin=${encodeURIComponent(returnOrigin)}`;
    const data = await apiJSON('GET', `/oauth/facebook/authorize${qs}`);
    if (!data.auth_url) throw new Error('Backend did not return an auth_url');
    return data.auth_url;
  },

  disconnect: () => apiJSON('POST', '/oauth/facebook/disconnect'),
};

// -- WhatsApp Integration (workspace-scoped) ----------------------------------

export const whatsappIntegrationApi = {
  getStatus: () => apiJSON('GET', '/whatsapp/status'),

  async startAuthorize() {
    const returnOrigin = window.location.origin;
    const qs = `?return_origin=${encodeURIComponent(returnOrigin)}`;
    const data = await apiJSON('GET', `/oauth/whatsapp/authorize${qs}`);
    if (!data.auth_url) throw new Error('Backend did not return an auth_url');
    return data.auth_url;
  },

  disconnect: () => apiJSON('POST', '/oauth/whatsapp/disconnect'),

  registerNumber: (phoneNumberId) =>
    apiJSON('POST', '/whatsapp/register-number', {
      body: JSON.stringify({ phone_number_id: phoneNumberId }),
    }),
};

// -- WhatsApp API -------------------------------------------------------------

export const whatsappApi = {
  // replyTo is the wa_message_id being answered; WhatsApp shows it quoted.
  async sendMessage({ to, message, replyTo }) {
    try {
      return await apiJSON('POST', '/whatsapp/send', {
        body: JSON.stringify({ to, message, ...(replyTo ? { reply_to: replyTo } : {}) }),
      });
    } catch (error) {
      toast.error(error.message || 'Failed to send message');
      throw error;
    }
  },

  async sendCallButton({ to, message, displayText }) {
    try {
      const body = { to };
      if (message) body.message = message;
      if (displayText) body.display_text = displayText;
      return await apiJSON('POST', '/whatsapp/call-button', { body: JSON.stringify(body) });
    } catch (error) {
      toast.error(error.message || 'Failed to send call button');
      throw error;
    }
  },

  // waId narrows the list to one contact where the backend supports it; an
  // older backend ignores the param, so callers still filter client-side.
  async getCallHistory({ limit = 50, direction, waId } = {}) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (direction) params.set('direction', direction);
    if (waId) params.set('wa_id', waId);
    try {
      return await apiJSON('GET', `/whatsapp/calls?${params}`);
    } catch (error) {
      toast.error(error.message || 'Failed to fetch call history');
      throw error;
    }
  },

  // Pending calls endpoint requires X-Workspace-Id (backend @require_workspace).
  // authFetch already attaches the header, so callers don't need to thread it.
  getPendingCalls: () => apiJSON('GET', '/whatsapp/calls/pending'),

  // `from` lets the server tell the other staff phones to stop ringing.
  acceptCall: ({ call_id, sdp, sdp_type = 'answer', from = '' }) =>
    apiJSON('POST', '/whatsapp/call/accept', { body: JSON.stringify({ call_id, sdp, sdp_type, from }) }),

  rejectCall: (call_id, from = '') =>
    apiJSON('POST', '/whatsapp/call/reject', { body: JSON.stringify({ call_id, from }) }),

  hangupCall: (call_id) =>
    apiJSON('POST', '/whatsapp/call/hangup', { body: JSON.stringify({ call_id }) }),

  // -- Outbound calling ------------------------------------------------------
  // WhatsApp refuses a business-initiated call unless the contact has granted
  // permission, so check before dialling instead of surfacing Meta's refusal.
  // state is one of: never_asked | granted | granted_permanent | expired | declined
  getCallPermission: (waId) =>
    apiJSON('GET', `/whatsapp/call/permission-status?wa_id=${encodeURIComponent(waId)}`),

  async requestCallPermission({ to, text }) {
    try {
      const body = { to };
      if (text) body.text = text;
      return await apiJSON('POST', '/whatsapp/call/permission', { body: JSON.stringify(body) });
    } catch (error) {
      toast.error(error.message || 'Failed to request call permission');
      throw error;
    }
  },

  // Places the call. The response wraps Meta's, so the id lands at
  // result.calls[0].id — every later action on the call needs it.
  placeCall: ({ to, sdp, sdp_type = 'offer' }) =>
    apiJSON('POST', '/whatsapp/call/action', {
      body: JSON.stringify({ action: 'connect', to, sdp, sdp_type }),
    }),

  // The callee's SDP answer does NOT come back in the connect response. Meta
  // delivers it to the backend webhook, which parks it here for ~120 seconds.
  getAnsweredCalls: (callId) =>
    apiJSON('GET', `/whatsapp/calls/answered?call_id=${encodeURIComponent(callId)}`),

  // Whether the person has actually picked up. The peer connection reaches
  // "connected" while their phone is still ringing — Meta's ACCEPTED status is
  // the only thing that means answered.
  getOutboundCallStatus: (callId) =>
    apiJSON('GET', `/whatsapp/call/status?call_id=${encodeURIComponent(callId)}`),

  // The file behind an inbound voice note / image / video / document. Meta's own
  // links need our token, so the backend proxies it; an <audio src> can't send
  // auth headers, hence a Blob the caller turns into an object URL.
  getMessageMedia(waMessageId) {
    let pending = _mediaCache.get(waMessageId);
    if (!pending) {
      pending = _mediaSlot(() => fetchMessageMedia(waMessageId));
      _mediaCache.set(waMessageId, pending);
      if (_mediaCache.size > MEDIA_CACHE_MAX) _mediaCache.delete(_mediaCache.keys().next().value);
      // A failure isn't kept, so the next look tries again.
      pending.catch(() => _mediaCache.delete(waMessageId));
    }
    return pending;
  },

  async sendAudio({ to, audioBlob, replyTo }) {
    const ext = audioBlob.type.includes('ogg') ? 'ogg' : 'webm';
    try {
      return await postMedia('/whatsapp/send-audio', {
        to,
        field: 'audio',
        file: audioBlob,
        filename: `voice-${Date.now()}.${ext}`,
        replyTo,
      });
    } catch (error) {
      toast.error(error.message || 'Failed to send voice message');
      throw error;
    }
  },

  // Photo, video or document from the attach button. Errors are left to the
  // caller, which keeps the preview open so the user can retry.
  sendMedia: ({ to, file, caption, replyTo }) =>
    postMedia('/whatsapp/send-media', { to, field: 'file', file, filename: file.name, caption, replyTo }),

  // -- Message menu: react, forward, star, pin, delete for me ---------------
  // React and Forward reach the customer; star, pin and delete are only in
  // the inbox (the Cloud API can't pin or delete in the customer's chat).
  react: ({ to, messageId, emoji }) =>
    apiJSON('POST', '/whatsapp/react', { body: JSON.stringify({ to, message_id: messageId, emoji }) }),

  // messageId is the row id; to is a list of wa_ids. Resolves with
  // { results: [{ to, ok, error }] }, one per contact.
  forward: ({ messageId, to }) =>
    apiJSON('POST', '/whatsapp/forward', { body: JSON.stringify({ message_id: messageId, to }) }),

  // changes: any of { starred, pinned, deleted } (booleans).
  updateMessage: (id, changes) =>
    apiJSON('PATCH', `/whatsapp/messages/${encodeURIComponent(id)}`, { body: JSON.stringify(changes) }),

  sendLocation: ({ to, latitude, longitude, name, address }) =>
    apiJSON('POST', '/whatsapp/send-location', {
      body: JSON.stringify({ to, latitude, longitude, name, address }),
    }),

  sendContact: ({ to, name, phone, email, company }) =>
    apiJSON('POST', '/whatsapp/send-contact', { body: JSON.stringify({ to, name, phone, email, company }) }),
};

// Opening a chat with dozens of images used to fire every download at once. Each
// one waits seconds on Meta, and together they held up the backend so long that
// label changes failed and sign-in checks came back "invalid_token". So: at most
// a few at a time, and a file already fetched isn't fetched again.
const MEDIA_CONCURRENCY = 4;
const MEDIA_CACHE_MAX = 200;
const _mediaCache = new Map();
const _mediaQueue = [];
let _mediaActive = 0;

function _mediaSlot(task) {
  return new Promise((resolve, reject) => {
    _mediaQueue.push({ task, resolve, reject });
    _mediaNext();
  });
}

function _mediaNext() {
  while (_mediaActive < MEDIA_CONCURRENCY && _mediaQueue.length) {
    const { task, resolve, reject } = _mediaQueue.shift();
    _mediaActive += 1;
    task()
      .then(resolve, reject)
      .finally(() => {
        _mediaActive -= 1;
        _mediaNext();
      });
  }
}

async function fetchMessageMedia(waMessageId) {
  const res = await authFetch(`${ENV.API_BASE_URL}/whatsapp/media/${encodeURIComponent(waMessageId)}`);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(body.error || `${res.status} Failed to load media`, {
      status: res.status,
      body,
      method: 'GET',
      path: '/whatsapp/media',
    });
  }
  return res.blob();
}

async function postMedia(path,{ to, field, file, filename, caption, replyTo }) {
  const form = new FormData();
  form.append('to', to);
  if (caption) form.append('caption', caption);
  if (replyTo) form.append('reply_to', replyTo);
  form.append(field, file, filename);
  // authFetch would add a JSON Content-Type; FormData must set its own boundary.
  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData?.session?.access_token;
  const headers = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  // Without the wait a file sent straight after load goes out with no
  // workspace header and is rejected.
  let wsId;
  try {
    wsId = token ? await workspaceId() : null;
  } catch {
    /* ignore */
  }
  if (wsId) headers['X-Workspace-Id'] = wsId;

  const res = await fetch(`${ENV.API_BASE_URL}${path}`, { method: 'POST', headers, body: form });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(body.error || `Server error ${res.status}`, { status: res.status, body, method: 'POST', path });
  }
  return body;
}

// -- Conversations API --------------------------------------------------------

export const conversationsApi = {
  // Without a limit the backend returned only the 20 most recent chats, and
  // the inbox couldn't scroll past them.
  list: () => apiJSON('GET', '/whatsapp/conversations?limit=1000'),
  // One page of the chat list, newest first. Returns the rows plus the cursor
  // for the next page and syncAt (pass it to since() later). syncAt is null on
  // a backend without sync support; callers then fall back to list().
  async page({ limit = 25, before, beforeWaId, q, tag } = {}) {
    const qs = new URLSearchParams({ limit: String(limit), page: '1' });
    if (before) qs.set('before', before);
    if (beforeWaId) qs.set('before_wa_id', beforeWaId);
    if (q) qs.set('q', q);
    if (tag) qs.set('tag', tag);
    const { body, headers } = await apiJSONWithHeaders('GET', `/whatsapp/conversations?${qs}`);
    return {
      items: Array.isArray(body) ? body : [],
      hasMore: headers.get('X-Has-More') === 'true',
      nextBefore: headers.get('X-Next-Before') || null,
      nextBeforeWaId: headers.get('X-Next-Before-Wa-Id') || null,
      syncAt: headers.get('X-Sync-At') || null,
    };
  },
  // Only the chats that changed since a previous syncAt. full=true means too
  // much changed: reload the first page instead.
  async since(syncAt) {
    const qs = new URLSearchParams({ since: syncAt });
    const { body, headers } = await apiJSONWithHeaders('GET', `/whatsapp/conversations?${qs}`);
    return {
      items: Array.isArray(body) ? body : [],
      full: headers.get('X-Sync-Full') === 'true',
      syncAt: headers.get('X-Sync-At') || null,
    };
  },
  // {tag_id: number of chats with that label}, for the category chips.
  tagCounts: (ids) =>
    apiJSON('GET', `/whatsapp/tag-counts?tags=${encodeURIComponent((ids || []).join(','))}`),
  // Server-side read state, so unread badges agree across devices. Older
  // backends don't have the route; callers treat a failure as harmless.
  markRead: (waId, readAt) =>
    apiJSON('POST', `/whatsapp/conversations/${encodeURIComponent(waId)}/read`, {
      body: JSON.stringify(readAt ? { read_at: readAt } : {}),
    }),
};

// -- Automations API ----------------------------------------------------------

export const automationsApi = {
  list: () => apiJSON('GET', '/api/automations'),
  get: (id) => apiJSON('GET', `/api/automations/${id}`),
  create: (data) => apiJSON('POST', '/api/automations', { body: JSON.stringify(data) }),
  update: (id, data) => apiJSON('PUT', `/api/automations/${id}`, { body: JSON.stringify(data) }),
  delete: (id) => apiJSON('DELETE', `/api/automations/${id}`),
  getRuns: (id, limit = 50) => apiJSON('GET', `/api/automations/${id}/runs?limit=${limit}`),
  getLogs: (id, limit = 100) => apiJSON('GET', `/api/automations/${id}/logs?limit=${limit}`),
  trigger: (id, waId) =>
    apiJSON('POST', `/api/automations/${id}/trigger`, { body: JSON.stringify({ wa_id: waId }) }),
  stopRun: (runId) => apiJSON('POST', `/api/automations/runs/${runId}/stop`),
  duplicate: (id) => apiJSON('POST', `/api/automations/${id}/duplicate`),
  stats: (days = 30) => apiJSON('GET', `/api/automations/stats?days=${days}`),
};

// -- Integrations API ---------------------------------------------------------

export const integrationsApi = {
  list: () => apiJSON('GET', '/api/integrations'),
  update: (key, values) => apiJSON('PUT', `/api/integrations/${key}`, { body: JSON.stringify(values) }),
};

// -- Tutors API ----------------------------------------------------------------
// Tutor logins see only the WhatsApp inbox, Enrolled students only (backend
// tutor_access.py). Managed from Settings > Tutors.

export const tutorsApi = {
  list: () => apiJSON('GET', '/api/tutors'),
  create: ({ name, email, password, role = 'tutor' }) =>
    apiJSON('POST', '/api/tutors', { body: JSON.stringify({ name, email, password, role }) }),
  setPassword: (id, password) =>
    apiJSON('POST', `/api/tutors/${encodeURIComponent(id)}/password`, { body: JSON.stringify({ password }) }),
  remove: (id) => apiJSON('DELETE', `/api/tutors/${encodeURIComponent(id)}`),
};

// Team working hours (Melbourne time; day_of_week 0 = Sunday) and reply times.
export const teamApi = {
  hours: (id) => apiJSON('GET', `/api/team/${encodeURIComponent(id)}/hours`),
  setHours: (id, hours) =>
    apiJSON('PUT', `/api/team/${encodeURIComponent(id)}/hours`, { body: JSON.stringify({ hours }) }),
  replyTimes: (days = 7) => apiJSON('GET', `/api/team/reply-times?days=${encodeURIComponent(days)}`),
  overview: (days = 7) => apiJSON('GET', `/api/team/overview?days=${encodeURIComponent(days)}`),
  // "Yrull is open" ping for the team activity report.
  seen: () => apiJSON('POST', '/api/team/seen'),
};

// -- Workspace Members API ----------------------------------------------------

export const workspaceMembersApi = {
  list: () => apiJSON('GET', '/api/workspace/members'),
  invite: ({ email, role }) =>
    apiJSON('POST', '/api/workspace/invites', { body: JSON.stringify({ email, role }) }),
  revokeInvite: (inviteId) => apiJSON('DELETE', `/api/workspace/invites/${inviteId}`),
  resendInvite: (inviteId) => apiJSON('POST', `/api/workspace/invites/${inviteId}/resend`),
  changeRole: (memberId, role) =>
    apiJSON('PATCH', `/api/workspace/members/${memberId}/role`, { body: JSON.stringify({ role }) }),
  removeMember: (memberId) => apiJSON('DELETE', `/api/workspace/members/${memberId}`),
};

// -- Notification Preferences API ---------------------------------------------

export const notificationPrefsApi = {
  get: () => apiJSON('GET', '/api/notification-preferences'),
  update: (key, enabled) =>
    apiJSON('PUT', '/api/notification-preferences', { body: JSON.stringify({ key, enabled }) }),
};

// -- Analytics API ------------------------------------------------------------

export const analyticsApi = {
  // tz: "today" on the dashboard is the viewer's local day.
  getDashboard: () => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    return apiJSON('GET', `/api/analytics/dashboard?tz=${encodeURIComponent(tz)}`);
  },
};

// -- Human handoff API --------------------------------------------------------

// Who answers a WhatsApp chat: the AI agent or a person (support rules R26–R30).
export const handoffApi = {
  get: (waId) => apiJSON('GET', `/api/whatsapp/handoff/${encodeURIComponent(waId)}`),
  set: (waId, action) =>
    apiJSON('POST', `/api/whatsapp/handoff/${encodeURIComponent(waId)}`, { body: JSON.stringify({ action }) }),
};

// -- Ads dashboard API --------------------------------------------------------

// Score Smart's own ads dashboard: spend from Meta and TikTok, leads and revenue
// from the CRM. The backend only answers for the workspaces it is enabled for.
export const adsApi = {
  access: () => apiJSON('GET', '/api/ads/access'),
  overview: ({ since, until, refresh = false }) =>
    apiJSON('GET', `/api/ads/overview?since=${since}&until=${until}${refresh ? '&refresh=1' : ''}`),
};

// -- Broadcasts API -----------------------------------------------------------

export const broadcastsApi = {
  list: ({ status } = {}) => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    return apiJSON('GET', `/api/broadcasts?${params}`);
  },
  get: (id) => apiJSON('GET', `/api/broadcasts/${id}`),
  create: (data) => apiJSON('POST', '/api/broadcasts', { body: JSON.stringify(data) }),
  update: (id, data) => apiJSON('PATCH', `/api/broadcasts/${id}`, { body: JSON.stringify(data) }),
  delete: (id) => apiJSON('DELETE', `/api/broadcasts/${id}`),
  send: (id) => apiJSON('POST', `/api/broadcasts/${id}/send`),
  cancel: (id) => apiJSON('POST', `/api/broadcasts/${id}/cancel`),
  estimateAudience: (filter) =>
    apiJSON('POST', '/api/broadcasts/estimate', { body: JSON.stringify(filter) }),
};

// -- WhatsApp Templates API ---------------------------------------------------

export const templatesApi = {
  list: () => apiJSON('GET', '/api/whatsapp/templates'),
  get: (id) => apiJSON('GET', `/api/whatsapp/templates/${id}`),
  create: (data) => apiJSON('POST', '/api/whatsapp/templates', { body: JSON.stringify(data) }),
  delete: (id) => apiJSON('DELETE', `/api/whatsapp/templates/${id}`),
  // language is required — backend may try alternates but the frontend should
  // always send the actual template language, never a guessed default.
  sendTest: ({ to, template_name, language, components = [] }) => {
    if (!language) throw new Error('templatesApi.sendTest: language is required');
    return apiJSON('POST', '/api/whatsapp/send-template', {
      body: JSON.stringify({ to, template_name, language, components }),
    });
  },
};

// -- Account API --------------------------------------------------------------

export const accountApi = {
  deleteAccount: () => apiJSON('DELETE', '/auth/account'),
};

// -- Workspace Integrations API (multi-tenant) --------------------------------

export const workspaceIntegrationsApi = {
  list: () => apiJSON('GET', '/api/workspace/integrations'),
  update: (key, config) =>
    apiJSON('PUT', `/api/workspace/integrations/${key}`, { body: JSON.stringify(config) }),
  listChannels: () => apiJSON('GET', '/api/workspace/channels'),
};

// -- Claude Prompt API --------------------------------------------------------

export const claudePromptApi = {
  get: () => apiJSON('GET', '/api/claude-prompt'),
  update: (prompt) => apiJSON('PUT', '/api/claude-prompt', { body: JSON.stringify({ prompt }) }),
};

// -- Tags API -----------------------------------------------------------------

export const tagsApi = {
  list: () => apiJSON('GET', '/api/tags'),
  create: ({ name, color, description }) =>
    apiJSON('POST', '/api/tags', { body: JSON.stringify({ name, color, description }) }),
  update: (id, { name, color, description }) =>
    apiJSON('PUT', `/api/tags/${id}`, { body: JSON.stringify({ name, color, description }) }),
  delete: (id) => apiJSON('DELETE', `/api/tags/${id}`),
  applyToContact: (waId, tagId) =>
    apiJSON('POST', `/api/tags/${tagId}/apply`, { body: JSON.stringify({ wa_id: waId }) }),
  removeFromContact: (waId, tagId) =>
    apiJSON('POST', `/api/tags/${tagId}/remove`, { body: JSON.stringify({ wa_id: waId }) }),
  listContactTags: () => apiJSON('GET', '/api/contact-tags'),
};

// -- Notes API ----------------------------------------------------------------

export const notesApi = {
  list: (waId) => apiJSON('GET', `/api/notes/${waId}`),
  create: (waId, note) =>
    apiJSON('POST', `/api/notes/${waId}`, { body: JSON.stringify({ note }) }),
  delete: (waId, noteId) => apiJSON('DELETE', `/api/notes/${waId}/${noteId}`),
};

// -- Student (LMS) API --------------------------------------------------------

export const studentApi = {
  // Enrolment, course, 1:1 sessions, notes and recordings for a contact,
  // matched to the LMS by phone. {configured:false} until the LMS key is set.
  get: (waId) => apiJSON('GET', `/api/students/${encodeURIComponent(waId)}`),
};

// Web Push (PWA notifications). vapidKey is public; subscribe/unsubscribe are
// workspace-scoped (require sign-in).
export const pushApi = {
  vapidKey: () => apiJSON('GET', '/api/push/vapid-key'),
  subscribe: (subscription) => apiJSON('POST', '/api/push/subscribe', { body: JSON.stringify(subscription) }),
  unsubscribe: (endpoint) => apiJSON('POST', '/api/push/unsubscribe', { body: JSON.stringify({ endpoint }) }),
  // This phone has Yrull on screen (inbox page or not), so the server skips it.
  presence: ({ endpoint, on_screen, inbox }) =>
    apiJSON('POST', '/api/push/presence', { body: JSON.stringify({ endpoint, on_screen, inbox }) }),
};

// -- Instagram API ------------------------------------------------------------

export const instagramApi = {
  getStatus: () => apiJSON('GET', '/instagram/status'),
  sendMessage: ({ to, message }) =>
    apiJSON('POST', '/instagram/send', { body: JSON.stringify({ to, message }) }),
  getConversations: (limit = 20) => apiJSON('GET', `/instagram/conversations?limit=${limit}`),
  getMessages: (igUserId, limit = 50) =>
    apiJSON('GET', `/instagram/messages/${igUserId}?limit=${limit}`),
  disconnect: () => apiJSON('POST', '/oauth/instagram/disconnect'),
  replyToComment: ({ commentId, message }) =>
    apiJSON('POST', '/instagram/comment/reply', {
      body: JSON.stringify({ comment_id: commentId, message }),
    }),
  listComments: ({ post_id, status, cursor } = {}) => {
    const params = new URLSearchParams();
    if (post_id) params.set('post_id', post_id);
    if (status) params.set('status', status);
    if (cursor) params.set('cursor', cursor);
    return apiJSON('GET', `/instagram/comments?${params}`);
  },
  getComment: (commentId) => apiJSON('GET', `/instagram/comments/${commentId}`),
  hideComment: (commentId) => apiJSON('POST', `/instagram/comments/${commentId}/hide`),
  unhideComment: (commentId) => apiJSON('POST', `/instagram/comments/${commentId}/unhide`),
  deleteComment: (commentId) => apiJSON('DELETE', `/instagram/comments/${commentId}`),
  listMentions: ({ cursor } = {}) => {
    const params = new URLSearchParams();
    if (cursor) params.set('cursor', cursor);
    return apiJSON('GET', `/instagram/mentions?${params}`);
  },
  listPosts: ({ cursor } = {}) => {
    const params = new URLSearchParams();
    if (cursor) params.set('cursor', cursor);
    return apiJSON('GET', `/instagram/media?${params}`);
  },
};

export const socialApi = {
  getIdeas: ({ platform, status } = {}) => {
    const params = new URLSearchParams();
    if (platform && platform !== 'all') params.set('platform', platform);
    if (status && status !== 'all') params.set('status', status);
    return apiJSON('GET', `/social/ideas?${params}`);
  },
  generateIdeas: () => apiJSON('POST', '/social/ideas/generate'),
  approveIdea: (id) => apiJSON('POST', `/social/ideas/${id}/approve`),
  declineIdea: (id) => apiJSON('POST', `/social/ideas/${id}/decline`),
  regenerateIdea: (id, note) =>
    apiJSON('POST', `/social/ideas/${id}/regenerate`, {
      body: JSON.stringify({ note }),
    }),
  chat: (message, history) =>
    apiJSON('POST', '/social/chat', {
      body: JSON.stringify({ message, history: history.slice(-10) }),
    }),
};
