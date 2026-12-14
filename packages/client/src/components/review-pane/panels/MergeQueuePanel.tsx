import { useDockPanelVisible } from '@/components/dockview/panel-visibility';
import { GitHubProjectGate } from '@/components/GitHubProjectGate';
import { MergeQueueTab } from '@/components/MergeQueueTab';

import { useReviewPaneContext } from '../ReviewPaneStateContext';

/**
 * Workbench tool: Merge queue — the repository's GitHub merge queue. It is
 * only ever a dock panel, so its own tab's visibility decides polling.
 */
export function MergeQueuePanel() {
  const ctx = useReviewPaneContext();
  const shown = useDockPanelVisible(true);
  const visible = shown && ctx.reviewPaneOpen;
  return (
    <div className="flex h-full w-full flex-col text-xs">
      <GitHubProjectGate visible={visible}>
        <MergeQueueTab
          projectId={ctx.remoteCheckProjectId ?? ''}
          visible={visible}
          readOnly={ctx.viewerReadOnly}
        />
      </GitHubProjectGate>
    </div>
  );
}
