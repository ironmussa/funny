import { createClientLogger } from '@/lib/client-logger';
import { type ToolDef, type ToolId, findTool, findToolDock } from '@/lib/tool-panels/registry';
import { closeDock, isDockOpen, openDock } from '@/stores/dock-state';
import { useProjectStore } from '@/stores/project-store';
import { useUIStore } from '@/stores/ui-store';
import { useWorkbenchStore } from '@/stores/workbench-store';

/**
 * The one way to open, focus and close a workbench tool (openspec
 * `unified-tool-workbench`). The launcher, the Alt+key shortcuts, `?panel=`,
 * the thread's ⋮ menu and notifications all call `openTool` / `toggleTool`.
 *
 * Two backends:
 * - **workbench**: a {@link WorkbenchDock} over Dockview owns the open tabs.
 *   The controller is its only writer; it mirrors the open panels into
 *   `workbench-store` for React readers. Intents that arrive before the dock
 *   is attached are queued and run when it attaches.
 * - **legacy**: until the workbench is enabled, a tool opens through the
 *   stores of today's layout (the review groups, the side docks).
 */

const log = createClientLogger('workbench');

/** A tool tab as the dock sees it. */
export interface WorkbenchPanelInfo {
  id: string;
  active: boolean;
}

/** What the controller needs from Dockview; tests pass a fake. */
export interface WorkbenchDock {
  panels: () => readonly WorkbenchPanelInfo[];
  /** Add a tool tab; `replace` is a panel whose place it takes (a New tab), removed after. */
  add: (spec: {
    id: string;
    toolId: ToolId;
    instanceId?: string;
    area: 'right' | 'bottom';
    replace?: string;
  }) => void;
  focus: (id: string) => void;
  close: (id: string) => void;
  /** Called after any add, removal or activation, by the user or by the controller. */
  onDidChange: (listener: () => void) => () => void;
}

export interface OpenToolOptions {
  /** The instance of a multi-instance tool; a new one when absent. */
  instanceId?: string;
  /** A New tab panel this tool replaces. */
  replace?: string;
  /** The project the tool acts on (legacy backend); the selected project by default. */
  projectId?: string | null;
}

const PANEL_PREFIX = 'tool:';
const LAUNCHER_PREFIX = 'tool:launcher:';

/** The panel id of a tool: `tool:<id>`, or `tool:<id>:<instance>` for a multi-instance tool. */
export function toolPanelId(toolId: ToolId, instanceId?: string): string {
  return instanceId ? `${PANEL_PREFIX}${toolId}:${instanceId}` : `${PANEL_PREFIX}${toolId}`;
}

/** The tool a panel id names, or undefined for a launcher or any other panel. */
export function toolOfPanelId(
  panelId: string,
): { toolId: ToolId; instanceId?: string } | undefined {
  if (!panelId.startsWith(PANEL_PREFIX) || panelId.startsWith(LAUNCHER_PREFIX)) return undefined;
  const [rawTool, ...rest] = panelId.slice(PANEL_PREFIX.length).split(':');
  const tool = findTool(rawTool);
  if (!tool) return undefined;
  return rest.length > 0 ? { toolId: tool.id, instanceId: rest.join(':') } : { toolId: tool.id };
}

type Intent = () => void;

let mode: 'legacy' | 'workbench' = 'legacy';
let dock: WorkbenchDock | null = null;
let detachDock: (() => void) | null = null;
let queue: Intent[] = [];
let nextInstance = 0;
let newInstanceId = () => `${Date.now().toString(36)}${(nextInstance++).toString(36)}`;

function mirror(): void {
  if (!dock) return;
  const panels = dock.panels().filter((p) => p.id.startsWith(PANEL_PREFIX));
  useWorkbenchStore.setState({
    openPanelIds: panels.map((p) => p.id),
    activePanelId: panels.find((p) => p.active)?.id ?? null,
  });
}

function runOrQueue(intent: Intent): void {
  if (dock) intent();
  else queue.push(intent);
}

/** Switch from the legacy layout to the workbench; intents now wait for a dock. */
export function enableWorkbench(): void {
  mode = 'workbench';
}

/** Attach the Dockview-backed dock (on Dockview's `onReady`); runs the queued intents. */
export function attachWorkbenchDock(next: WorkbenchDock): () => void {
  detachDock?.();
  dock = next;
  const unsubscribe = next.onDidChange(mirror);
  detachDock = () => {
    unsubscribe();
    if (dock === next) dock = null;
    detachDock = null;
  };
  const pending = queue;
  queue = [];
  for (const intent of pending) intent();
  mirror();
  return () => detachDock?.();
}

