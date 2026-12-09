import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReplyTimesCard } from '../../components/settings/ReplyTimesCard';

vi.mock('../../lib/api', () => ({
  teamApi: {
    replyTimes: vi.fn().mockResolvedValue({
      people: [
        {
          user_id: 'p',
          name: 'Priyanka',
          role: 'staff',
          hours_set: true,
          replies: 12,
          median_minutes: 4.2,
          average_minutes: 75,
          within_15_min_pct: 83,
          within_1_hour_pct: 92,
        },
        {
          user_id: 'n',
          name: 'Nim',
          role: 'tutor',
          hours_set: false,
          replies: 3,
          median_minutes: 0.5,
          average_minutes: 2,
          within_15_min_pct: 100,
          within_1_hour_pct: 100,
        },
      ],
      waiting: [{ wa_id: '614', name: 'Aanchal', enrolled: true, since: 'x', minutes: 95, messages: 1 }],
      waiting_enrolled: 1,
      waiting_other: 0,
    }),
  },
}));

function renderCard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ReplyTimesCard />
    </QueryClientProvider>,
  );
}

describe('ReplyTimesCard', () => {
  it('shows each person and who is waiting', async () => {
    renderCard();
    expect(await screen.findByText('Priyanka')).toBeInTheDocument();
    expect(screen.getByText('4 min')).toBeInTheDocument();
    expect(screen.getByText('1 h 15 min')).toBeInTheDocument();
    expect(screen.getByText('< 1 min')).toBeInTheDocument();
    expect(screen.getByText(/No working hours set/)).toBeInTheDocument();
    expect(screen.getByText(/Waiting for a reply now: 1/)).toBeInTheDocument();
    expect(screen.getByText('1 h 35 min')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Aanchal/ })).toHaveAttribute('href', '/whatsapp?chat=614');
  });
});
