import type { IDockviewPanelHeaderProps } from 'dockview-react';
import { useCallback } from 'react';

import { isRightPanelId } from '@/lib/dockview-right-panels';
import { cn } from '@/lib/utils';

import { isSideDockId, PANEL_BROWSER } from './layout-ids';

/** The docks on the right of the center: the right pane and the side docks share one surface. */
const isRightSideDock = (id: string) =>
  isRightPanelId(id) || isSideDockId(id) || id === PANEL_BROWSER;

/** Empty DOM host a dockview panel renders; the panel's React subtree is
 *  portaled into it by the layout. */
export function PanelHost({
  id,
  onMount,
}: {
  id: string;
  onMount: (id: string, el: HTMLElement | null) => void;
}) {
  const ref = useCallback((el: HTMLDivElement | null) => onMount(id, el), [id, onMount]);
  // The right pane and the side docks paint one surface (`.right-panel-surface`, set per theme).
  return (
    <div
      ref={ref}
      className={cn(
        'h-full w-full overflow-hidden',
        isRightSideDock(id) && 'right-panel-surface bg-background',
      )}
    />
  );
}

/** Tab renderer for right-pane tabs — title only, no close button. */
export function RightTabHeader(props: IDockviewPanelHeaderProps) {
  return (
    <div className="dv-funny-right-tab text-compact flex h-full items-center px-2.5 font-medium">
      {props.api.title}
    </div>
  );
}
