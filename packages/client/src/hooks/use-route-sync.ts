import { useEffect, useMemo, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { setGridRoute } from '@/lib/grid-route';
import { useProjectStore } from '@/stores/project-store';
import { setUrlThreadId } from '@/stores/thread-store';

import { isSettingsRoute, parseRoute, type ParsedRoute } from './route-parser';
import { useOrgAutoSwitch } from './use-org-auto-switch';
import { useThreadProjectSync } from './use-thread-project-sync';
import { useViewRouteSync } from './use-view-route-sync';

const LAST_ROUTE_KEY = 'funny_last_route';

function isAnyRouteActive(parsed: ParsedRoute): boolean {
  return Boolean(
    parsed.projectId ||
    parsed.threadId ||
    parsed.settingsPage ||
    parsed.preferencesPage ||
    parsed.globalSearch ||
    parsed.inbox ||
    parsed.analytics ||
    parsed.artifacts ||
    parsed.workflowsProjectId ||
    parsed.liveColumns ||
    parsed.factory ||
    parsed.kanban ||
    parsed.addProject ||
    parsed.externalClaudeSessionId,
  );
}

function readLastRoute(): string | null {
  try {
    const lastRoute = localStorage.getItem(LAST_ROUTE_KEY);
    return lastRoute && lastRoute.startsWith('/') ? lastRoute : null;
  } catch {
    return null;
  }
}

function restoreLastRoute(navigate: (path: string, opts: { replace: boolean }) => void) {
  const lastRoute = readLastRoute();
  if (lastRoute) navigate(lastRoute, { replace: true });
}

function persistCurrentRoute(pathname: string) {
  try {
    localStorage.setItem(LAST_ROUTE_KEY, pathname);
  } catch {}
}

/**
 * Forget the saved route when it is `pathname`, so a route that no longer loads
 * (a deleted thread) is not restored on the next visit to the root path.
 */
export function forgetLastRoute(pathname: string) {
  try {
    if (localStorage.getItem(LAST_ROUTE_KEY) === pathname) localStorage.removeItem(LAST_ROUTE_KEY);
  } catch {}
}

export function useRouteSync() {
  const location = useLocation();
  const navigate = useNavigate();
  const initialized = useProjectStore((s) => s.initialized);
  const restoredRef = useRef(false);
  const prevNonSettingsPathRef = useRef<string | null>(null);

  const parsed = useMemo(() => parseRoute(location.pathname), [location.pathname]);

  // Mirror the URL's thread id into the store layer synchronously, every render,
  // so non-React store code — WS routing, refresh, eviction — reads the active
  // thread straight from the route. This is what makes the old invariant guard
  // unnecessary: nothing has to reconcile selectedThreadId/activeThread back to
  // the URL, because consumers read the URL directly.
  setUrlThreadId(parsed.threadId);
  setGridRoute(parsed.liveColumns);

  // Cold-load: restore the last visited route at root path
  useEffect(() => {
    if (!initialized) return;
    if (restoredRef.current) return;
    restoredRef.current = true;
    // A settings URL opened cold opens the dialog over the last visited page.
    if (isSettingsRoute(parsed) && prevNonSettingsPathRef.current === null) {
      prevNonSettingsPathRef.current = readLastRoute();
    }
    if (isAnyRouteActive(parsed)) return;
    restoreLastRoute(navigate);
  }, [initialized, parsed, navigate]);

  // Persist the current route while viewing a thread or project
  useEffect(() => {
    if (!initialized) return;
    if (!parsed.threadId && !parsed.projectId) return;
    persistCurrentRoute(location.pathname);
  }, [initialized, parsed.threadId, parsed.projectId, location.pathname]);

  // Track the last non-settings path: an old settings URL opens the settings
  // dialog over it.
  useEffect(() => {
    if (isSettingsRoute(parsed)) return;
    prevNonSettingsPathRef.current = location.pathname;
  }, [parsed, location.pathname]);

  useOrgAutoSwitch(initialized, parsed.orgSlug);
  useViewRouteSync(initialized, parsed, prevNonSettingsPathRef);
  useThreadProjectSync(initialized, parsed);

  // NOTE: the old invariant guard (a debounced store subscriber that re-selected
  // the URL's thread whenever activeThread/selectedThreadId diverged) lived here.
  // It's gone: WS routing/refresh and the display now read the URL directly via
  // getUrlThreadId(), so a transient or external divergence of the store pointers
  // can't drop messages or stale the pane — there is nothing left to reconcile.
}
