import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { parseRoute } from '@/hooks/route-parser';
import { useOrgAutoSwitch } from '@/hooks/use-org-auto-switch';
import { gridThreadOf } from '@/lib/grid-url';
import { setThreadRoute } from '@/lib/thread-focus';
import { setAppNavigate } from '@/stores/thread-store';

export type MobileView =
  | { screen: 'projects' }
  | { screen: 'addProject' }
  | { screen: 'preferences' }
  | { screen: 'threads' | 'search' | 'settings' | 'newThread'; projectId: string }
  | { screen: 'chat'; projectId: string; threadId: string; from: 'threads' | 'search' };

type ParsedRoute = ReturnType<typeof parseRoute>;

const PROJECT_SCREENS = ['search', 'settings', 'newThread'] as const;

/** The screen a project's URL shows: a settings page, the one `?view=` names, or its threads. */
function projectScreen(parsed: ParsedRoute, viewParam: string | null) {
  if (parsed.settingsPage) return 'settings';
  return PROJECT_SCREENS.find((screen) => screen === viewParam) ?? 'threads';
}

/** The screen a URL shows. */
function viewOfRoute(parsed: ParsedRoute, params: URLSearchParams): MobileView {
  const { projectId, threadId } = parsed;
  if (parsed.addProject) return { screen: 'addProject' };
  if (parsed.preferencesPage) return { screen: 'preferences' };
  if (threadId) {
    const from = params.get('from') === 'search' ? 'search' : 'threads';
    return { screen: 'chat', projectId: projectId ?? '', threadId, from };
  }
  if (projectId) return { projectId, screen: projectScreen(parsed, params.get('view')) };
  return { screen: params.get('view') === 'preferences' ? 'preferences' : 'projects' };
}

function chatPath({ projectId, threadId }: { projectId: string; threadId: string }): string {
  return projectId ? `/projects/${projectId}/threads/${threadId}` : `/scratch/${threadId}`;
}

/** The query of a screen's URL. Search and the result opened from it keep the search itself. */
function queryOf(view: MobileView, params: URLSearchParams): string {
  const fromSearch = view.screen === 'chat' && view.from === 'search';
  const query = new URLSearchParams();
  if (fromSearch) query.set('from', 'search');
  else if (view.screen !== 'chat') query.set('view', view.screen);
  if (fromSearch || view.screen === 'search') {
    for (const key of ['q', 'case']) {
      const value = params.get(key);
      if (value) query.set(key, value);
    }
  }
  const text = query.toString();
  return text && `?${text}`;
}

/** The URL of a screen, without the organization. `params` is the current query. */
function routeOfView(view: MobileView, params: URLSearchParams): string {
  switch (view.screen) {
    case 'projects':
      return '/';
    case 'addProject':
      return '/new';
    case 'preferences':
      return `/${queryOf(view, params)}`;
    case 'threads':
      return `/projects/${view.projectId}`;
    case 'chat':
      return `${chatPath(view)}${queryOf(view, params)}`;
    default:
      return `/projects/${view.projectId}${queryOf(view, params)}`;
  }
}

/** The URL is the source of truth, including on reload and browser history traversal. */
export function useMobileNavigation(ready: boolean) {
  const location = useLocation();
  const navigate = useNavigate();
  const route = parseRoute(location.pathname);
  // There is no grid on a phone: a grid link (`/threads?thread=<id>`, what a
  // notification opens) shows its thread's chat.
  const gridThreadId = route.liveColumns ? gridThreadOf(location.search) : null;
  const parsed = gridThreadId ? { ...route, threadId: gridThreadId, liveColumns: false } : route;
  const params = new URLSearchParams(location.search);
  const view = viewOfRoute(parsed, params);

  setThreadRoute({ threadId: parsed.threadId, grid: parsed.liveColumns });
  useOrgAutoSwitch(ready, parsed.orgSlug);
  useEffect(() => {
    setAppNavigate(navigate);
  }, [navigate]);

  function setView(next: MobileView, replace = false) {
    const prefix = parsed.orgSlug ? `/${parsed.orgSlug}` : '';
    navigate(`${prefix}${routeOfView(next, params)}`, { replace });
  }

  function setSearchParam(key: string, value: string) {
    const next = new URLSearchParams(location.search);
    if (value) next.set(key, value);
    else next.delete(key);
    navigate({ pathname: location.pathname, search: next.toString() }, { replace: true });
  }

  return {
    view,
    setView,
    searchQuery: params.get('q') ?? '',
    setSearchQuery: (value: string) => setSearchParam('q', value),
    searchCaseSensitive: params.get('case') === '1',
    setSearchCaseSensitive: (value: boolean) => setSearchParam('case', value ? '1' : ''),
  };
}
