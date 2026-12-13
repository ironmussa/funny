import { useEffect, useRef } from 'react';

import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useWorkbenchStore } from '@/stores/workbench-store';

import { closeTool, openTool, toolPanelId } from './workbench-controller';

const BROWSER_TAB = toolPanelId('browser');

/**
 * The thread's browser is one workbench tab (openspec `unified-tool-workbench`):
 * the tab is shown while the browser panel is open, the state that attaches
 * or lets go of the thread's agent-shared session (`browser-panel-store`).
 * Whichever side changed, the other follows: closing the tab closes the panel
 * (and detaches its session), and the agent or a thread row opening the panel
 * opens the tab. A tab restored with the saved layout opens the panel, which
 * attaches the thread's session if it has one.
 */
export function useBrowserTabSync(): void {
  const enabled = useWorkbenchStore((s) => s.enabled);
  const panelOpen = useBrowserPanelStore((s) => s.open);
  const tabOpen = useWorkbenchStore((s) => s.openPanelIds.includes(BROWSER_TAB));
  const last = useRef({ panelOpen, tabOpen });

  useEffect(() => {
    const was = last.current;
    last.current = { panelOpen, tabOpen };
    if (!enabled || panelOpen === tabOpen) return;
    if (was.tabOpen !== tabOpen) {
      const panel = useBrowserPanelStore.getState();
      if (tabOpen) panel.togglePanel();
      else panel.closePanel();
      return;
    }
    if (panelOpen) openTool('browser');
    else closeTool('browser');
  }, [enabled, panelOpen, tabOpen]);
}
