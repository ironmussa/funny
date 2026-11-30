import type { DockviewApi } from 'dockview-react';
import { type MutableRefObject, type ReactNode, useEffect } from 'react';

import { rightPanelId } from './layout-ids';
import type { RightTabSpec } from './types';

type RightTabsSyncInput = {
  apiRef: MutableRefObject<DockviewApi | null>;
  right: ReactNode | undefined;
  rightTabs: RightTabSpec[] | undefined;
  activeRightTab: string | undefined;
  isTabbedRight: boolean;
  rightPaneOpen: boolean;
  syncRightPanels: (api: DockviewApi) => void;
};

/** Activates the requested right tab, and adds or closes the right panels
 *  whose set changed (one by one, in place: never a rebuild). */
export function useRightTabsSync({
  apiRef,
  right,
  rightTabs,
  activeRightTab,
  isTabbedRight,
  rightPaneOpen,
  syncRightPanels,
}: RightTabsSyncInput) {
  useEffect(() => {
    if (!isTabbedRight || !activeRightTab) return;
    const api = apiRef.current;
    if (!api) return;
    const panel = api.getPanel(rightPanelId(activeRightTab));
    if (panel && !panel.api.isActive) panel.api.setActive();
  }, [activeRightTab, apiRef, isTabbedRight]);

  const rightTabsSig = (rightTabs ?? []).map((t) => t.id).join(',');
  const hasSingle = right !== undefined;
  useEffect(() => {
    const api = apiRef.current;
    if (api && rightPaneOpen) syncRightPanels(api);
  }, [rightTabsSig, hasSingle, rightPaneOpen, apiRef, syncRightPanels]);
}
