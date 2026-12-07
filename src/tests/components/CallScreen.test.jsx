import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { CallScreen, MinimizedCallBar, CallWaitingBanner } from '../../components/whatsapp/call/CallScreen';

describe('CallScreen', () => {
  it('incoming: name, number, Accept and Decline', () => {
    const onAccept = vi.fn();
    const onDecline = vi.fn();
    render(
      <CallScreen
        mode="incoming"
        name="Raj Kumar"
        phone="+61 400 111 222"
        status="Incoming voice call"
        onAccept={onAccept}
        onDecline={onDecline}
      />,
    );
    expect(screen.getByText('Raj Kumar')).toBeInTheDocument();
    expect(screen.getByText('+61 400 111 222')).toBeInTheDocument();
    expect(screen.getByText('RK')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Accept'));
    fireEvent.click(screen.getByLabelText('Decline'));
    expect(onAccept).toHaveBeenCalledOnce();
    expect(onDecline).toHaveBeenCalledOnce();
    expect(screen.queryByLabelText('Mute')).toBeNull();
    expect(screen.queryByLabelText('Minimise call')).toBeNull();
  });

  it('in call: mute, chat, minimise and end', () => {
    const fns = { onMute: vi.fn(), onChat: vi.fn(), onMinimize: vi.fn(), onEnd: vi.fn() };
    render(<CallScreen mode="call" name="Raj" phone="614" status="00:12" {...fns} />);
    fireEvent.click(screen.getByLabelText('Mute'));
    fireEvent.click(screen.getByLabelText('Chat'));
    fireEvent.click(screen.getByLabelText('Minimise call'));
    fireEvent.click(screen.getByLabelText('End'));
    Object.values(fns).forEach((f) => expect(f).toHaveBeenCalledOnce());
    expect(screen.getByTestId('call-status')).toHaveTextContent('00:12');
  });

  it('shows Reconnecting… instead of the timer while the network is down', () => {
    render(<CallScreen mode="call" name="Raj" status="00:40" reconnecting />);
    expect(screen.getByTestId('call-status')).toHaveTextContent('Reconnecting…');
  });

  it('muted shows Unmute and a muted note', () => {
    render(<CallScreen mode="call" name="Raj" status="00:40" muted onMute={() => {}} />);
    expect(screen.getByLabelText('Unmute')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/muted/)).toBeInTheDocument();
  });

  it('speaker only when the browser can choose an output, and picks one', () => {
    const { rerender } = render(<CallScreen mode="call" name="Raj" status="00:01" />);
    expect(screen.queryByLabelText('Speaker')).toBeNull();
    const onSelect = vi.fn();
    rerender(
      <CallScreen
        mode="call"
        name="Raj"
        status="00:01"
        speaker={{
          devices: [
            { deviceId: 'default', label: 'Phone' },
            { deviceId: 'spk', label: 'Loudspeaker' },
          ],
          current: 'default',
          onSelect,
        }}
      />,
    );
    fireEvent.click(screen.getByLabelText('Speaker'));
    fireEvent.click(screen.getByText('Loudspeaker'));
    expect(onSelect).toHaveBeenCalledWith('spk');
  });

  it('outgoing: Calling… with no Chat button yet', () => {
    render(<CallScreen mode="outgoing" name="Raj" status="Calling…" onEnd={() => {}} onMute={() => {}} />);
    expect(screen.getByTestId('call-status')).toHaveTextContent('Calling…');
    expect(screen.queryByLabelText('Chat')).toBeNull();
    expect(screen.getByLabelText('Minimise call')).toBeInTheDocument();
  });
});

describe('MinimizedCallBar', () => {
  it('returns to the call or ends it', () => {
    const onOpen = vi.fn();
    const onEnd = vi.fn();
    render(<MinimizedCallBar name="Raj" status="01:05" onOpen={onOpen} onEnd={onEnd} />);
    expect(screen.getByText(/01:05/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Return to call'));
    fireEvent.click(screen.getByLabelText('End call'));
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onEnd).toHaveBeenCalledOnce();
  });
});

describe('CallWaitingBanner', () => {
  it('declines the second caller', () => {
    const onDecline = vi.fn();
    render(<CallWaitingBanner name="Priya" onDecline={onDecline} />);
    fireEvent.click(screen.getByText('Decline'));
    expect(onDecline).toHaveBeenCalledOnce();
  });
});
