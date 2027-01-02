import { useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { useShallow } from 'zustand/react/shallow';

import { parseRoute } from '@/hooks/route-parser';
import { useLeftView } from '@/hooks/use-left-view';
import { resolveActiveView, showsNavigator, type ActiveView } from '@/lib/views/registry';
import { useNavigatorStore } from '@/stores/navigator-store';
import { useUIStore } from '@/stores/ui-store';

/**
 * The active view of the window (openspec `composed-views`), resolved from
 * the route, the view flags and the left view. Every part of the shell that
 * asks "which view is this, and is it single or composed" reads this.
 */
export function useActiveView(): ActiveView {
  const { pathname } = useLocation();
  const route = useMemo(() => parseRoute(pathname), [pathname]);
  const leftView = useLeftView();
  const flags = useUIStore(
    useShallow((s) => ({
      analyticsOpen: s.analyticsOpen,
      artifactsOpen: s.artifactsOpen,
      codeToursOpen: s.codeToursOpen,
      testRunnerOpen: s.testRunnerOpen,
      automationInboxOpen: s.automationInboxOpen,
      addProjectOpen: s.addProjectOpen,
      allThreadsOpen: s.allThreadsProjectId != null,
    })),
  );
  return useMemo(
    () =>
      resolveActiveView({
        ...flags,
        liveColumnsOpen: route.liveColumns,
        workflowsOpen: route.workflows,
        pulseOpen: route.pulse,
        externalClaudeSessionId: route.externalClaudeSessionId,
        leftView,
      }),
    [
      flags,
      route.liveColumns,
      route.workflows,
      route.pulse,
      route.externalClaudeSessionId,
      leftView,
    ],
  );
}

/**
 * Whether the left pane is on screen: the active view has one and the user did
 * not hide it (`PaneToggles`, Ctrl+B). The pane stays mounted while it is not,
 * so what it holds asks this before it requests anything.
 */
export function useNavigatorShown(): boolean {
  const activeView = useActiveView();
  const hidden = useNavigatorStore((s) => s.hidden);
  return showsNavigator(activeView) && !hidden;
}
