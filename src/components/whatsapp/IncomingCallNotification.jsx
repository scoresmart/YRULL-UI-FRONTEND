import { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { whatsappApi } from '../../lib/api';
import { useContacts } from '../../lib/dataHooks';
import { formatPhone } from '../../lib/utils';
import { Button } from '../ui/button';
import { subscribeToTableMulti } from '../../lib/realtime';
import { useAuthStore } from '../../store/authStore';
import { useCallStore } from '../../store/callStore';
import { useChatStore } from '../../store/chatStore';
import { startLoop, playEndTone, wireAudioUnlock } from '../../lib/callSound';
import { CallScreen, MinimizedCallBar, CallWaitingBanner } from './call/CallScreen';
import { callStatusLabel, isCallOverEvent, RECONNECT_GRACE_MS, readCallLink } from './call/callState';

const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];

/** Wait for ICE gathering: WhatsApp wants the whole session description. */
function gatherIce(pc) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') {
      resolve();
      return;
    }
    const timeout = setTimeout(resolve, 3000);
    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(timeout);
        resolve();
      }
    };
  });
}

/**
 * Every WhatsApp call in the inbox, in and out, with a WhatsApp-style screen.
 * Mounted once in the app layout, so a call rings on every page and survives
 * moving between pages (minimise it to the green bar and keep working).
 *
 *  Incoming: realtime/poll finds the ringing call → full-screen ring with
 *  Accept / Decline → WebRTC answer sent to Meta → in call.
 *  Outgoing: Calling… (their phone has not got it yet) → Ringing… (Meta says
 *  their phone is ringing) → connected when they pick up.
 *  In call: mute, speaker (where the browser can pick an output), chat,
 *  minimise, end; "Reconnecting…" while the network drops.
 */
