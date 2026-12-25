import { useCallback } from 'react';

import { isRightPanelId } from '@/lib/dockview-right-panels';
import { cn } from '@/lib/utils';

import { PANEL_LEFT } from './layout-ids';

/** The workbench's tool tabs paint one surface beside the center. */
const isRightSideDock = (id: string) => isRightPanelId(id);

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
  // The workbench paints one surface (`.right-panel-surface`, set per theme).
  // The left pane draws its rule on the edge that faces the center; the
  // workbench's own is on its group (globals.css).
  return (
    <div
      ref={ref}
      className={cn(
        'h-full w-full overflow-clip',
        id === PANEL_LEFT && 'border-border border-r',
        isRightSideDock(id) && 'right-panel-surface bg-background',
      )}
    />
  );
}
