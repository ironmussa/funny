import { useDockPanelVisible } from '@/components/dockview/panel-visibility';
import { WorktreeSettings } from '@/components/WorktreeSettings';

import { useReviewPaneContext } from '../ReviewPaneStateContext';

export function WorktreesPanel() {
  const { remoteCheckProjectId, viewerReadOnly, basePath } = useReviewPaneContext();
  // Loads only once its tab is shown (openspec `unified-tool-workbench`).
  const visible = useDockPanelVisible(true);
  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <WorktreeSettings
        key={remoteCheckProjectId ?? ''}
        projectId={remoteCheckProjectId ?? ''}
        readOnly={viewerReadOnly}
        activePath={basePath}
        visible={visible}
      />
    </div>
  );
}
