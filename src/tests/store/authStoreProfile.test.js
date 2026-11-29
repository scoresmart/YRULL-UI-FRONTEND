import { describe, it, expect, vi, beforeEach } from 'vitest';

const getSession = vi.fn();
const getUser = vi.fn();
const selects = [];
let responses = [];

function builder(table) {
  const q = {
    select(cols) {
      selects.push({ table, cols });
      return q;
    },
    eq: () => q,
    in: () => q,
    maybeSingle: () => Promise.resolve(responses.shift()),
    then: (res, rej) => Promise.resolve(responses.shift()).then(res, rej),
  };
  return q;
}

vi.mock('../../lib/env', () => ({ ENV: { USE_MOCK: false } }));
vi.mock('../../lib/supabase', () => ({
  supabase: {
    auth: { getSession: (...a) => getSession(...a), getUser: (...a) => getUser(...a) },
    from: (t) => builder(t),
    rpc: vi.fn(),
  },
}));

const { useAuthStore } = await import('../../store/authStore');

describe('profile load', () => {
  beforeEach(() => {
    selects.length = 0;
    responses = [];
    getSession.mockReset();
    getUser.mockReset();
    useAuthStore.setState({ session: null, profile: null, status: 'loading', workspaces: [] });
  });

  it('uses the stored session id and one embedded request, no getUser round-trip', async () => {
    useAuthStore.setState({ session: { user: { id: 'u1' } } });
    responses = [
      { data: { id: 'u1', workspace_id: 'w1', workspace: { id: 'w1', name: 'WS', slug: 'ws' } }, error: null },
    ];
    const p = await useAuthStore.getState()._loadProfile();
    expect(getUser).not.toHaveBeenCalled();
    expect(selects).toHaveLength(1);
    expect(selects[0].cols).toContain('workspaces!workspace_id');
    expect(p.workspace).toEqual({ id: 'w1', name: 'WS', slug: 'ws' });
  });

  it('falls back to the two-step read when the embed is rejected', async () => {
    getSession.mockResolvedValue({ data: { session: { user: { id: 'u2' } } } });
    responses = [
      { data: null, error: { message: 'Could not find a relationship', code: 'PGRST200' } },
      { data: { id: 'u2', workspace_id: 'w2' }, error: null },
      { data: { id: 'w2', name: 'Two', slug: 'two' }, error: null },
    ];
    const p = await useAuthStore.getState()._loadProfile();
    expect(selects.map((s) => s.table)).toEqual(['profiles', 'profiles', 'workspaces']);
    expect(p.workspace.name).toBe('Two');
  });

  it('keeps the old shape when the profile has no workspace', async () => {
    useAuthStore.setState({ session: { user: { id: 'u3' } } });
    responses = [{ data: { id: 'u3', workspace_id: null, workspace: null }, error: null }];
    // No workspace -> the bootstrap RPC path runs; stub it to "nothing created".
    const { supabase } = await import('../../lib/supabase');
    supabase.rpc.mockResolvedValue({ data: null, error: { message: 'Could not find the function', code: 'PGRST202' } });
    await useAuthStore.getState()._loadProfile();
    const p = useAuthStore.getState().profile;
    expect(p.id).toBe('u3');
    expect('workspace' in p).toBe(false);
  });

  it('loads owned and member workspaces once for concurrent callers', async () => {
    useAuthStore.setState({ session: { user: { id: 'u4' } }, profile: { workspace_id: 'a' } });
    responses = [{ data: [{ id: 'a', name: 'A', slug: 'a' }] }, { data: [] }];
    const [x, y] = await Promise.all([
      useAuthStore.getState().fetchWorkspaces(),
      useAuthStore.getState().fetchWorkspaces(),
    ]);
    expect(x).toEqual([{ id: 'a', name: 'A', slug: 'a' }]);
    expect(y).toBe(x);
    expect(selects.map((s) => s.table)).toEqual(['workspaces', 'workspace_members']);
  });
});
