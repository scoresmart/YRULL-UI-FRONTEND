/**
 * The whole call flow against a fake backend and a fake WebRTC:
 * ring → accept / decline, a colleague answering elsewhere, the caller
 * hanging up, Calling… → Ringing… → connected, Reconnecting…, minimise.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const api = vi.hoisted(() => ({
  getPendingCalls: vi.fn(),
  getCallHistory: vi.fn(),
  acceptCall: vi.fn(),
  rejectCall: vi.fn(),
  hangupCall: vi.fn(),
  getCallPermission: vi.fn(),
  placeCall: vi.fn(),
  getAnsweredCalls: vi.fn(),
  getOutboundCallStatus: vi.fn(),
  requestCallPermission: vi.fn(),
}));
const realtime = vi.hoisted(() => ({ listeners: [] }));

vi.mock('../../lib/api', () => ({ whatsappApi: api }));
vi.mock('../../lib/dataHooks', () => ({
  useContacts: () => ({ data: [{ wa_id: '61400111222', name: 'Raj Kumar' }] }),
}));
vi.mock('../../lib/realtime', () => ({
  subscribeToTableMulti: ({ listeners }) => {
    realtime.listeners = listeners;
    return () => {};
  },
}));
vi.mock('../../lib/callSound', () => ({
  startLoop: vi.fn(() => () => {}),
  playEndTone: vi.fn(),
  wireAudioUnlock: vi.fn(),
}));
vi.mock('react-hot-toast', () => {
  const t = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: t };
});

import { IncomingCallNotification } from '../../components/whatsapp/IncomingCallNotification';
import { useAuthStore } from '../../store/authStore';
import { useCallStore } from '../../store/callStore';
import { startLoop } from '../../lib/callSound';

const CALL = 'wacid.ABC';
const ringingCall = {
  call_id: CALL,
  from: '61400111222',
  direction: 'USER_INITIATED',
  sdp: 'v=0 offer',
  sdp_type: 'offer',
};

class FakePC {
  static last = null;
  constructor() {
    this.iceGatheringState = 'complete';
    this.iceConnectionState = 'new';
    this.connectionState = 'new';
    this.localDescription = null;
    FakePC.last = this;
  }
  addTrack() {}
  async setRemoteDescription(d) {
    this.remote = d;
  }
  async createAnswer() {
    return { type: 'answer', sdp: 'v=0 answer' };
  }
  async createOffer() {
    return { type: 'offer', sdp: 'v=0 offer' };
  }
  async setLocalDescription(d) {
    this.localDescription = d;
  }
  close() {}
  setIce(state) {
    this.iceConnectionState = state;
    this.oniceconnectionstatechange?.();
  }
}

function renderIt() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <IncomingCallNotification />
    </QueryClientProvider>,
  );
}

function fireRow(row) {
  act(() => {
    realtime.listeners.forEach((l) => l.callback({ new: row }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ profile: { workspace_id: 'ws-1' } });
  api.getPendingCalls.mockResolvedValue({ pending: [] });
  api.getCallHistory.mockResolvedValue([]);
  api.acceptCall.mockResolvedValue({ status: 'accepted' });
  api.rejectCall.mockResolvedValue({ status: 'rejected' });
  api.hangupCall.mockResolvedValue({});
  globalThis.RTCPeerConnection = FakePC;
  globalThis.RTCSessionDescription = function (d) {
    return d;
  };
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [], getAudioTracks: () => [] }),
      enumerateDevices: vi.fn().mockResolvedValue([]),
    },
  });
  window.HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue();
  window.HTMLMediaElement.prototype.pause = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('incoming call', () => {
  it('rings full screen with the caller, and Decline rejects it', async () => {
    api.getPendingCalls.mockResolvedValue({ pending: [ringingCall] });
    renderIt();
    expect(await screen.findByText('Raj Kumar')).toBeInTheDocument();
    expect(screen.getByTestId('call-status')).toHaveTextContent('Incoming voice call');
    expect(startLoop).toHaveBeenCalledWith('ringtone');

    api.getPendingCalls.mockResolvedValue({ pending: [] });
    fireEvent.click(screen.getByLabelText('Decline'));
    await waitFor(() => expect(api.rejectCall).toHaveBeenCalledWith(CALL, '61400111222'));
    expect(await screen.findByText('Declined')).toBeInTheDocument();
  });

  it('Accept answers with our SDP and starts the call timer', async () => {
    api.getPendingCalls.mockResolvedValue({ pending: [ringingCall] });
    renderIt();
    fireEvent.click(await screen.findByLabelText('Accept'));
    await waitFor(() =>
      expect(api.acceptCall).toHaveBeenCalledWith({
        call_id: CALL,
        sdp: 'v=0 answer',
        sdp_type: 'answer',
        from: '61400111222',
      }),
    );
    expect(FakePC.last.remote).toEqual({ type: 'offer', sdp: 'v=0 offer' });
    await waitFor(() => expect(screen.getByTestId('call-status')).toHaveTextContent('00:00'));
    expect(screen.getByLabelText('Mute')).toBeInTheDocument();
    expect(screen.getByLabelText('Chat')).toBeInTheDocument();
  });

  it('stops ringing when a colleague answers on another device', async () => {
    api.getPendingCalls.mockResolvedValue({ pending: [ringingCall] });
    renderIt();
    await screen.findByLabelText('Accept');
    fireRow({ call_id: CALL, event: 'staff_accept', direction: 'USER_INITIATED' });
    expect(await screen.findByText('Answered on another device')).toBeInTheDocument();
    expect(screen.queryByLabelText('Accept')).toBeNull();
  });

  it('shows Missed call when the caller hangs up while it rings', async () => {
    api.getPendingCalls.mockResolvedValue({ pending: [ringingCall] });
    renderIt();
    await screen.findByLabelText('Accept');
    fireRow({ call_id: CALL, event: 'terminate', direction: 'USER_INITIATED', status: 'COMPLETED' });
    expect(await screen.findByText('Missed call')).toBeInTheDocument();
  });

  it('a dropped network shows Reconnecting… and the call carries on when it returns', async () => {
    api.getPendingCalls.mockResolvedValue({ pending: [ringingCall] });
    renderIt();
    fireEvent.click(await screen.findByLabelText('Accept'));
    await waitFor(() => expect(screen.getByTestId('call-status')).toHaveTextContent('00:00'));
    act(() => FakePC.last.setIce('disconnected'));
    expect(screen.getByTestId('call-status')).toHaveTextContent('Reconnecting…');
    act(() => FakePC.last.setIce('connected'));
    expect(screen.getByTestId('call-status')).not.toHaveTextContent('Reconnecting');
    expect(api.hangupCall).not.toHaveBeenCalled();
  });

  it('minimises to the green bar and comes back', async () => {
    api.getPendingCalls.mockResolvedValue({ pending: [ringingCall] });
    renderIt();
    fireEvent.click(await screen.findByLabelText('Accept'));
    await waitFor(() => expect(screen.getByLabelText('Minimise call')).toBeInTheDocument());
    fireEvent.click(screen.getByLabelText('Minimise call'));
    expect(screen.getByLabelText('Return to call')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByLabelText('Return to call'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('hanging up ends the call on WhatsApp', async () => {
    api.getPendingCalls.mockResolvedValue({ pending: [ringingCall] });
    renderIt();
    fireEvent.click(await screen.findByLabelText('Accept'));
    await waitFor(() => expect(screen.getByLabelText('End')).toBeInTheDocument());
    api.getPendingCalls.mockResolvedValue({ pending: [] });
    fireEvent.click(screen.getByLabelText('End'));
    await waitFor(() => expect(api.hangupCall).toHaveBeenCalledWith(CALL));
    expect(await screen.findByText('Call ended')).toBeInTheDocument();
  });
});

describe('outgoing call', () => {
  it('Calling… until their phone rings, Ringing… then the timer once they pick up', async () => {
    api.getCallPermission.mockResolvedValue({ can_call: true });
    api.placeCall.mockResolvedValue({ result: { calls: [{ id: 'wacid.OUT' }] } });
    api.getAnsweredCalls.mockResolvedValue({ answered: [] });
    const status = { answered: false, ringing: false };
    api.getOutboundCallStatus.mockImplementation(async () => ({ ...status }));

    renderIt();
    act(() => useCallStore.getState().dial('61400111222', 'Raj Kumar', true));
    await waitFor(() => expect(api.placeCall).toHaveBeenCalled());
    expect(screen.getByTestId('call-status')).toHaveTextContent('Calling…');

    status.ringing = true;
    await waitFor(() => expect(screen.getByTestId('call-status')).toHaveTextContent('Ringing…'), {
      timeout: 3000,
    });
    expect(startLoop).toHaveBeenCalledWith('ringback');

    status.answered = true;
    await waitFor(() => expect(screen.getByTestId('call-status')).toHaveTextContent('00:0'), { timeout: 3000 });
  });

  it('they declined', async () => {
    api.getCallPermission.mockResolvedValue({ can_call: true });
    api.placeCall.mockResolvedValue({ result: { calls: [{ id: 'wacid.OUT' }] } });
    api.getAnsweredCalls.mockResolvedValue({ answered: [] });
    api.getOutboundCallStatus.mockResolvedValue({ ringing: true, rejected: true, ended: true });
    renderIt();
    act(() => useCallStore.getState().dial('61400111222', 'Raj Kumar', true));
    expect(await screen.findByText('They declined the call', {}, { timeout: 3000 })).toBeInTheDocument();
  });
});
