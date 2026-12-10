import type { ProfileResponse } from '@funny/shared/contracts/profile';

import { loadProfile } from '@/data/profile/queries';
import { useAuthStore } from '@/stores/auth-store';
import { useProjectStore } from '@/stores/project-store';

import { clientComposition } from './client-composition';

/**
 * Start the session check from the entry module, before the App chunk graph
 * is requested, and the profile and project list as soon as it answers.
 *
 * Over HTTP/1.1 the browser keeps six connections per origin: once App's
 * chunks are in flight, a request issued from a React effect waits behind
 * them (the session took over a second on a reload). The requests below go
 * through the same cached loaders AuthGate and App use (`loadProfile` on the
 * session's QueryClient, the de-duplicated `loadProjects`), so nothing is
 * fetched twice. The subscriber runs inside the auth store's `set()`, after
 * `bindDataLayerToSession` swapped in the user's data layer, so the cache
 * the requests land in is the one the app reads.
 */
export interface SessionDataPrefetchDeps {
  loadProfile: () => Promise<ProfileResponse>;
  loadProjects: () => Promise<void>;
  setupCompleted: () => boolean;
}

const defaultDeps: SessionDataPrefetchDeps = {
  loadProfile: () => loadProfile(),
  loadProjects: () => useProjectStore.getState().loadProjects(),
  setupCompleted: () => clientComposition.platform.storage.read('funny:setupCompleted') === 'true',
};

export function startSessionDataPrefetch(deps: SessionDataPrefetchDeps = defaultDeps): void {
  const unsubscribe = useAuthStore.subscribe((state) => {
    if (state.isLoading) return;
    unsubscribe();
    if (!state.isAuthenticated) return;
    // AuthGate retries a failed profile itself; this one only warms the cache.
    deps.loadProfile().catch(() => undefined);
    // Same gate as AuthGate: the project list is only needed past setup.
    if (deps.setupCompleted()) void deps.loadProjects();
  });
  void useAuthStore.getState().initialize();
}
