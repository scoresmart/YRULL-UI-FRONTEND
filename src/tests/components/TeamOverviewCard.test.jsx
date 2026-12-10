import { render, screen, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TeamOverviewCard } from '../../components/dashboard/TeamOverviewCard';

const overview = {
  days: 7,
  ai: {
    questions: 100,
    ai_only: 40,
    ai_only_pct: 40,
    ai_then_team: 5,
    ai_then_team_pct: 5,
    team: 45,
    team_pct: 45,
    automation: 0,
    no_reply: 10,
    no_reply_pct: 10,
    ai_closed: 12,
    ai_closed_pct: 30,
    team_closed: 9,
    team_closed_pct: 18,
    ai_no_follow_up: 8,
  },
  reply_times: {
    people: [
      {
        user_id: 'p',
        name: 'Priyanka',
        role: 'staff',
        replies: 30,
        median_minutes: 6,
        within_15_min_pct: 80,
        within_1_hour_pct: 95,
      },
      {
        user_id: null,
        name: 'Moderators (WhatsApp)',
        role: 'moderator',
        replies: 2,
        median_minutes: 3,
        within_15_min_pct: 100,
        within_1_hour_pct: 100,
      },
    ],
    waiting: [{ wa_id: '1' }],
    waiting_enrolled: 1,
    waiting_other: 0,
  },
  activity: [
    {
      user_id: 'p',
      name: 'Priyanka',
      role: 'staff',
      active_days: 5,
      opens: 14,
      active_minutes: 300,
      last_seen: '2026-12-10T01:00:00Z',
    },
    { user_id: 'n', name: 'Nim', role: 'tutor', active_days: 0, opens: 0, active_minutes: 0, last_seen: null },
  ],
  mentions: [
    {
      user_id: 'n',
      name: 'Nim',
      role: 'tutor',
      mentions: 3,
      answered_by_them: 1,
      answered_by_them_pct: 33,
      answered_by_someone_else: 1,
      ai_only: 0,
      no_reply: 1,
      their_median_minutes: 20,
      recent: [
        { wa_id: '61400', name: 'Aanchal', at: '2026-12-09T01:00:00Z', text: 'Can Nim call me', outcome: 'no_reply' },
      ],
    },
  ],
};

vi.mock('../../lib/api', () => ({ teamApi: { overview: vi.fn(() => Promise.resolve(overview)) } }));

function renderCard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <TeamOverviewCard />
    </QueryClientProvider>,
  );
}

describe('TeamOverviewCard', () => {
  it('shows AI share, closed by AI, people, activity and named requests', async () => {
    renderCard();
    expect(await screen.findByText('AI answered alone')).toBeInTheDocument();
    expect(screen.getByText('40%')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument(); // closed by AI
    expect(screen.getByText('50%')).toBeInTheDocument(); // team 45 + 5 after AI
    expect(screen.getAllByText('Priyanka').length).toBeGreaterThan(0);
    expect(screen.getByText('5 h')).toBeInTheDocument(); // time in app
    expect(screen.getByText('Never')).toBeInTheDocument(); // Nim never opened
    expect(screen.getByText('Moderators (WhatsApp)')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Asked for 3×'));
    expect(screen.getByRole('link', { name: /Aanchal/ })).toHaveAttribute('href', '/whatsapp?chat=61400');
    expect(screen.getByText(/No reply ·/)).toBeInTheDocument();
  });
});
