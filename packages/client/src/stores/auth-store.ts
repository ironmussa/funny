import type { SafeUser, UserRole } from '@funny/shared';
import { retryAsync } from '@funny/shared/async';
import { create } from 'zustand';

import { activeOrganizationIdFromSession } from '@/lib/active-organization';
import { onUnauthorized } from '@/lib/api/auth-events';
import { authClient } from '@/lib/auth-client';
import { createClientLogger } from '@/lib/client-logger';
import { clearUserClientState, reloadAfterLogout } from '@/lib/logout-cleanup';
import { setActiveOrgSlug } from '@/lib/url-state';
import { dropWebPushSubscription } from '@/lib/web-push';

const log = createClientLogger('auth-store');

/** Work that needs the session and must finish before a sign-out clears storage. */
const beforeSignOut = new Set<() => Promise<void>>();

/**
 * Run `hook` on every real sign-out, before the session ends and the browser's
 * storage is cleared (e.g. saving the interface state, `ui-state-sync.ts`).
 * Registered from the entry module, so this store imports none of its users.
 */
export function onBeforeSignOut(hook: () => Promise<void>): () => void {
  beforeSignOut.add(hook);
  return () => beforeSignOut.delete(hook);
}

/**
 * Bumped by every login and logout. A session check that started before one
 * of them is out of date when it resolves: it must not overwrite the identity
 * the login or logout just set (a page-load check that resolved after a quick
 * login put the user back on the login screen).
 */
let identityGeneration = 0;

interface AuthState {
  user: SafeUser | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  /** Active organization info (set by OrgSwitcher) */
  activeOrgId: string | null;
  activeOrgName: string | null;
  activeOrgSlug: string | null;

  /** Check Better Auth session */
  initialize: () => Promise<void>;
  /** Login with username + password */
  login: (username: string, password: string) => Promise<void>;
  /** Logout */
  logout: () => Promise<void>;
  /** Set active organization */
  setActiveOrg: (id: string | null, name: string | null, slug?: string | null) => void;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  isAuthenticated: false,
  isLoading: true,
  activeOrgId: null,
  activeOrgName: null,
  activeOrgSlug: null,

  initialize: async () => {
    set({ isLoading: true });
    const generation = identityGeneration;
    const superseded = () => {
      if (generation === identityGeneration) return false;
      set({ isLoading: false });
      return true;
    };

    try {
      const session = await authClient.getSession();
      if (superseded()) return;
      if (session.data?.user) {
        const u = session.data.user;

        // Restore active org BEFORE setting isLoading=false so that
        // loadProjects() (which fires when App mounts) uses the correct
        // org context.  Without this, a page refresh loads personal
        // projects first and the OrgSwitcher restores the org too late.
        let activeOrgId: string | null = activeOrganizationIdFromSession(session.data);
        let activeOrgName: string | null = null;
        let activeOrgSlug: string | null = null;
        if (activeOrgId) {
          try {
            const orgList = await authClient.organization.list();
            const orgInfo = orgList.data?.find((o: any) => o.id === activeOrgId);
            if (orgInfo) {
              activeOrgName = orgInfo.name;
              activeOrgSlug = orgInfo.slug;
            }
          } catch {
            // Org list failed — keep id, continue without name/slug
          }
        }

        if (superseded()) return;
        set({
          isAuthenticated: true,
          isLoading: false,
          activeOrgId,
          activeOrgName,
          activeOrgSlug,
          user: {
            id: u.id,
            username: u.username || u.name || 'user',
            displayName: u.name || u.username || 'User',
            // SAFETY: Better Auth's admin plugin (server lib/auth.ts, default options) only
            // assigns 'user' (defaultRole) or 'admin', which is exactly UserRole.
            role: (u.role || 'user') as UserRole,
          },
        });
        setActiveOrgSlug(activeOrgSlug);
      } else {
        set({ isAuthenticated: false, isLoading: false, user: null });
        setActiveOrgSlug(null);
      }
    } catch (err) {
      if (superseded()) return;
      log.error('initialization error', {
        error: err instanceof Error ? err.message : String(err),
      });
      // Not authenticated means no user: the two never disagree.
      set({ isAuthenticated: false, isLoading: false, user: null });
    }
  },

  login: async (username: string, password: string) => {
    identityGeneration++;
    const result = await authClient.signIn.username({
      username,
      password,
    });

    if (result.error) {
      throw new Error(result.error.message || 'Login failed');
    }

    // Confirm the session cookie is visible to the client (same check as /api/profile).
    const pending = new Error('Session not visible yet');
    const session = await retryAsync(
      async () => {
        const current = await authClient.getSession();
        if (!current.data?.user) throw pending;
        return current;
      },
      { times: 10, delayMs: () => 80, while: (error) => error === pending },
    ).catch((error) => {
      if (error === pending) return null;
      throw error;
    });

    const u = session?.data?.user;
    if (!u) {
      throw new Error(
        'Session was not stored in the browser. Use BETTER_AUTH_BASE_URL with the same origin you open in the address bar (e.g. http://localhost:5173 with Vite), add that origin to CORS_ORIGIN, and avoid https:// in BASE_URL when using http:// locally.',
      );
    }

    set({
      isAuthenticated: true,
      user: {
        id: u.id,
        username: u.username || u.name || 'user',
        displayName: u.name || u.username || 'User',
        // SAFETY: Better Auth's admin plugin (server lib/auth.ts, default options) only
        // assigns 'user' (defaultRole) or 'admin', which is exactly UserRole.
        role: (u.role || 'user') as UserRole,
      },
    });
  },

  logout: async () => {
    // Only a real sign-out clears and reloads: a 401 on the login page also
    // ends here, and reloading then would loop.
    const { user, isAuthenticated } = get();
    const wasSignedIn = user !== null || isAuthenticated;
    identityGeneration++;
    // Before signing out: the server side of the unsubscribe needs the session.
    if (wasSignedIn) await dropWebPushSubscription().catch(() => {});
    if (wasSignedIn) {
      await Promise.all([...beforeSignOut].map((hook) => hook().catch(() => {})));
    }
    try {
      await authClient.signOut();
    } catch {
      // Ignore errors
    }
    set({
      isAuthenticated: false,
      user: null,
      activeOrgId: null,
      activeOrgName: null,
      activeOrgSlug: null,
    });
    setActiveOrgSlug(null);
    if (!wasSignedIn) return;
    // The next user of this tab must not see the previous user's state (#183).
    try {
      clearUserClientState(localStorage);
    } catch (err) {
      log.error('could not clear stored state on logout', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    reloadAfterLogout();
  },

  setActiveOrg: (id, name, slug) => {
    set({ activeOrgId: id, activeOrgName: name, activeOrgSlug: slug ?? null });
    setActiveOrgSlug(slug ?? null);
  },
}));

// Verify session on 401 and log out only if it's truly invalid.
// Multiple requests fire concurrently after login; a transient 401
// (e.g. cookie-cache race in Better Auth + PostgreSQL) must not
// trigger logout while the session is still valid.
onUnauthorized(async () => {
  try {
    const session = await authClient.getSession();
    if (!session.data?.user) {
      useAuthStore.getState().logout();
    }
  } catch {
    // Session check failed — don't logout on transient errors
  }
});
