import type { AddPanelPositionOptions, DockviewApi, IDockviewPanel } from 'dockview-react';

import {
  rememberDockPlacements,
  rememberedDockPosition,
} from '@/components/dockview/dock-placement';
import { PANEL_CENTER, isBottomPanelId } from '@/components/dockview/layout-ids';
import type { ToolId } from '@/lib/tool-panels/registry';

import { type WorkbenchDock, isRightWorkbenchPanelId, toolOfPanelId } from './workbench-controller';
import { TOOL_TAB_COMPONENT } from './WorkbenchToolTab';

/** The Dockview component every tool tab renders (a host the layout portals the tool into). */
export const TOOL_PANEL_COMPONENT = 'tool';

interface ToolPanelParams {
  hostId: string;
  /** Absent for a New tab (the launcher). */
  toolId?: ToolId;
  instanceId?: string;
}

interface DockviewWorkbenchDockOptions {
  title: (toolId: ToolId) => string;
  /** The title of a New tab (the launcher). */
  newTabTitle: () => string;
  /** The right area's width when it opens with no tool in it. */
  rightWidth: () => number;
}

const isBottomTool = (panelId: string) =>
  isBottomPanelId(panelId) || toolOfPanelId(panelId)?.toolId === 'terminal';

const isWorkbenchRightPanel = (panel: IDockviewPanel) =>
  isRightWorkbenchPanelId(panel.id) || panel.params?.workbench === true;

/** A tab already in the area, to add the next one beside it. */
function anchorIn(api: DockviewApi, area: 'right' | 'bottom'): string | undefined {
  return api.panels.find((p) =>
    area === 'bottom'
      ? isBottomTool(p.id) && p.params?.workbench !== true
      : isWorkbenchRightPanel(p),
  )?.id;
}

/** The grid groups holding a right workbench tab (floating and popped-out ones stay as they are). */
function rightGroups(api: DockviewApi) {
  return api.groups.filter(
    (group) =>
      group.api.location.type === 'grid' && group.panels.some((p) => isWorkbenchRightPanel(p)),
  );
}

/** Where a new tool tab goes, and whether it is the first of its area (it sets the width). */
interface ToolPanelPlacement {
  position: AddPanelPositionOptions;
  first: boolean;
}

function positionFor(
  api: DockviewApi,
  id: string,
  area: 'right' | 'bottom',
  replace: string | undefined,
): ToolPanelPlacement {
  if (replace && api.getPanel(replace)) {
    return { position: { direction: 'within', referencePanel: replace }, first: false };
  }
  const remembered = rememberedDockPosition(api, id);
  if (remembered) return { position: remembered, first: false };
  const anchor = anchorIn(api, area);
  if (anchor) return { position: { direction: 'within', referencePanel: anchor }, first: false };
  return area === 'bottom'
    ? { position: { direction: 'below', referencePanel: PANEL_CENTER }, first: true }
    : { position: { direction: 'right' }, first: true };
}

/**
 * The workbench controller's dock over a Dockview API (openspec
 * `unified-tool-workbench`): tool tabs are ordinary Dockview panels with a
 * tab, a close button, drag, split, float and popout.
 */
export function createDockviewWorkbenchDock(
  api: DockviewApi,
  { title, newTabTitle, rightWidth }: DockviewWorkbenchDockOptions,
): WorkbenchDock {
  return {
    panels: () => {
      const active = api.activePanel?.id;
      return api.panels.map((p) => ({ id: p.id, active: p.id === active }));
    },
    add: ({ id, toolId, instanceId, area, replace }) => {
      const { position, first } = positionFor(api, id, area, replace);
      const params: ToolPanelParams = { hostId: id, toolId, instanceId };
      api.addPanel({
        id,
        component: TOOL_PANEL_COMPONENT,
        tabComponent: TOOL_TAB_COMPONENT,
        params,
        title: title(toolId),
        position,
        // The terminal and the browser keep their session in the DOM; every tool stays
        // mounted so a hidden tab keeps its scroll and filters (it is hidden, not unmounted).
        renderer: 'always',
        initialWidth: first && area === 'right' ? rightWidth() : undefined,
      });
      if (replace) api.getPanel(replace)?.api.close();
    },
    addLauncher: (id) => {
      const { position, first } = positionFor(api, id, 'right', undefined);
      api.addPanel({
        id,
        component: TOOL_PANEL_COMPONENT,
        tabComponent: TOOL_TAB_COMPONENT,
        params: { hostId: id },
        title: newTabTitle(),
        position,
        initialWidth: first ? rightWidth() : undefined,
      });
    },
    setShown: (shown) => {
      for (const group of rightGroups(api)) {
        if (group.api.isVisible !== shown) group.api.setVisible(shown);
      }
    },
    focus: (id) => api.getPanel(id)?.api.setActive(),
    close: (id) => {
      rememberDockPlacements(api, [id]);
      api.getPanel(id)?.api.close();
    },
    onDidChange: (listener) => {
      const subs = [
        api.onDidAddPanel(listener),
        api.onDidRemovePanel(listener),
        api.onDidActivePanelChange(listener),
      ];
      return () => subs.forEach((s) => s.dispose());
    },
  };
}
