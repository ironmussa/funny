import type { DockviewApi } from 'dockview-react';
import { type MutableRefObject, type ReactNode, useEffect, useRef } from 'react';

import { isRightPanelId } from '@/lib/dockview-right-panels';

import { hideDock, showDock } from './dock-visibility';
import type { RightTabSpec } from './types';
import type { LayoutPanelOps } from './use-layout-panel-ops';
import { useRightTabsSync } from './use-right-tabs-sync';

type RightPaneSyncInput = {
  apiRef: MutableRefObject<DockviewApi | null>;
  ops: LayoutPanelOps;
  right: ReactNode | undefined;
  rightTabs: RightTabSpec[] | undefined;
  activeRightTab: string | undefined;
  isTabbedRight: boolean;
  rightPaneOpen: boolean;
};

/** Keeps DockviewLayout's right pane in step with its props: shown or hidden
 *  (never removed: `dock-visibility.ts`), the active tab, and the set of tabs. */
export function useLayoutRightPaneSync({
  apiRef,
  ops,
  right,
  rightTabs,
  activeRightTab,
  isTabbedRight,
  rightPaneOpen,
}: RightPaneSyncInput) {
  const { addRightPanels, syncRightPanels, suppressCloseRef } = ops;

  // Act only when the open flag flips: onReady did the first sync, and
  // `addRightPanels` changes with the `right` content on every render.
  const lastOpenRef = useRef(rightPaneOpen);
  useEffect(() => {
    const api = apiRef.current;
    if (!api || lastOpenRef.current === rightPaneOpen) return;
    lastOpenRef.current = rightPaneOpen;
    if (!rightPaneOpen) hideDock(api, isRightPanelId, suppressCloseRef.current);
    else if (!showDock(api, isRightPanelId)) addRightPanels(api);
  }, [apiRef, rightPaneOpen, addRightPanels, suppressCloseRef]);

  useRightTabsSync({
    apiRef,
    right,
    rightTabs,
    activeRightTab,
    isTabbedRight,
    rightPaneOpen,
    syncRightPanels,
  });
}