function openInDock(tool: ToolDef, opts: OpenToolOptions): void {
  if (!dock) return;
  const area = tool.defaultArea === 'bottom' ? 'bottom' : 'right';
  const instanceId = tool.instances === 'multi' ? (opts.instanceId ?? newInstanceId()) : undefined;
  const id = toolPanelId(tool.id, instanceId);
  if (dock.panels().some((p) => p.id === id)) {
    dock.focus(id);
    if (opts.replace) dock.close(opts.replace);
    return;
  }
  dock.add({ id, toolId: tool.id, instanceId, area, replace: opts.replace });
}

// ── Legacy backend: today's review groups and side docks ──

const legacyScope = (opts: OpenToolOptions) => ({
  projectId:
    opts.projectId === undefined ? useProjectStore.getState().selectedProjectId : opts.projectId,
});

/** The side dock / bottom / center dock a non-review tool was before the workbench. */
const legacyDock = (tool: ToolDef) => findToolDock(tool.id)?.id;

function legacyIsOpen(tool: ToolDef, opts: OpenToolOptions): boolean {
  const ui = useUIStore.getState();
  if (tool.legacyReviewTab) {
    return ui.openPanels.right !== undefined && ui.reviewSubTab === tool.legacyReviewTab;
  }
  if (tool.id === 'comments' || tool.id === 'activity') return ui.openPanels.right === tool.id;
  const dockId = legacyDock(tool);
  return dockId ? isDockOpen(dockId, legacyScope(opts)) : false;
}

function legacyOpen(tool: ToolDef, opts: OpenToolOptions): void {
  const ui = useUIStore.getState();
  if (tool.legacyReviewTab) ui.openReviewTab(tool.legacyReviewTab);
  else if (tool.id === 'comments' || tool.id === 'activity') ui.openPanel(tool.id);
  else {
    const dockId = legacyDock(tool);
    if (dockId) openDock(dockId, legacyScope(opts));
  }
}

function legacyClose(tool: ToolDef, opts: OpenToolOptions): void {
  if (tool.legacyReviewTab || tool.id === 'comments' || tool.id === 'activity') {
    useUIStore.getState().closeRightPanel();
  } else {
    const dockId = legacyDock(tool);
    if (dockId) closeDock(dockId, legacyScope(opts));
  }
}

// ── Public actions ──

/** Open a tool, or focus it when it is a singleton already open. */
export function openTool(toolId: ToolId, opts: OpenToolOptions = {}): void {
  const tool = findTool(toolId);
  if (!tool) return;
  log.debug('workbench.open_tool', { toolId, mode });
  if (mode === 'legacy' || tool.defaultArea === 'center') {
    legacyOpen(tool, opts);
    return;
  }
  runOrQueue(() => openInDock(tool, opts));
}

/** Whether a tool has a tab open (any instance for a multi-instance tool). */
export function isToolOpen(toolId: ToolId, opts: OpenToolOptions = {}): boolean {
  const tool = findTool(toolId);
  if (!tool) return false;
  if (mode === 'legacy' || tool.defaultArea === 'center') return legacyIsOpen(tool, opts);
  return useWorkbenchStore
    .getState()
    .openPanelIds.some((id) => toolOfPanelId(id)?.toolId === toolId);
}

/** Close a tool tab by panel id (workbench), or the tool (legacy). */
export function closeTool(toolId: ToolId, opts: OpenToolOptions & { panelId?: string } = {}): void {
  const tool = findTool(toolId);
  if (!tool) return;
  if (mode === 'legacy' || tool.defaultArea === 'center') {
    legacyClose(tool, opts);
    return;
  }
  runOrQueue(() => {
    if (!dock) return;
    const id = opts.panelId ?? toolPanelId(tool.id, opts.instanceId);
    if (dock.panels().some((p) => p.id === id)) dock.close(id);
  });
}

/**
 * The shortcut's action: a singleton whose tab is the active one closes; any
 * other tool opens or gets focus. A multi-instance tool always opens a new tab.
 */
export function toggleTool(toolId: ToolId, opts: OpenToolOptions = {}): void {
  const tool = findTool(toolId);
  if (!tool) return;
  if (mode === 'legacy' || tool.defaultArea === 'center') {
    if (legacyIsOpen(tool, opts)) legacyClose(tool, opts);
    else legacyOpen(tool, opts);
    return;
  }
  if (tool.instances === 'singleton') {
    const id = toolPanelId(tool.id);
    if (useWorkbenchStore.getState().activePanelId === id) {
      closeTool(toolId, opts);
      return;
    }
  }
  openTool(toolId, opts);
}

/** Test-only: reset the controller between tests. */
export function resetWorkbenchControllerForTests(opts: { instanceIds?: () => string } = {}): void {
  detachDock?.();
  mode = 'legacy';
  dock = null;
  queue = [];
  nextInstance = 0;
  newInstanceId =
    opts.instanceIds ?? (() => `${Date.now().toString(36)}${(nextInstance++).toString(36)}`);
  useWorkbenchStore.setState({ openPanelIds: [], activePanelId: null });
}
