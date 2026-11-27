import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, GraduationCap, KeyRound, Loader2, Plus, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { Card } from '../ui/card';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Skeleton } from '../ui/skeleton';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../ui/dialog';
import { tutorsApi } from '../../lib/api';
import { ENV } from '../../lib/env';
import { cn, initialsFromName, pastelClassFromString } from '../../lib/utils';

const label = 'text-xs font-medium uppercase tracking-wide text-gray-400';

/**
 * Settings → Tutors. A tutor login opens straight into the WhatsApp inbox and
 * sees only students with the Enrolled label, from the day they enrolled.
 * They can reply and send approved templates; nothing else in Yrull is open to
 * them (backend tutor_access.py, Supabase migration 027).
 */
export function TutorsTab() {
  const qc = useQueryClient();
  const tutorsQ = useQuery({
    queryKey: ['tutors'],
    queryFn: () => (ENV.USE_MOCK ? [] : tutorsApi.list()),
    staleTime: 30000,
  });
  const tutors = Array.isArray(tutorsQ.data) ? tutorsQ.data : [];

  const [addOpen, setAddOpen] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [passwordFor, setPasswordFor] = useState(null);
  const [newPassword, setNewPassword] = useState('');
  const [removeFor, setRemoveFor] = useState(null);

  const addMutation = useMutation({
    mutationFn: () => tutorsApi.create(form),
    onSuccess: () => {
      toast.success(`${form.name} can now sign in at yrull.com with ${form.email}`);
      setAddOpen(false);
      setForm({ name: '', email: '', password: '' });
      qc.invalidateQueries({ queryKey: ['tutors'] });
    },
    onError: (err) => toast.error(err.message || 'Could not add the tutor'),
  });

  const passwordMutation = useMutation({
    mutationFn: () => tutorsApi.setPassword(passwordFor.id, newPassword),
    onSuccess: () => {
      toast.success('Password changed');
      setPasswordFor(null);
      setNewPassword('');
    },
    onError: (err) => toast.error(err.message || 'Could not change the password'),
  });

  const removeMutation = useMutation({
    mutationFn: (id) => tutorsApi.remove(id),
    onSuccess: () => {
      toast.success('Tutor removed');
      setRemoveFor(null);
      qc.invalidateQueries({ queryKey: ['tutors'] });
    },
    onError: (err) => toast.error(err.message || 'Could not remove the tutor'),
  });

  const field = (key) => ({
    value: form[key],
    onChange: (e) => setForm((f) => ({ ...f, [key]: e.target.value })),
  });

  return (
    <div className="space-y-6">
      <Card>
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="text-base font-semibold text-gray-900">Tutors</div>
            <div className="mt-1 max-w-xl text-sm text-gray-500">
              Tutors sign in to the WhatsApp inbox and see only students with the <b>Enrolled</b> label, from the
              day they enrolled. They can reply and send approved templates. They can&apos;t see leads, labels,
              automations or settings.
            </div>
          </div>
          <Button onClick={() => setAddOpen(true)} className="shrink-0 gap-1.5">
            <Plus className="h-4 w-4" /> Add tutor
          </Button>
        </div>

        {tutorsQ.isLoading && (
          <div className="mt-6 space-y-2">
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
          </div>
        )}

        {tutorsQ.isError && (
          <div className="mt-6 rounded-xl border border-red-100 bg-red-50 p-4 text-sm text-red-700">
            {tutorsQ.error?.message || 'Could not load tutors.'}
          </div>
        )}

        {!tutorsQ.isLoading && !tutorsQ.isError && tutors.length === 0 && (
          <div className="mt-6 rounded-xl border border-gray-100 p-8 text-center">
            <GraduationCap className="mx-auto h-8 w-8 text-gray-300" />
            <p className="mt-2 text-sm text-gray-500">No tutors yet. Add one to give them inbox access.</p>
          </div>
        )}

        {tutors.length > 0 && (
          <div className="mt-6 divide-y divide-gray-100 rounded-xl border border-gray-100">
            {tutors.map((t) => (
              <div key={t.id} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-gray-50">
                <div className="flex min-w-0 items-center gap-3">
                  <div
                    className={cn(
                      'flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                      pastelClassFromString(t.email || ''),
                    )}
                  >
                    {initialsFromName(t.full_name || t.email || 'T')}
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-gray-900">{t.full_name || t.email}</div>
                    <div className="truncate text-xs text-gray-500">{t.email}</div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button variant="ghost" size="sm" className="gap-1.5" onClick={() => setPasswordFor(t)}>
                    <KeyRound className="h-4 w-4" /> Password
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="gap-1.5 text-red-600 hover:text-red-700"
                    onClick={() => setRemoveFor(t)}
                  >
                    <Trash2 className="h-4 w-4" /> Remove
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Add tutor</DialogTitle>
            <DialogDescription>
              They sign in at yrull.com with this email and password. Send them the password yourself.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              addMutation.mutate();
            }}
          >
            <div className="space-y-4">
              <div>
                <label className={label}>Name</label>
                <Input className="mt-1" {...field('name')} placeholder="Tutor's name" required />
              </div>
              <div>
                <label className={label}>Email</label>
                <Input className="mt-1" type="email" {...field('email')} placeholder="tutor@example.com" required />
              </div>
              <div>
                <label className={label}>Password</label>
                <div className="relative mt-1">
                  <Input
                    type={showPassword ? 'text' : 'password'}
                    {...field('password')}
                    placeholder="At least 8 characters"
                    minLength={8}
                    required
                    className="pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-gray-400 hover:text-gray-600"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <Button variant="outline" type="button" onClick={() => setAddOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={addMutation.isPending || !form.name || !form.email || form.password.length < 8}
              >
                {addMutation.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Add tutor
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!passwordFor} onOpenChange={(o) => !o && setPasswordFor(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>New password</DialogTitle>
            <DialogDescription>For {passwordFor?.full_name || passwordFor?.email}.</DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              passwordMutation.mutate();
            }}
          >
            <Input
              type="text"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="At least 8 characters"
              minLength={8}
              required
            />
            <div className="mt-6 flex justify-end gap-2">
              <Button variant="outline" type="button" onClick={() => setPasswordFor(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={passwordMutation.isPending || newPassword.length < 8}>
                {passwordMutation.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!removeFor} onOpenChange={(o) => !o && setRemoveFor(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Remove {removeFor?.full_name || removeFor?.email}?</DialogTitle>
            <DialogDescription>
              Their login is deleted and they lose access straight away. Messages they sent stay in the chats.
            </DialogDescription>
          </DialogHeader>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setRemoveFor(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={removeMutation.isPending}
              onClick={() => removeMutation.mutate(removeFor.id)}
            >
              {removeMutation.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Remove
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
