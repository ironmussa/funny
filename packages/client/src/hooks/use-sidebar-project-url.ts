import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { useProjects } from '@/data/projects/hooks';
import { parseRoute } from '@/hooks/route-parser';
import { decideProjectScopeSync } from '@/lib/project-scope';
import { useProjectStore } from '@/stores/project-store';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';

/**
 * Keeps the URL and the remembered project scope in step after every
 * navigation, and rewrites old `?project=<id>` links to the path form. The
 * rules are `decideProjectScopeSync` (`lib/project-scope.ts`).
 */
export function useSidebarProjectUrlSync() {
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  const projects = useProjects();
  const projectsInitialized = useProjectStore((s) => s.initialized);
  const previousPathProjectId = useRef<string | null>(null);

  useEffect(() => {
    const store = useSidebarProjectStore.getState();
    const route = parseRoute(pathname);
    const decision = decideProjectScopeSync({
      route,
      search,
      previousPathProjectId: previousPathProjectId.current,
      storedProjectId: store.projectId,
      knownProjectIds: projectsInitialized ? new Set(projects.map((p) => p.id)) : null,
    });
    // Before the projects load nothing was decided: the next run sees the same "previous".
    if (projectsInitialized) previousPathProjectId.current = route.projectId;
    if (decision.storedProjectId !== undefined && decision.storedProjectId !== store.projectId) {
      store.setProjectId(decision.storedProjectId);
    }
    if (decision.redirect) {
      const { path } = decision.redirect;
      const prefix = route.orgSlug ? `/${route.orgSlug}` : '';
      navigate(
        {
          pathname: path === null ? pathname : prefix + path,
          search: decision.redirect.search,
          hash,
        },
        { replace: true, state },
      );
    }
  }, [pathname, search, hash, state, navigate, projects, projectsInitialized]);
}
