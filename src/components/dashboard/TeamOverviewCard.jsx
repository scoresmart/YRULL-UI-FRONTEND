import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bot, ChevronDown, ChevronRight, Users } from 'lucide-react';
import { Card } from '../ui/card';
import { Skeleton } from '../ui/skeleton';
import { teamApi } from '../../lib/api';
import { ENV } from '../../lib/env';
import { cn, formatRelativeTime } from '../../lib/utils';

const RANGES = [
  [1, 'Today'],
  [7, '7 days'],
  [30, '30 days'],
];

const OUTCOME = {
  them: ['Replied by them', 'text-green-700'],
  someone_else: ['Someone else replied', 'text-amber-700'],
  ai_only: ['Only the AI replied', 'text-blue-700'],
  no_reply: ['No reply', 'text-red-600'],
};

function minutes(m) {
  if (m === null || m === undefined) return '–';
  if (m < 1) return '< 1 min';
  if (m < 60) return `${Math.round(m)} min`;
  const h = Math.floor(m / 60);
  const rest = Math.round(m % 60);
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

function pct(v) {
  return v === null || v === undefined ? '–' : `${v}%`;
}

function Tile({ label, value, sub, tone }) {
  return (
    <div className="rounded-xl border border-gray-100 p-4">
      <div className="text-xs font-medium uppercase tracking-wide text-gray-400">{label}</div>
      <div className={cn('mt-1 text-2xl font-semibold', tone || 'text-gray-900')}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-gray-500">{sub}</div>}
    </div>
  );
}

function Mention({ m }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-b border-gray-100 last:border-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm hover:bg-gray-50"
      >
        {open ? <ChevronDown className="h-4 w-4 text-gray-400" /> : <ChevronRight className="h-4 w-4 text-gray-400" />}
        <span className="w-28 shrink-0 font-medium text-gray-900">{m.name}</span>
        <span className="flex flex-1 flex-wrap gap-x-4 gap-y-1 text-gray-600">
          <span>Asked for {m.mentions}×</span>
          <span className="text-green-700">They replied {pct(m.answered_by_them_pct)}</span>
          <span>Someone else {m.answered_by_someone_else}</span>
          <span>AI only {m.ai_only}</span>
          <span className={m.no_reply ? 'text-red-600' : ''}>No reply {m.no_reply}</span>
          <span>Their typical time {minutes(m.their_median_minutes)}</span>
        </span>
      </button>
      {open && (
        <div className="space-y-1 px-11 pb-3">
          {m.recent.length === 0 && <div className="text-xs text-gray-400">No students asked for them.</div>}
          {m.recent.map((r) => (
            <a
              key={`${r.wa_id}-${r.at}`}
              href={`/whatsapp?chat=${r.wa_id}`}
              className="flex items-start justify-between gap-3 rounded-lg px-2 py-1.5 text-xs hover:bg-gray-50"
            >
              <span className="min-w-0">
                <span className="font-medium text-gray-800">{r.name || r.wa_id}</span>
                <span className="ml-2 text-gray-500">“{r.text}”</span>
              </span>
              <span className={cn('shrink-0', OUTCOME[r.outcome]?.[1])}>
                {OUTCOME[r.outcome]?.[0]} · {r.at ? formatRelativeTime(r.at) : ''}
              </span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Admin dashboard: how much the AI handles and closes, how each person on the
 * team replies (in their own working hours), how often they open Yrull, and
 * what happens when a student asks for someone by name.
 */
export function TeamOverviewCard() {
  const [days, setDays] = useState(7);
  const q = useQuery({
    queryKey: ['team-overview', days],
    queryFn: () => (ENV.USE_MOCK ? null : teamApi.overview(days)),
    staleTime: 60000,
    retry: false,
  });
  const d = q.data;
  const ai = d?.ai;

  const activity = Object.fromEntries((d?.activity || []).map((a) => [a.user_id, a]));
  const replies = Object.fromEntries(
    (d?.reply_times?.people || []).filter((p) => p.user_id).map((p) => [p.user_id, p]),
  );
  const ids = [...new Set([...Object.keys(activity), ...Object.keys(replies)])];
  const rows = ids
    .map((id) => ({ id, a: activity[id], r: replies[id] }))
    .sort((x, y) => (y.r?.replies || 0) - (x.r?.replies || 0));
  const others = (d?.reply_times?.people || []).filter((p) => !p.user_id);

  if (q.isError || (d && !ai?.questions && rows.length === 0)) return null;

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-base font-semibold text-gray-900">
            <Users className="h-4 w-4" /> Team &amp; AI on WhatsApp
          </div>
          <div className="mt-1 text-sm text-gray-500">
            Who answers students, how fast, and how much the AI closes on its own.
          </div>
        </div>
        <div className="flex rounded-lg border border-gray-200 p-0.5">
          {RANGES.map(([v, label]) => (
            <button
              key={v}
              type="button"
              onClick={() => setDays(v)}
              className={cn(
                'rounded-md px-3 py-1 text-xs font-medium',
                days === v ? 'bg-gray-900 text-white' : 'text-gray-600 hover:bg-gray-50',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {q.isLoading && <Skeleton className="mt-6 h-48" />}

      {ai && (
        <>
          <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Tile label="Student questions" value={ai.questions} />
            <Tile
              label="AI answered alone"
              value={pct(ai.ai_only_pct)}
              sub={`${ai.ai_only} questions`}
              tone="text-blue-700"
            />
            <Tile
              label="Closed by AI"
              value={ai.ai_closed}
              sub={`Student said ok / thanks after the AI (${pct(ai.ai_closed_pct)} of AI answers)`}
              tone="text-green-700"
            />
            <Tile
              label="Team answered"
              value={pct(ai.team_pct + (ai.ai_then_team_pct || 0))}
              sub={`${ai.team + ai.ai_then_team} questions, ${ai.ai_then_team} after the AI`}
            />
            <Tile
              label="No reply"
              value={pct(ai.no_reply_pct)}
              sub={`${ai.no_reply} questions`}
              tone={ai.no_reply ? 'text-red-600' : undefined}
            />
          </div>
          <div className="mt-2 flex items-center gap-1.5 text-xs text-gray-400">
            <Bot className="h-3.5 w-3.5" />A question is a student&apos;s message(s) until someone answers. “Closed”
            means the student&apos;s next message was a clear ok / thank you.
          </div>
        </>
      )}

      {d && (
        <div className="mt-6 overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr className="text-xs uppercase tracking-wide text-gray-400">
                <th className="py-2 pr-4 font-medium">Person</th>
                <th className="py-2 pr-4 font-medium">Replies</th>
                <th className="py-2 pr-4 font-medium">Typical reply</th>
                <th className="py-2 pr-4 font-medium">In 15 min</th>
                <th className="py-2 pr-4 font-medium">In 1 hour</th>
                <th className="py-2 pr-4 font-medium">Days on</th>
                <th className="py-2 pr-4 font-medium">Times opened</th>
                <th className="py-2 pr-4 font-medium">Time in app</th>
                <th className="py-2 font-medium">Last seen</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map(({ id, a, r }) => (
                <tr key={id}>
                  <td className="py-2 pr-4">
                    <div className="font-medium text-gray-900">{a?.name || r?.name}</div>
                    <div className="text-xs capitalize text-gray-400">
                      {(a?.role || r?.role) === 'user' ? 'Admin' : a?.role || r?.role}
                    </div>
                  </td>
                  <td className="py-2 pr-4">{r?.replies ?? 0}</td>
                  <td className="py-2 pr-4">{minutes(r?.median_minutes)}</td>
                  <td className="py-2 pr-4">{pct(r?.within_15_min_pct)}</td>
                  <td className="py-2 pr-4">{pct(r?.within_1_hour_pct)}</td>
                  <td className="py-2 pr-4">{a ? a.active_days : '–'}</td>
                  <td className="py-2 pr-4">{a ? a.opens : '–'}</td>
                  <td className="py-2 pr-4">{a ? minutes(a.active_minutes) : '–'}</td>
                  <td className={cn('py-2', a && !a.last_seen && 'text-red-600')}>
                    {a ? (a.last_seen ? formatRelativeTime(a.last_seen) : 'Never') : '–'}
                  </td>
                </tr>
              ))}
              {others.map((p) => (
                <tr key={p.name}>
                  <td className="py-2 pr-4 font-medium text-gray-900">{p.name}</td>
                  <td className="py-2 pr-4">{p.replies}</td>
                  <td className="py-2 pr-4">{minutes(p.median_minutes)}</td>
                  <td className="py-2 pr-4">{pct(p.within_15_min_pct)}</td>
                  <td className="py-2 pr-4">{pct(p.within_1_hour_pct)}</td>
                  <td className="py-2 pr-4" colSpan={4}>
                    –
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-1 text-xs text-gray-400">
            Reply time is counted only in each person&apos;s working hours (set in Settings → Team logins). Waiting for
            a reply now: {d.reply_times.waiting.length} ({d.reply_times.waiting_enrolled} enrolled).
          </div>
        </div>
      )}

      {d?.mentions?.length > 0 && (
        <div className="mt-6">
          <div className="text-sm font-semibold text-gray-900">When a student asks for someone by name</div>
          <div className="mt-2 rounded-xl border border-gray-100">
            {d.mentions.map((m) => (
              <Mention key={m.user_id} m={m} />
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}
