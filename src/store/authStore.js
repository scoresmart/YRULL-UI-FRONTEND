import { create } from 'zustand';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';
import { ENV } from '../lib/env';

// Mock fixtures are only used with VITE_USE_MOCK=true; load them on demand so
// they stay out of the startup bundle.
const loadMockProfiles = () => import('../lib/mockData').then((m) => m.mockProfiles);

/**
 * The signed-in user's id without a network round-trip. getSession() reads the
 * stored session (refreshing it only when expired); getUser() asks the auth
 * server every time, which put a whole extra request in front of the profile
 * load on every page open. The profile/workspace reads that follow are checked
 * by RLS against the JWT, so a stale local id cannot read someone else's row.
 */
async function currentUserId(stateSession) {
  const fromState = stateSession?.user?.id;
  if (fromState) return fromState;
  const { data } = await supabase.auth.getSession();
  const fromSession = data?.session?.user?.id;
  if (fromSession) return fromSession;
  const { data: userData, error } = await supabase.auth.getUser();
  if (!userData?.user?.id && error) console.warn('No user ID found', error.message ?? '');
  return userData?.user?.id ?? null;
}

// Profile + its workspace in one request (profiles.workspace_id -> workspaces).
// `!workspace_id` names the FK so PostgREST does not confuse it with
// workspaces.owner_id. If the embed is rejected (older schema cache), the
// caller falls back to the two-step read.
const PROFILE_WITH_WORKSPACE = '*, workspace:workspaces!workspace_id(id, name, slug)';

/** PostgREST / supabase-js sometimes returns scalar UUIDs in odd shapes — normalize for truthiness checks. */
function normalizeRpcWorkspaceId(data) {
  if (data == null) return null;
  if (typeof data === 'string' && data.length > 0) return data;
  if (Array.isArray(data) && data.length > 0) return normalizeRpcWorkspaceId(data[0]);
  if (typeof data === 'object') {
    const first = Object.values(data).find((v) => typeof v === 'string' && v.length > 0);
    if (first) return first;
  }
  return null;
}

let _profileInFlight = null;
let _workspacesInFlight = null;