export function IncomingCallNotification() {
  const [dismissedCallIds, setDismissedCallIds] = useState(new Set());
  // idle | ringing | connecting | active | dialling | needs_permission | ended
  const [callState, setCallState] = useState('idle');
  const [outboundPhase, setOutboundPhase] = useState('calling'); // calling | ringing
  const [activeCallId, setActiveCallId] = useState(null); // the contact's number
  const [isMuted, setIsMuted] = useState(false);
  const [callDuration, setCallDuration] = useState(0);
  const [reconnecting, setReconnecting] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [endedLabel, setEndedLabel] = useState('');
  const [outgoing, setOutgoing] = useState(null); // { waId, name, windowOpen } | null
  const [permissionState, setPermissionState] = useState(null);
  const [canRequestPermission, setCanRequestPermission] = useState(true);
  const [requestingPermission, setRequestingPermission] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outputs, setOutputs] = useState([]);
  const [currentOutput, setCurrentOutput] = useState('default');

  const peerConnectionRef = useRef(null);
  const localStreamRef = useRef(null);
  const remoteAudioRef = useRef(null);
  const callTimerRef = useRef(null);
  const waCallIdRef = useRef(null); // the WhatsApp call_id
  const answerPollRef = useRef(null);
  const reconnectTimerRef = useRef(null);
  const endTimerRef = useRef(null);
  const connectedAnnouncedRef = useRef(false);
  const callStateRef = useRef('idle');
  const autoAnswerRef = useRef(null);
  callStateRef.current = callState;

  const navigate = useNavigate();
  const contactsQ = useContacts();
  const queryClient = useQueryClient();
  const workspaceId = useAuthStore((s) => s.profile?.workspace_id);

  useEffect(() => {
    wireAudioUnlock();
  }, []);

  // A notification tap opens /whatsapp?chat=…&call=…(&answer=1).
  useEffect(() => {
    const link = readCallLink(window.location.search);
    if (!link) return;
    if (link.answer) autoAnswerRef.current = link.callId;
    const params = new URLSearchParams(window.location.search);
    params.delete('call');
    params.delete('answer');
    const qs = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
  }, []);

  // -- tidy up -----------------------------------------------------------------

  const cleanupCall = useCallback(() => {
    if (peerConnectionRef.current) {
      try {
        peerConnectionRef.current.close();
      } catch {
        /* already closed */
      }
      peerConnectionRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    [callTimerRef, answerPollRef].forEach((r) => {
      if (r.current) clearInterval(r.current);
      r.current = null;
    });
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    reconnectTimerRef.current = null;
    setReconnecting(false);
    setIsMuted(false);
    setOutputs([]);
    setCurrentOutput('default');
    if (remoteAudioRef.current) {
      try {
        remoteAudioRef.current.srcObject = null;
        remoteAudioRef.current.pause();
      } catch {
        /* ignore */
      }
    }
  }, []);

  const dismiss = useCallback((callId) => {
    if (callId) setDismissedCallIds((prev) => new Set([...prev, callId]));
  }, []);

  /** Finish the call on screen: show why for two seconds, then close. */
  const endCall = useCallback(
    (label = 'Call ended') => {
      const callId = waCallIdRef.current;
      cleanupCall();
      dismiss(callId);
      setEndedLabel(label);
      setCallState('ended');
      setMinimized(false);
      playEndTone();
      if (endTimerRef.current) clearTimeout(endTimerRef.current);
      endTimerRef.current = setTimeout(() => {
        setCallState('idle');
        setOutgoing(null);
        setActiveCallId(null);
        setOutboundPhase('calling');
        waCallIdRef.current = null;
      }, 2000);
    },
    [cleanupCall, dismiss],
  );

  useEffect(
    () => () => {
      cleanupCall();
      if (endTimerRef.current) clearTimeout(endTimerRef.current);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // -- finding calls -----------------------------------------------------------

  const pendingCallsQ = useQuery({
    queryKey: ['whatsapp_pending_calls'],
    queryFn: () => whatsappApi.getPendingCalls(),
    // Realtime does the work; this is the safety net.
    refetchInterval: () => (typeof document !== 'undefined' && document.hidden ? 30000 : 10000),
    refetchIntervalInBackground: true,
    enabled: Boolean(workspaceId),
  });

  // Ends a call the other side hung up, polled while on a call.
  const callHistoryQ = useQuery({
    queryKey: ['whatsapp_active_calls'],
    queryFn: () => whatsappApi.getCallHistory({ limit: 20 }),
    select: (data) => (Array.isArray(data) ? data : (data?.calls ?? data?.data ?? [])),
    refetchInterval: ['active', 'connecting', 'ringing'].includes(callState) ? 3000 : false,
    refetchIntervalInBackground: true,
    enabled: ['active', 'connecting', 'ringing'].includes(callState),
  });

  useEffect(() => {
    if (!workspaceId) return undefined;
    return subscribeToTableMulti({
      table: 'whatsapp_calls',
      workspaceId,
      listeners: [
        {
          event: 'INSERT',
          callback: (payload) => {
            const row = payload?.new || {};
            const event = String(row.event || '').toLowerCase();
            if (event === 'connect' && row.direction === 'USER_INITIATED') {
              queryClient.invalidateQueries({ queryKey: ['whatsapp_pending_calls'] });
              return;
            }
            if (!isCallOverEvent(event) || !row.call_id) return;
            dismiss(row.call_id);
            queryClient.invalidateQueries({ queryKey: ['whatsapp_pending_calls'] });
            if (row.call_id !== waCallIdRef.current) return;
            const state = callStateRef.current;
            if (state === 'ringing') {
              // Hung up, or a colleague took or turned it down.
              endCall(
                event === 'staff_accept'
                  ? 'Answered on another device'
                  : event === 'staff_reject'
                    ? 'Declined'
                    : 'Missed call',
              );
            } else if (event === 'terminate' && ['active', 'connecting', 'dialling'].includes(state)) {
              endCall('Call ended');
            }
          },
        },
      ],
    });
  }, [workspaceId, queryClient, dismiss, endCall]);

  // The service worker passes on pushes that arrive while the app is open.
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.serviceWorker) return undefined;
    const onMsg = (event) => {
      const d = event.data || {};
      if (d.type === 'yrull-call' || d.type === 'yrull-answer-call') {
        if (d.type === 'yrull-answer-call' && d.call_id) autoAnswerRef.current = d.call_id;
        queryClient.invalidateQueries({ queryKey: ['whatsapp_pending_calls'] });
      }
    };
    navigator.serviceWorker.addEventListener('message', onMsg);
    return () => navigator.serviceWorker.removeEventListener('message', onMsg);
  }, [queryClient]);

  const pending = useMemo(
    () =>
      (pendingCallsQ.data?.pending || []).filter(
        (c) => !dismissedCallIds.has(c.call_id) && (c.direction === 'USER_INITIATED' || c.direction === 'inbound'),
      ),
    [pendingCallsQ.data, dismissedCallIds],
  );

  // A new ringing call, when we are free to take it.
  const incomingCall = useMemo(() => {
    if (callState !== 'idle' && callState !== 'ringing') return null;
    const c = pending[0];
    if (!c) return null;
    return { call_id: c.call_id, from_number: c.from, sdp: c.sdp, sdp_type: c.sdp_type };
  }, [pending, callState]);

  // A second caller while we are busy: shown as a banner, never hijacks the call.
  const waitingCall = useMemo(() => {
    if (!['active', 'connecting', 'dialling'].includes(callState)) return null;
    return pending.find((c) => c.call_id !== waCallIdRef.current) || null;
  }, [pending, callState]);

  useEffect(() => {
    if (incomingCall && callState === 'idle') {
      if (endTimerRef.current) clearTimeout(endTimerRef.current);
      waCallIdRef.current = incomingCall.call_id;
      setActiveCallId(incomingCall.from_number);
      setMinimized(false);
      setCallState('ringing');
    } else if (!incomingCall && callState === 'ringing' && pendingCallsQ.isSuccess) {
      // Gone from the pending list: ended or taken elsewhere.
      const t = setTimeout(() => {
        if (callStateRef.current === 'ringing') endCall('Missed call');
      }, 1500);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [incomingCall, callState, pendingCallsQ.isSuccess, endCall]);

  // Ended according to the call log (the poll behind realtime).
  useEffect(() => {
    const id = waCallIdRef.current;
    if (!id || !callHistoryQ.data || !['active', 'connecting', 'ringing'].includes(callState)) return;
    const rows = callHistoryQ.data.filter((c) => (c.call_id || c.id) === id);
    const over = rows.find((r) => isCallOverEvent(String(r.event || '').toLowerCase()));
    if (!over) return;
    const ev = String(over.event).toLowerCase();
    if (callState === 'ringing') {
      endCall(
        ev === 'staff_accept' ? 'Answered on another device' : ev === 'staff_reject' ? 'Declined' : 'Missed call',
      );
    } else if (ev === 'terminate') {
      endCall('Call ended');
    }
  }, [callHistoryQ.data, callState, endCall]);

  // -- caller ------------------------------------------------------------------

  const displayPhone = incomingCall?.from_number || outgoing?.waId || activeCallId || '';
  const callerContact = useMemo(
    () => (displayPhone ? ((contactsQ.data ?? []).find((c) => c.wa_id === displayPhone) ?? null) : null),
    [displayPhone, contactsQ.data],
  );
  const callerName = outgoing?.name || callerContact?.name || formatPhone(displayPhone) || 'Unknown';
  const callerPhone = formatPhone(displayPhone);

  // -- sounds, timer, browser notification --------------------------------------

  useEffect(() => {
    if (callState === 'ringing') return startLoop('ringtone');
    if (callState === 'dialling' && outboundPhase === 'ringing') return startLoop('ringback');
    return undefined;
  }, [callState, outboundPhase]);

  // App open in a background tab (a computer): the OS notification is what
  // gets noticed. The phone push uses the same tag, so the two never stack.
  useEffect(() => {
    if (callState !== 'ringing' || typeof document === 'undefined' || !document.hidden) return;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const id = waCallIdRef.current;
    navigator.serviceWorker?.getRegistration?.().then((reg) =>
      reg?.showNotification(callerName, {
        body: 'Incoming WhatsApp voice call',
        tag: `call-${id}`,
        renotify: true,
        requireInteraction: true,
        icon: '/favicon.svg',
        data: { url: `/whatsapp?chat=${activeCallId}&call=${id}`, wa_id: activeCallId, call_id: id, type: 'call' },
      }),
    );
  }, [callState, callerName, activeCallId]);

  useEffect(() => {
    if (callState !== 'active') return undefined;
    setCallDuration(0);
    callTimerRef.current = setInterval(() => setCallDuration((s) => s + 1), 1000);
    return () => {
      if (callTimerRef.current) clearInterval(callTimerRef.current);
      callTimerRef.current = null;
    };
  }, [callState]);

  // Ringing stops by itself after a minute (Meta gives up at about 45s).
  useEffect(() => {
    if (callState !== 'ringing') return undefined;
    const t = setTimeout(() => endCall('Missed call'), 60000);
    return () => clearTimeout(t);
  }, [callState, endCall]);

  // -- connection health ---------------------------------------------------------

  const markReconnecting = useCallback(() => {
    setReconnecting(true);
    if (reconnectTimerRef.current) return;
    reconnectTimerRef.current = setTimeout(() => {
      reconnectTimerRef.current = null;
      const id = waCallIdRef.current;
      if (id) whatsappApi.hangupCall(id).catch(() => {});
      endCall('Call ended — connection lost');
    }, RECONNECT_GRACE_MS);
  }, [endCall]);

  const markConnected = useCallback(() => {
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    reconnectTimerRef.current = null;
    setReconnecting(false);
  }, []);

  /** ICE "disconnected" is a dropped network that usually comes back:
   *  Reconnecting…, not the end. Only "failed" or a long drop ends it. */
  const watchPeer = useCallback(
    (pc, { inbound }) => {
      const onState = () => {
        const ice = pc.iceConnectionState;
        if (ice === 'connected' || ice === 'completed') {
          markConnected();
          if (inbound && callStateRef.current === 'connecting') setCallState('active');
        } else if (ice === 'disconnected') {
          if (['active', 'connecting', 'dialling'].includes(callStateRef.current)) markReconnecting();
        } else if (ice === 'failed') {
          endCall('Call ended — connection lost');
        }
      };
      pc.oniceconnectionstatechange = onState;
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed') endCall('Call ended — connection lost');
      };
      pc.ontrack = (event) => {
        if (remoteAudioRef.current && event.streams[0]) {
          remoteAudioRef.current.srcObject = event.streams[0];
          remoteAudioRef.current.play().catch(() => {
            toast('Tap anywhere to hear the call', { icon: '🔈' });
          });
        }
      };
    },
    [markConnected, markReconnecting, endCall],
  );

  // Our own internet dropping shows the same way.
  useEffect(() => {
    const off = () => {
      if (['active', 'connecting', 'dialling'].includes(callStateRef.current)) markReconnecting();
    };
    const on = () => {
      const ice = peerConnectionRef.current?.iceConnectionState;
      if (ice === 'connected' || ice === 'completed') markConnected();
    };
    window.addEventListener('offline', off);
    window.addEventListener('online', on);
    return () => {
      window.removeEventListener('offline', off);
      window.removeEventListener('online', on);
    };
  }, [markReconnecting, markConnected]);

  // -- speaker -------------------------------------------------------------------

  const refreshOutputs = useCallback(async () => {
    const el = remoteAudioRef.current;
    if (!el || typeof el.setSinkId !== 'function' || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
      setOutputs(devices.map((d) => ({ deviceId: d.deviceId, label: d.label })));
    } catch {
      setOutputs([]);
    }
  }, []);

  const selectOutput = useCallback(async (deviceId) => {
    try {
      await remoteAudioRef.current?.setSinkId(deviceId);
      setCurrentOutput(deviceId);
    } catch (e) {
      toast.error(`Couldn't switch speaker: ${e.message}`);
    }
  }, []);

  // -- actions -------------------------------------------------------------------

  const handleAccept = useCallback(async () => {
    if (!incomingCall) return;
    const callId = incomingCall.call_id;
    waCallIdRef.current = callId;
    if (!incomingCall.sdp) {
      toast('No audio for this call — answer it in the WhatsApp app', { icon: '📱', duration: 5000 });
      endCall('Missed call');
      return;
    }
    setBusy(true);
    setCallState('connecting');
    try {
      const localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      localStreamRef.current = localStream;
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      peerConnectionRef.current = pc;
      localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));
      watchPeer(pc, { inbound: true });

      await pc.setRemoteDescription(
        new RTCSessionDescription({ type: incomingCall.sdp_type || 'offer', sdp: incomingCall.sdp }),
      );
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await gatherIce(pc);

      await whatsappApi.acceptCall({
        call_id: callId,
        sdp: pc.localDescription.sdp,
        sdp_type: 'answer',
        from: incomingCall.from_number,
      });
      dismiss(callId);
      setCallState('active');
      refreshOutputs();
    } catch (error) {
      console.error('Failed to accept call:', error);
      toast.error(`Couldn't answer: ${error.message}`);
      endCall('Call ended');
    } finally {
      setBusy(false);
    }
  }, [incomingCall, watchPeer, dismiss, refreshOutputs, endCall]);

  // Accept tapped on the phone notification.
  useEffect(() => {
    if (callState === 'ringing' && incomingCall && autoAnswerRef.current === incomingCall.call_id) {
      autoAnswerRef.current = null;
      handleAccept();
    }
  }, [callState, incomingCall, handleAccept]);

  const handleDecline = useCallback(async () => {
    const callId = waCallIdRef.current || incomingCall?.call_id;
    setBusy(true);
    try {
      if (callId) await whatsappApi.rejectCall(callId, incomingCall?.from_number);
    } catch (e) {
      console.error('Reject failed:', e);
    } finally {
      setBusy(false);
    }
    endCall('Declined');
  }, [incomingCall, endCall]);

  const handleHangup = useCallback(async () => {
    const callId = waCallIdRef.current;
    endCall('Call ended');
    if (callId) {
      try {
        await whatsappApi.hangupCall(callId);
      } catch (e) {
        console.error('[Call] Hangup failed:', e);
      }
    }
  }, [endCall]);

  const toggleMute = useCallback(() => {
    const next = !isMuted;
    localStreamRef.current?.getAudioTracks().forEach((t) => {
      t.enabled = !next;
    });
    setIsMuted(next);
  }, [isMuted]);

  const openChat = useCallback(() => {
    const waId = activeCallId || outgoing?.waId;
    if (!waId) return;
    setMinimized(true);
    try {
      useChatStore.getState().setSelectedWaId(waId);
    } catch {
      /* store unavailable */
    }
    navigate(`/whatsapp?chat=${waId}`);
  }, [activeCallId, outgoing, navigate]);

  const declineWaiting = useCallback(async () => {
    if (!waitingCall) return;
    dismiss(waitingCall.call_id);
    try {
      await whatsappApi.rejectCall(waitingCall.call_id, waitingCall.from);
    } catch (e) {
      console.error('Reject failed:', e);
    }
  }, [waitingCall, dismiss]);

  // -- outbound ------------------------------------------------------------------

  const dialOut = useCallback(
    async (waId, name, windowOpen = null) => {
      if (!waId) return;
      if (endTimerRef.current) clearTimeout(endTimerRef.current);
      setOutgoing({ waId, name: name || '', windowOpen });
      setPermissionState(null);
      setCanRequestPermission(true);
      setMinimized(false);

      // WhatsApp refuses a call to anyone who hasn't agreed to be called.
      try {
        const perm = await whatsappApi.getCallPermission(waId);
        if (!perm?.can_call) {
          setPermissionState(perm?.state || 'never_asked');
          setCanRequestPermission(perm?.can_request !== false);
          setCallState('needs_permission');
          return;
        }
      } catch (e) {
        toast.error(`Couldn't check call permission: ${e.message}`);
        setOutgoing(null);
        setCallState('idle');
        return;
      }

      setOutboundPhase('calling');
      setCallState('dialling');
      connectedAnnouncedRef.current = false;
      try {
        const localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        localStreamRef.current = localStream;
        const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
        peerConnectionRef.current = pc;
        localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));
        watchPeer(pc, { inbound: false });

        const offer = await pc.createOffer({ offerToReceiveAudio: true });
        await pc.setLocalDescription(offer);
        await gatherIce(pc);

        const res = await whatsappApi.placeCall({ to: waId, sdp: pc.localDescription.sdp, sdp_type: 'offer' });
        const callId = res?.result?.calls?.[0]?.id;
        if (!callId) throw new Error('WhatsApp did not return a call id');
        waCallIdRef.current = callId;
        setActiveCallId(waId);
        refreshOutputs();

        // Calling… until Meta says their phone rings (RINGING), then Ringing…
        // until they pick up (ACCEPTED). The media path is ready before either.
        let waited = 0;
        let sdpApplied = false;
        answerPollRef.current = setInterval(async () => {
          waited += 1;
          if (waited > 75) {
            whatsappApi.hangupCall(callId).catch(() => {});
            endCall('No answer');
            return;
          }
          try {
            if (!sdpApplied) {
              const d = await whatsappApi.getAnsweredCalls(callId);
              const answer = d?.answered?.[0];
              if (answer?.sdp) {
                await pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: answer.sdp }));
                sdpApplied = true;
              }
            }
            const s = await whatsappApi.getOutboundCallStatus(callId);
            if (s?.answered) {
              clearInterval(answerPollRef.current);
              answerPollRef.current = null;
              setCallState('active');
              if (!connectedAnnouncedRef.current) connectedAnnouncedRef.current = true;
            } else if (s?.rejected || s?.ended) {
              endCall(s?.rejected ? 'They declined the call' : s?.ringing ? 'No answer' : 'Unavailable');
            } else if (s?.ringing) {
              setOutboundPhase('ringing');
            }
          } catch (e) {
            console.error('[Call] Status poll failed:', e);
          }
        }, 1000);
      } catch (error) {
        console.error('Failed to place call:', error);
        toast.error(`Call failed: ${error.message}`);
        cleanupCall();
        setCallState('idle');
        setOutgoing(null);
      }
    },
    [cleanupCall, watchPeer, refreshOutputs, endCall],
  );

  const handleRequestPermission = useCallback(async () => {
    if (!outgoing?.waId || requestingPermission) return;
    setRequestingPermission(true);
    try {
      await whatsappApi.requestCallPermission({
        to: outgoing.waId,
        text: `Hi ${outgoing.name || ''}! May we call you on WhatsApp about your enquiry?`.replace('  ', ' ').trim(),
      });
      toast.success('Permission requested — they need to tap Allow in WhatsApp');
      setCallState('idle');
      setOutgoing(null);
    } catch {
      // toast already raised by the API helper
    } finally {
      setRequestingPermission(false);
    }
  }, [outgoing, requestingPermission]);

  // The chat header's call button hands the request over through the store.
  const callRequest = useCallStore((s) => s.request);
  const clearCallRequest = useCallStore((s) => s.clearRequest);
  const handledRequestRef = useRef(null);
  useEffect(() => {
    if (!callRequest || handledRequestRef.current === callRequest) return;
    handledRequestRef.current = callRequest;
    clearCallRequest();
    if (callState !== 'idle' && callState !== 'ended') {
      toast.error('Already on a call');
      return;
    }
    dialOut(callRequest.waId, callRequest.name, callRequest.windowOpen);
  }, [callRequest, clearCallRequest, callState, dialOut]);

  // -- render --------------------------------------------------------------------

  const windowClosed = outgoing?.windowOpen === false;
  const canAskPermission = permissionState !== 'declined' && !windowClosed && canRequestPermission;
  const status = callStatusLabel({ callState, outboundPhase, duration: callDuration, endedLabel });
  const speaker = outputs.length > 1 ? { devices: outputs, current: currentOutput, onSelect: selectOutput } : null;

  const mode =
    callState === 'ringing'
      ? 'incoming'
      : callState === 'dialling'
        ? 'outgoing'
        : callState === 'needs_permission'
          ? 'permission'
          : callState === 'ended'
            ? 'ended'
            : 'call';

  return (
    <>
      <audio ref={remoteAudioRef} autoPlay playsInline />
      {waitingCall && (
        <CallWaitingBanner
          name={(contactsQ.data ?? []).find((c) => c.wa_id === waitingCall.from)?.name || formatPhone(waitingCall.from)}
          onDecline={declineWaiting}
        />
      )}
      {callState !== 'idle' &&
        (minimized && ['active', 'connecting', 'dialling'].includes(callState) ? (
          <MinimizedCallBar
            name={callerName}
            status={status}
            reconnecting={reconnecting}
            muted={isMuted}
            onOpen={() => setMinimized(false)}
            onEnd={handleHangup}
          />
        ) : (
          <CallScreen
            mode={mode}
            name={callerName}
            phone={callerPhone}
            status={status}
            reconnecting={reconnecting}
            muted={isMuted}
            speaker={speaker}
            busy={busy}
            onAccept={handleAccept}
            onDecline={handleDecline}
            onEnd={callState === 'ended' ? () => setCallState('idle') : handleHangup}
            onMute={toggleMute}
            onMinimize={() => setMinimized(true)}
            onChat={openChat}
          >
            {callState === 'needs_permission' && (
              <div className="rounded-2xl bg-white/10 p-4 text-sm text-white/85">
                <p>
                  {permissionState === 'declined'
                    ? 'This contact declined being called. You can ask again 24 hours after the last request.'
                    : windowClosed
                      ? `WhatsApp won't let us call someone who hasn't agreed to it, and the request can only be sent inside the 24-hour window — which has closed. Send ${outgoing?.name || 'them'} a template and ask them to reply first.`
                      : !canRequestPermission
                        ? 'They were already asked recently. WhatsApp allows one request a day and two a week — try again tomorrow.'
                        : permissionState === 'expired'
                          ? 'Their permission to be called has expired. Ask again to call them.'
                          : "WhatsApp won't let us call someone who hasn't agreed to it. They'll get a message they can accept — then you can call them for 7 days."}
                </p>
                <div className="mt-4 flex gap-3">
                  <Button
                    variant="outline"
                    className="flex-1 border-white/30 bg-transparent text-white hover:bg-white/10"
                    onClick={() => {
                      setCallState('idle');
                      setOutgoing(null);
                    }}
                  >
                    {canAskPermission ? 'Cancel' : 'Close'}
                  </Button>
                  {canAskPermission && (
                    <Button
                      onClick={handleRequestPermission}
                      disabled={requestingPermission}
                      className="flex-1 bg-green-500 hover:bg-green-600"
                    >
                      {requestingPermission ? 'Asking…' : 'Ask permission'}
                    </Button>
                  )}
                </div>
              </div>
            )}
          </CallScreen>
        ))}
    </>
  );
}
