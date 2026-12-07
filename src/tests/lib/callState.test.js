import { describe, it, expect } from 'vitest';
import {
  callStatusLabel,
  formatDuration,
  isCallOverEvent,
  readCallLink,
} from '../../components/whatsapp/call/callState';

describe('call status line', () => {
  it('says Calling until their phone rings, then Ringing', () => {
    expect(callStatusLabel({ callState: 'dialling', outboundPhase: 'calling' })).toBe('Calling…');
    expect(callStatusLabel({ callState: 'dialling', outboundPhase: 'ringing' })).toBe('Ringing…');
  });
  it('shows the timer once connected', () => {
    expect(callStatusLabel({ callState: 'active', duration: 134 })).toBe('02:14');
    expect(formatDuration(3725)).toBe('1:02:05');
  });
  it('names incoming, connecting and the reason a call ended', () => {
    expect(callStatusLabel({ callState: 'ringing' })).toBe('Incoming voice call');
    expect(callStatusLabel({ callState: 'connecting' })).toBe('Connecting…');
    expect(callStatusLabel({ callState: 'ended', endedLabel: 'Missed call' })).toBe('Missed call');
    expect(callStatusLabel({ callState: 'ended' })).toBe('Call ended');
  });
});

describe('call over events', () => {
  it('stops ringing when the call ends or a colleague takes it', () => {
    ['terminate', 'staff_accept', 'staff_reject', 'TERMINATE'].forEach((e) => expect(isCallOverEvent(e)).toBe(true));
    ['connect', 'status', '', undefined].forEach((e) => expect(isCallOverEvent(e)).toBe(false));
  });
});

describe('notification link', () => {
  it('reads the call and whether Answer was tapped', () => {
    expect(readCallLink('?chat=614&call=wacid.1&answer=1')).toEqual({ callId: 'wacid.1', answer: true });
    expect(readCallLink('?chat=614&call=wacid.1')).toEqual({ callId: 'wacid.1', answer: false });
    expect(readCallLink('?chat=614')).toBeNull();
  });
});