export const useAuthStore = create((set, get) => ({
  session: null,
  profile: null,
  status: 'idle', // idle | loading | authed | guest
  workspaces: [],
  activeWorkspaceId: null,

  hydrate: async () => {
    if (ENV.USE_MOCK) {
      const current = get();
      if (current.status === 'idle') {
        set({ status: 'guest' });
      }
      return;
    }
    set({ status: 'loading' });
    const { data } = await supabase.auth.getSession();
    const session = data?.session ?? null;
    if (!session) {
      set({ session: null, status: 'guest' });
      return;
    }
    // Load the profile (and so workspace_id) before flipping to 'authed', so pages
    // never render with an empty profile — on refresh that flashed the
    // "Connect WhatsApp" card and "Team Member" placeholder for a second.
    set({ session });
    await get().fetchProfile();
    set({ status: 'authed' });
  },

  // On page load hydrate(), the auth listener and authFetch all ask for the
  // profile at once. Run them on one shared request, and retry once: a parallel
  // getUser() can lose Supabase's auth lock, and that failure used to wipe the
  // profile another call had just loaded — the app then rendered with no
  // workspace ("Connect WhatsApp", "Team Member") until a later refetch.
  fetchProfile: () => {
    // Share only during startup; once authed, a refetch after a save must see fresh data.
    if (_profileInFlight && get().status !== 'authed') return _profileInFlight;
    _profileInFlight = (async () => {
      let profile = await get()._loadProfile();
      if (!profile && get().session) profile = await get()._loadProfile();
      return profile;
    })().finally(() => {
      _profileInFlight = null;
    });
    return _profileInFlight;
  },

  _loadProfile: async () => {
    if (ENV.USE_MOCK) {
      const mockProfiles = await loadMockProfiles();
      const profile = mockProfiles.find((p) => p.role === 'user') ?? mockProfiles[0];
      set({ profile });
      return profile;
    }
    try {
      const userId = await currentUserId(get().session);
      if (!userId) {
        // Usually transient (auth lock / network) — leave any loaded profile alone.
        return null;
      }
      let { data: profile, error } = await supabase
        .from('profiles')
        .select(PROFILE_WITH_WORKSPACE)
        .eq('id', userId)
        .maybeSingle();
      const embedded = !error;
      if (error) {
        ({ data: profile, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle());
      }

      if (error) {
        console.error('Error fetching profile:', {
          message: error.message,
          details: error.details,
          hint: error.hint,
          code: error.code,
          userId,
        });
        return null;
      }

      if (!profile) {
        console.warn('Profile not found for user:', userId);
        set({ profile: null });
        return null;
      }

      if (embedded) {
        // The embed returns null when there is no workspace row; keep the old
        // shape (no `workspace` key) in that case.
        if (!profile.workspace) delete profile.workspace;
      } else if (profile.workspace_id) {
        const { data: workspace } = await supabase
          .from('workspaces')
          .select('id, name, slug')
          .eq('id', profile.workspace_id)
          .maybeSingle();
        if (workspace) {
          profile.workspace = workspace;
        }
      }

      set({ profile });

      // OAuth / third-party sign-in: profile row exists (DB trigger) but no workspace — email sign-up creates one in app code.
      if (!ENV.USE_MOCK && !profile.workspace_id) {
        const ensured = await get().ensureDefaultWorkspaceForUser(profile, userId);
        if (ensured) return ensured;
      }

      return profile;
    } catch (err) {
      console.error('Unexpected error in fetchProfile:', err);
      return null;
    }
  },

  /**
   * Create a workspace and attach it to the profile when missing (e.g. Facebook OAuth users).
   */
  ensureDefaultWorkspaceForUser: async (profile, userId) => {
    if (!profile || profile.workspace_id) return null;

    // Prefer DB RPC (SECURITY DEFINER) — bypasses RLS when client inserts are blocked.
    const { data: rpcRaw, error: rpcError } = await supabase.rpc('ensure_workspace_for_current_user');
    const rpcId = normalizeRpcWorkspaceId(rpcRaw);
    const rpcMissing =
      rpcError &&
      (String(rpcError.message || '').includes('Could not find the function') ||
        String(rpcError.message || '').includes('function public.ensure_workspace_for_current_user') ||
        rpcError.code === 'PGRST202');

    if (!rpcError && rpcId) {
      const { data: wsRow } = await supabase.from('workspaces').select('id, name, slug').eq('id', rpcId).maybeSingle();
      const merged = {
        ...profile,
        workspace_id: rpcId,
        workspace: wsRow ?? { id: rpcId, name: profile.full_name || 'Workspace', slug: null },
      };
      set({ profile: merged });
      return merged;
    }

    if (rpcError && !rpcMissing) {
      console.error('ensureDefaultWorkspaceForUser: RPC failed', rpcError);
      toast.error(
        `Could not create workspace (RPC): ${rpcError.message}. Re-run supabase/rpc_ensure_workspace.sql in SQL Editor.`,
        {
          duration: 10000,
          id: 'yrull-ws-rpc',
        },
      );
      return null;
    }

    const email = profile.email || '';
    const localPart = email.split('@')[0] || 'account';
    const workspaceName = profile.full_name?.trim()
      ? `${profile.full_name.trim()}'s workspace`
      : `${localPart}'s workspace`;

    const slug = workspaceName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const { data: workspace, error: wsError } = await supabase
      .from('workspaces')
      .insert({ name: workspaceName, slug: `${slug}-${Date.now()}`, owner_id: userId })
      .select()
      .single();
    if (wsError) {
      console.error('ensureDefaultWorkspaceForUser: workspace insert failed', wsError);
      toast.error(
        `Could not create workspace: ${wsError.message}. Run supabase/rpc_ensure_workspace.sql in Supabase SQL Editor (recommended), or fix RLS with supabase/rls_bootstrap_workspace.sql.`,
        { duration: 10000 },
      );
      return null;
    }

    const { error: upError } = await supabase.from('profiles').update({ workspace_id: workspace.id }).eq('id', userId);
    if (upError) {
      console.error('ensureDefaultWorkspaceForUser: profile update failed', upError);
      toast.error(
        `Could not link workspace to profile: ${upError.message}. Check RLS allows updating your own profile row.`,
        { duration: 9000 },
      );
      return null;
    }

    const merged = {
      ...profile,
      workspace_id: workspace.id,
      workspace: {
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
      },
    };
    set({ profile: merged });
    return merged;
  },

  /**
   * Refetch profile and run workspace bootstrap, then return workspace id for Instagram OAuth.
   * Call this right before linking Instagram so RLS/SQL fixes apply without a full page reload.
   */
  resolveWorkspaceIdForInstagram: async () => {
    if (ENV.USE_MOCK) {
      const mockProfiles = await loadMockProfiles();
      const p = mockProfiles.find((x) => x.workspace_id) ?? mockProfiles[0];
      return p?.workspace_id ?? null;
    }

    // Call RPC before fetchProfile so DB is updated first; avoids stale in-memory profile skipping bootstrap.
    const { data: rpcRaw, error: rpcErr } = await supabase.rpc('ensure_workspace_for_current_user');
    const rpcFirst = normalizeRpcWorkspaceId(rpcRaw);
    if (!rpcErr && rpcFirst) {
      await get().fetchProfile();
      return get().profile?.workspace_id ?? rpcFirst;
    }
    if (rpcErr) {
      const msg = String(rpcErr.message || '');
      const missing =
        msg.includes('Could not find the function') ||
        msg.includes('ensure_workspace_for_current_user') ||
        rpcErr.code === 'PGRST202';
      if (!missing) {
        console.error('resolveWorkspaceIdForInstagram RPC:', rpcErr);
        toast.error(`Workspace setup: ${msg}`, { duration: 12000, id: 'yrull-ws-rpc' });
      }
    }

    const p = await get().fetchProfile();
    const fromState = get().profile;
    return p?.workspace_id ?? p?.workspace?.id ?? fromState?.workspace_id ?? fromState?.workspace?.id ?? null;
  },

  loginWithPassword: async ({ email, password }) => {
    set({ status: 'loading' });
    if (ENV.USE_MOCK) {
      // Simple mock auth: role by email hint
      const isAdmin = String(email).toLowerCase().includes('admin');
      const mockProfiles = await loadMockProfiles();
      const profile =
        mockProfiles.find((p) => p.email.toLowerCase() === String(email).toLowerCase()) ??
        (isAdmin ? mockProfiles.find((p) => p.role === 'admin') : mockProfiles.find((p) => p.role === 'user'));
      set({
        status: 'authed',
        session: { access_token: 'mock', user: { id: profile?.id ?? 'mock_user', email } },
        profile: profile ?? null,
      });
      return { profile };
    }
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      set({ status: 'guest', session: null, profile: null });
      throw error;
    }
    set({ session: data.session, status: 'authed' });
    const profile = await get().fetchProfile();
    return { profile };
  },

  /**
   * Unified Facebook OAuth via Railway backend — requests all 18 Meta scopes in one
   * consent screen (required for Meta App Review / WhatsApp verification).
   * Callback lands on /auth/facebook/callback with a Supabase session in the URL hash.
   */
  loginWithFacebook: async () => {
    if (ENV.USE_MOCK) {
      set({ status: 'guest' });
      throw new Error('Facebook sign-in is not available in mock mode.');
    }
    if (!ENV.API_BASE_URL) {
      set({ status: 'guest' });
      throw new Error('VITE_API_BASE_URL is not set — cannot start Facebook login.');
    }
    set({ status: 'loading' });
    try {
      const { facebookIntegrationApi } = await import('../lib/api');
      const url = await facebookIntegrationApi.startLogin();
      window.location.assign(url);
      return { profile: null };
    } catch (e) {
      set({ status: 'guest' });
      throw e;
    }
  },

  signUp: async ({ email, password, fullName, workspaceName }) => {
    set({ status: 'loading' });
    if (ENV.USE_MOCK) {
      const profile = {
        id: 'mock_new',
        email,
        full_name: fullName,
        role: 'user',
        workspace_id: 'ws_new',
        workspace: { id: 'ws_new', name: workspaceName },
      };
      set({ status: 'authed', session: { access_token: 'mock', user: { id: 'mock_new', email } }, profile });
      return { profile };
    }

    // 1. Create auth user
    const { data: authData, error: authError } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { full_name: fullName } },
    });
    if (authError) {
      set({ status: 'guest' });
      throw authError;
    }

    // If email confirmation is required, no session is returned
    if (!authData.session) {
      set({ status: 'guest' });
      return { needsConfirmation: true };
    }

    // 2. Set session
    set({ session: authData.session, status: 'authed' });

    const userId = authData.user?.id;

    // 3. Create workspace
    const slug = workspaceName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const { data: workspace, error: wsError } = await supabase
      .from('workspaces')
      .insert({ name: workspaceName, slug: `${slug}-${Date.now()}`, owner_id: userId })
      .select()
      .single();
    if (wsError) throw wsError;

    // 4. Link profile to workspace
    await supabase.from('profiles').update({ workspace_id: workspace.id, full_name: fullName }).eq('id', userId);

    // 5. Fetch full profile
    const profile = await get().fetchProfile();
    return { profile, workspace };
  },

  fetchWorkspaces: async () => {
    if (ENV.USE_MOCK) {
      const p = get().profile;
      const ws = p?.workspace ? [p.workspace] : [];
      set({ workspaces: ws, activeWorkspaceId: p?.workspace_id ?? null });
      return ws;
    }
    // The switcher and anything else asking at the same moment share one read.
    if (_workspacesInFlight) return _workspacesInFlight;
    _workspacesInFlight = (async () => {
      try {
        const userId = await currentUserId(get().session);
        if (!userId) return [];
        // Owned and member workspaces are independent reads: run them together.
        const [{ data: ownedWs }, { data: memberRows }] = await Promise.all([
          supabase.from('workspaces').select('id, name, slug').eq('owner_id', userId),
          supabase.from('workspace_members').select('workspace_id').eq('user_id', userId),
        ]);
        const memberWsIds = (memberRows || []).map((r) => r.workspace_id).filter(Boolean);
        let memberWs = [];
        if (memberWsIds.length > 0) {
          const { data } = await supabase.from('workspaces').select('id, name, slug').in('id', memberWsIds);
          memberWs = data || [];
        }
        const map = new Map();
        for (const w of [...(ownedWs || []), ...memberWs]) map.set(w.id, w);
        const all = [...map.values()];
        set({ workspaces: all, activeWorkspaceId: get().profile?.workspace_id ?? null });
        return all;
      } catch (err) {
        console.error('fetchWorkspaces failed:', err);
        return [];
      }
    })().finally(() => {
      _workspacesInFlight = null;
    });
    return _workspacesInFlight;
  },

  setActiveWorkspace: async (workspaceId) => {
    if (ENV.USE_MOCK) {
      const ws = get().workspaces.find((w) => w.id === workspaceId);
      set((s) => ({
        activeWorkspaceId: workspaceId,
        profile: s.profile ? { ...s.profile, workspace_id: workspaceId, workspace: ws ?? s.profile.workspace } : null,
      }));
      return;
    }
    try {
      const userId = get().profile?.id;
      if (!userId) return;
      await supabase.from('profiles').update({ workspace_id: workspaceId }).eq('id', userId);
      set({ activeWorkspaceId: workspaceId });
      await get().fetchProfile();
      // Invalidate all query caches so data refetches for new workspace
      try {
        const { queryClient } = await import('../lib/queryClient');
        queryClient.invalidateQueries();
      } catch {
        /* queryClient may not be ready */
      }
    } catch (err) {
      console.error('setActiveWorkspace failed:', err);
      toast.error('Failed to switch workspace');
    }
  },

  logout: async () => {
    // Flag the sign-out as intentional so SessionExpiredModal doesn't treat it as an expiry.
    set({ loggingOut: true });
    try {
      if (!ENV.USE_MOCK) await supabase.auth.signOut();
    } finally {
      set({ session: null, profile: null, status: 'guest', workspaces: [], activeWorkspaceId: null, loggingOut: false });
    }
    const { useChatStore } = await import('./chatStore');
    useChatStore.getState().reset();
    try {
      const { clearDeviceInboxCache } = await import('../lib/dataHooks');
      clearDeviceInboxCache();
    } catch {
      /* ignore */
    }
    try {
      const { queryClient } = await import('../lib/queryClient');
      queryClient.clear();
    } catch {
      /* ignore */
    }
  },
}));
