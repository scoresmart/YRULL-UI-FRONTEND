import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Timer } from 'lucide-react';
import { Card } from '../ui/card';
import { Skeleton } from '../ui/skeleton';
import { teamApi } from '../../lib/api';
import { ENV } from '../../lib/env';
import { cn } from '../../lib/utils';

const RANGES = [
  [1, 'Today'],
  [7, '7 days'],
  [30, '30 days'],
];

function formatMinutes(m) {
  if (m === null || m === undefined) return '–';
  if (m < 1) return '< 1 min';
  if (m < 60) return `${Math.round(m)} min`;
  const h = Math.floor(m / 60);
  const rest = Math.round(m % 60);
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/**
 * How fast each person answers students: the first message a person types
 * after a student writes (AI and automated messages don't count), measured in
 * that person's own working hours.
 */
export function ReplyTimesCard() {
  const [days, setDays] = useState(7);
  const q = useQuery({
    queryKey: ['team-reply-times', days],
    queryFn: () => (ENV.USE_MOCK ? null : teamApi.replyTimes(days)),
    staleTime: 60000,
  });
  const data = q.data;

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-base font-semibold text-gray-900">
            <Timer className="h-4 w-4" /> Reply times
          </div>
          <div className="mt-1 max-w-xl text-sm text-gray-500">
            Time from a student&apos;s message to the first reply typed by a person, counted only in that person&apos;s
            working hours. AI and automatic messages don&apos;t count as a reply.
          </div>
        </div>
        <div className="flex rounded-lg border border-gray-200 p-0.5">
          {RANGES.map(([d, label]) => (
            <button
              key={d}
              type="button"
              onClick={() => setDays(d)}
              className={cn(
                'rounded-md px-3 py-1 text-xs font-medium',
                days === d ? 'bg-gray-900 text-white' : 'text-gray-600 hover:bg-gray-50',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {q.isLoading && <Skeleton className="mt-6 h-32" />}
      {q.isError && (
        <div className="mt-6 rounded-xl border border-red-100 bg-red-50 p-4 text-sm text-red-700">
          {q.error?.message || 'Could not load reply times.'}
        </div>
      )}

      {data && (
        <>
          <div className="mt-6 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="text-xs uppercase tracking-wide text-gray-400">
                  <th className="py-2 pr-4 font-medium">Person</th>
                  <th className="py-2 pr-4 font-medium">Replies</th>
                  <th className="py-2 pr-4 font-medium">Typical</th>
                  <th className="py-2 pr-4 font-medium">Average</th>
                  <th className="py-2 pr-4 font-medium">In 15 min</th>
                  <th className="py-2 font-medium">In 1 hour</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {data.people.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-4 text-center text-gray-400">
                      No replies in this period.
                    </td>
                  </tr>
                )}
                {data.people.map((p) => (
                  <tr key={p.user_id || p.name}>
                    <td className="py-2 pr-4">
                      <div className="font-medium text-gray-900">{p.name}</div>
                      {p.user_id && !p.hours_set && (
                        <div className="text-xs text-amber-600">No working hours set: clock time</div>
                      )}
                    </td>
                    <td className="py-2 pr-4 text-gray-700">{p.replies}</td>
                    <td className="py-2 pr-4 text-gray-700">{formatMinutes(p.median_minutes)}</td>
                    <td className="py-2 pr-4 text-gray-700">{formatMinutes(p.average_minutes)}</td>
                    <td className="py-2 pr-4 text-gray-700">{p.within_15_min_pct ?? '–'}%</td>
                    <td className="py-2 text-gray-700">{p.within_1_hour_pct ?? '–'}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-6">
            <div className="text-sm font-semibold text-gray-900">
              Waiting for a reply now: {data.waiting.length}
              <span className="ml-2 text-xs font-normal text-gray-500">
                ({data.waiting_enrolled} enrolled, {data.waiting_other} others)
              </span>
            </div>
            {data.waiting.length > 0 && (
              <div className="mt-2 max-h-64 divide-y divide-gray-100 overflow-y-auto rounded-xl border border-gray-100">
                {[...data.waiting]
                  .sort((a, b) => b.minutes - a.minutes)
                  .map((w) => (
                    <a
                      key={`${w.wa_id}-${w.since}`}
                      href={`/whatsapp?chat=${w.wa_id}`}
                      className="flex items-center justify-between gap-3 px-4 py-2 text-sm hover:bg-gray-50"
                    >
                      <span className="min-w-0 truncate text-gray-900">
                        {w.name || w.wa_id}
                        {w.enrolled && (
                          <span className="ml-2 rounded bg-green-50 px-1.5 py-0.5 text-xs text-green-700">
                            Enrolled
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 text-gray-500">{formatMinutes(w.minutes)}</span>
                    </a>
                  ))}
              </div>
            )}
          </div>
        </>
      )}
    </Card>
  );
}
