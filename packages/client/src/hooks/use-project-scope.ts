import { useCallback, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { parseRoute } from '@/hooks/route-parser';
import {
  pathForPick,
  pickLeavesOutPage,
  projectsOf,
  scopedViewOf,
  showsScope,
  withProjects,
} from '@/lib/project-scope';
import { buildPath } from '@/lib/url';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';

interface SetScopeOptions {
  /** The query to give the scoped view with the new scope (so one navigation changes both). */
  search?: URLSearchParams;
  /** Add a history entry, so back undoes the pick. */
  push?: boolean;
}

export interface ProjectScope {
  /** The projects the app is narrowed to; none for every project. */
  projectIds: readonly string[];
  /** The one project it is narrowed to, or null when none or several are picked. */
  projectId: string | null;
  /** The location is a scoped view (`/kanban`): its query holds the scope. */
  onScopedView: boolean;
  /**
   * Narrows to some projects, or to every project (none). On a scoped view it
   * rewrites the query (`?projects=a,b`), and replaces the history entry unless
   * `push` is set; the threads and grid views show it in their query the same
   * way. On a page of a project the pick leaves out, it leaves that page
   * (`pathForPick`), as a history entry.
   */
  setProjectIds: (projectIds: readonly string[], options?: SetScopeOptions) => void;
  /** Narrows to one project, or to every project (null). */
  setProjectId: (projectId: string | null, options?: SetScopeOptions) => void;
}

/** The project scope (`lib/project-scope.ts`) of the current location. */
export function useProjectScope(): ProjectScope {
  const { pathname, search, hash } = useLocation();
  const navigate = useNavigate();
  const storedProjectIds = useSidebarProjectStore((s) => s.projectIds);
  const route = useMemo(() => parseRoute(pathname), [pathname]);
  const view = scopedViewOf(route);
  // A scoped view's URL decides; the older path form counts until it is rewritten.
  const urlKey = view ? (route.projectId ?? projectsOf(search).join(',')) : null;
  const projectIds = useMemo(
    () => (urlKey === null ? storedProjectIds : urlKey.split(',').filter((id) => id !== '')),
    [urlKey, storedProjectIds],
  );

  const setProjectIds = useCallback<ProjectScope['setProjectIds']>(
    (next, options) => {
      useSidebarProjectStore.getState().setProjectIds(next);
      if (!view) {
        // A page of a project the pick leaves out would keep showing that
        // project (its thread, its issues, its terminal): leave it.
        if (pickLeavesOutPage(route, next)) {
          const target = pathForPick(pathname, search, next);
          const shown = !target.includes('?') && showsScope(parseRoute(target));
          navigate(buildPath(shown ? target + withProjects('', next) : target));
          return;
        }
        // The threads and grid views show the pick in their URL.
        if (showsScope(route)) {
          navigate(
            { pathname, search: withProjects(search, next), hash },
            { replace: !options?.push },
          );
        }
        return;
      }
      const query = options?.search ? `?${options.search}` : search;
      navigate(
        { pathname: buildPath(view), search: withProjects(query, next), hash },
        { replace: !options?.push },
      );
    },
    [view, route, pathname, search, hash, navigate],
  );
  const setProjectId = useCallback<ProjectScope['setProjectId']>(
    (next, options) => setProjectIds(next ? [next] : [], options),
    [setProjectIds],
  );

  return {
    projectIds,
    projectId: projectIds.length === 1 ? projectIds[0]! : null,
    onScopedView: view !== null,
    setProjectIds,
    setProjectId,
  };
}
