import { factoryIssuePath } from '@/components/factory-board/use-selected-factory-run';
import { openTool } from '@/components/workbench/workbench-controller';
import { refreshRepoAutomations } from '@/data/automations/repository';
import type { ActivityTarget } from '@/lib/activity-target';
import { gridThreadPath } from '@/lib/grid-url';
import { scopedViewPath } from '@/lib/project-scope';
import { buildPath } from '@/lib/url';
import { useFactoryViewStore } from '@/stores/factory-view-store';
import { openGitHubItem } from '@/stores/github-item-viewer-store';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';
import { useUIStore } from '@/stores/ui-store';

/** Opens what an activity's row is about (`lib/activity-target.ts`). It changes nothing there. */
export function openActivityTarget(target: ActivityTarget, navigate: (path: string) => void): void {
  // The factory view keeps the projects the user picked.
  const openFactory = (view = '/factory') =>
    navigate(buildPath(scopedViewPath(view, useSidebarProjectStore.getState().projectIds)));
  switch (target.to) {
    case 'thread':
      navigate(buildPath(gridThreadPath(target.threadId)));
      if (target.tool) openTool(target.tool);
      return;
    case 'project':
      navigate(buildPath(`/projects/${target.projectId}`));
      if (target.tool) openTool(target.tool);
      return;
    case 'factorySettings':
      useUIStore.getState().openProjectSettings(target.projectId, 'factory');
      return;
    case 'automation':
      // The list may have been read before the change this activity tells of.
      refreshRepoAutomations();
      useUIStore.getState().openAutomationSettings(target.projectId, {
        id: target.automationId,
        review: target.review,
      });
      return;
    case 'pr':
    case 'issue':
      openGitHubItem({ kind: target.to, projectId: target.projectId, number: target.number });
      return;
    case 'factoryRun':
      openFactory(factoryIssuePath(target.projectId, target.issueNumber));
      return;
    case 'factory':
      openFactory();
      return;
    case 'lanes':
      openFactory();
      useFactoryViewStore.getState().setLanesOpen(true);
  }
}
