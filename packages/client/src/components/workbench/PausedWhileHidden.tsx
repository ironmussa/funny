import { Activity, type ReactNode, useContext, useState } from 'react';

import { useDockPanelVisible } from '@/components/dockview/panel-visibility';
import { ReviewPaneContext } from '@/components/review-pane/review-pane-context';

/**
 * A workbench tool that stops while its tab is behind another one. Dockview
 * keeps every tab mounted, so a hidden list was drawn again each time the open
 * thread changed, inside the click that changed it.
 *
 * `<Activity>` ends the hidden tool's effects, and with them its polls and its
 * store subscriptions, and keeps its state and DOM. A context still reaches it,
 * so it keeps the review state it was last shown with and gets the current one
 * when it is shown again. Its effects then run again: only for a tool whose
 * effects can (`PAUSED_TOOLS` in `tool-components.tsx`).
 */
export function PausedWhileHidden({ children }: { children: ReactNode }) {
  const shown = useDockPanelVisible(true);
  const review = useContext(ReviewPaneContext);
  const [lastShown, setLastShown] = useState(review);
  if (shown && lastShown !== review) setLastShown(review);
  return (
    <Activity mode={shown ? 'visible' : 'hidden'}>
      <ReviewPaneContext.Provider value={shown ? review : lastShown}>
        {children}
      </ReviewPaneContext.Provider>
    </Activity>
  );
}
