import { useCallback } from 'react';

import { isRightPanelId } from '@/lib/dockview-right-panels';
import { cn } from '@/lib/utils';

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
