import { useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { useShallow } from 'zustand/react/shallow';

import { parseRoute } from '@/hooks/route-parser';
import { useLeftView } from '@/hooks/use-left-view';
import { resolveActiveView, type ActiveView } from '@/lib/views/registry';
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
      settingsOpen: s.settingsOpen,
      generalSettingsOpen: s.generalSettingsOpen,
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
        workflowsProjectId: route.workflowsProjectId,
        externalClaudeSessionId: route.externalClaudeSessionId,
        leftView,
      }),
    [flags, route.liveColumns, route.workflowsProjectId, route.externalClaudeSessionId, leftView],
  );
}
