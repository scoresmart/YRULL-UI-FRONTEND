import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MessageBubble } from '../../components/whatsapp/MessageBubble';
import { MessageActionsContext, templateStage } from '../../components/whatsapp/messageHelpers';

const base = {
  id: 'row-1',
  direction: 'outbound',
  message_type: 'text',
  body: 'Your class is moved to 6pm tomorrow.',
  created_at: '2026-11-29T04:26:00Z',
};

function renderBubble(msg) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MessageActionsContext.Provider value={{ windowOpen: false, contactName: 'Raj', onJump: vi.fn() }}>
        <MessageBubble msg={msg} />
      </MessageActionsContext.Provider>
    </QueryClientProvider>,
  );
}

describe('templateStage', () => {
  it('is null for an ordinary message', () => {
    expect(templateStage({ ...base, status: 'sent' })).toBeNull();
  });
  it('walks waiting -> approved -> delivered', () => {
    expect(templateStage({ ...base, template_state: 'pending', status: 'template_pending' }).step).toBe(0);
    expect(templateStage({ ...base, template_state: 'approved', status: 'accepted' }).step).toBe(1);
    expect(templateStage({ ...base, template_state: 'approved', status: 'delivered' }).step).toBe(2);
    expect(templateStage({ ...base, template_state: 'approved', status: 'read' }).label).toMatch(/Read/);
  });
  it('reports a rejected template and a failure', () => {
    expect(templateStage({ ...base, template_state: 'rejected' }).tone).toBe('warn');
    expect(templateStage({ ...base, template_state: 'failed', status: 'failed' }).step).toBe(-1);
  });
});

describe('TemplateStages footer', () => {
  it('shows a compact pill while waiting, and explains on tap', async () => {
    renderBubble({ ...base, template_state: 'pending', status: 'template_pending' });
    const pill = screen.getByTestId('template-stages');
    expect(pill).toHaveTextContent('Awaiting approval');
    await userEvent.click(pill);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Sent as a WhatsApp template');
    expect(dialog).toHaveTextContent('Template approved');
    expect(dialog).toHaveTextContent('Delivered');
  });
  it('shows delivered once Meta reports it', () => {
    renderBubble({ ...base, template_state: 'approved', status: 'delivered', wa_message_id: 'wamid.9' });
    expect(screen.getByTestId('template-stages')).toHaveAccessibleName('Template: Delivered');
  });
  it('is absent on ordinary messages', () => {
    renderBubble({ ...base, status: 'delivered' });
    expect(screen.queryByTestId('template-stages')).toBeNull();
  });
});
