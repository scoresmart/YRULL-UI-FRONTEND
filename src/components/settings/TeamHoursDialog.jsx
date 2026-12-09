import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Plus, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../ui/dialog';
import { teamApi } from '../../lib/api';

// Monday first on screen; stored as 0 = Sunday ... 6 = Saturday.
const DAYS = [
  [1, 'Mon'],
  [2, 'Tue'],
  [3, 'Wed'],
  [4, 'Thu'],
  [5, 'Fri'],
  [6, 'Sat'],
  [0, 'Sun'],
];

const timeInput =
  'h-8 rounded-md border border-gray-200 px-2 text-sm text-gray-900 focus:border-gray-400 focus:outline-none';

/** Weekly working hours (Melbourne time). Reply time is counted only inside them. */
export function TeamHoursDialog({ person, onClose }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['team-hours', person?.id],
    queryFn: () => teamApi.hours(person.id),
    enabled: Boolean(person?.id),
  });
  return (
    <Dialog open={!!person} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Working hours: {person?.full_name || person?.email}</DialogTitle>
          <DialogDescription>
            Melbourne time. Their reply time only counts while they are working. With no hours set, every minute counts.
          </DialogDescription>
        </DialogHeader>
        {q.isLoading ? (
          <div className="flex justify-center py-6">
            <Loader2 className="h-5 w-5 animate-spin text-gray-400" />
          </div>
        ) : (
          <HoursEditor person={person} initial={Array.isArray(q.data) ? q.data : []} onClose={onClose} qc={qc} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function HoursEditor({ person, initial, onClose, qc }) {
  const [shifts, setShifts] = useState(() => initial.map((s, i) => ({ ...s, key: i })));

  const save = useMutation({
    mutationFn: () =>
      teamApi.setHours(
        person.id,
        shifts.map(({ day_of_week, start, end }) => ({ day_of_week, start, end })),
      ),
    onSuccess: () => {
      toast.success('Working hours saved');
      qc.invalidateQueries({ queryKey: ['team-hours', person.id] });
      qc.invalidateQueries({ queryKey: ['team-reply-times'] });
      onClose();
    },
    onError: (err) => toast.error(err.message || 'Could not save the hours'),
  });

  const add = (day) =>
    setShifts((s) => [...s, { key: Date.now() + Math.random(), day_of_week: day, start: '09:00', end: '17:00' }]);
  const change = (key, field, value) => setShifts((s) => s.map((x) => (x.key === key ? { ...x, [field]: value } : x)));
  const remove = (key) => setShifts((s) => s.filter((x) => x.key !== key));

  return (
    <>
      {
        <div className="max-h-[55vh] space-y-2 overflow-y-auto">
          {DAYS.map(([day, name]) => {
            const dayShifts = shifts.filter((s) => s.day_of_week === day);
            return (
              <div key={day} className="flex items-start gap-3 border-b border-gray-50 pb-2">
                <div className="w-10 pt-1.5 text-sm font-medium text-gray-700">{name}</div>
                <div className="flex-1 space-y-1.5">
                  {dayShifts.length === 0 && <div className="pt-1.5 text-sm text-gray-400">Off</div>}
                  {dayShifts.map((s) => (
                    <div key={s.key} className="flex items-center gap-2">
                      <input
                        type="time"
                        aria-label={`${name} start`}
                        className={timeInput}
                        value={s.start}
                        onChange={(e) => change(s.key, 'start', e.target.value)}
                      />
                      <span className="text-gray-400">–</span>
                      <input
                        type="time"
                        aria-label={`${name} end`}
                        className={timeInput}
                        value={s.end}
                        onChange={(e) => change(s.key, 'end', e.target.value)}
                      />
                      <button
                        type="button"
                        onClick={() => remove(s.key)}
                        className="rounded p-1 text-gray-400 hover:text-red-600"
                        aria-label={`Remove ${name} shift`}
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => add(day)}
                  className="mt-1 rounded p-1 text-gray-400 hover:text-gray-700"
                  aria-label={`Add ${name} shift`}
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>
            );
          })}
        </div>
      }
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={() => save.mutate()} disabled={save.isPending}>
          {save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save
        </Button>
      </div>
    </>
  );
}
