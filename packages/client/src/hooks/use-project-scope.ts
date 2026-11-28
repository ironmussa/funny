import { useCallback, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { parseRoute } from '@/hooks/route-parser';
import {
  legacyProjectOf,
  scopedViewOf,
  scopedViewPath,
  withoutLegacyProject,
} from '@/lib/project-scope';
import { buildPath } from '@/lib/url';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';

export interface ProjectScope {
  /** The project the app is narrowed to, or null for every project. */
  projectId: string | null;
  /** The location is a scoped view (`/kanban`, `/projects/<id>/kanban`): its path holds the scope. */
  onScopedView: boolean;
  /**
   * Narrows to a project, or to every project (null). On a scoped view it
   * moves to that project's path (`/projects/<id>/kanban`), with `search` as
   * its query when given (so one navigation changes both), and replaces the
   * history entry unless `push` is set.
   */
  setProjectId: (
    projectId: string | null,
    options?: { search?: URLSearchParams; push?: boolean },
  ) => void;
}

/** The project scope (`lib/project-scope.ts`) of the current location. */
export function useProjectScope(): ProjectScope {
  const { pathname, search, hash } = useLocation();
  const navigate = useNavigate();
  const storedProjectId = useSidebarProjectStore((s) => s.projectId);
  const route = useMemo(() => parseRoute(pathname), [pathname]);
  const view = scopedViewOf(route);
  // A scoped view's path decides; an old `?project=` link counts until it is rewritten.
  const projectId = view ? (route.projectId ?? legacyProjectOf(search)) : storedProjectId;

  const setProjectId = useCallback<ProjectScope['setProjectId']>(
    (next, options) => {
      useSidebarProjectStore.getState().setProjectId(next);
      if (!view) return;
      const query = options?.search ? `?${options.search}` : search;
      navigate(
        {
          pathname: buildPath(scopedViewPath(view, next)),
          search: withoutLegacyProject(query),
          hash,
        },
        { replace: !options?.push },
      );
    },
    [view, search, hash, navigate],
  );

  return { projectId, onScopedView: view !== null, setProjectId };
}
