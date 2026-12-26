import { createClientLogger } from '@/lib/client-logger';
import { TOOLS, type ToolDef, type ToolId, findTool } from '@/lib/tool-panels/registry';
import { useProjectStore } from '@/stores/project-store';
import { closeSideDock, isSideDockOpen, openSideDock } from '@/stores/side-dock-state';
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
  /** Add a New tab (the launcher) in the right area, or in place of `replace`. */
  addLauncher: (id: string) => void;
  focus: (id: string) => void;
  close: (id: string) => void;
  /** Show or hide the right area's groups; hidden tabs keep their place and state. */
  setShown: (shown: boolean) => void;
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

/** Whether a panel is a New tab (the launcher). */
export const isLauncherPanelId = (panelId: string) => panelId.startsWith(LAUNCHER_PREFIX);

/** Whether a panel belongs to the right workbench: a tool tab but a terminal, or a New tab. */
export const isRightWorkbenchPanelId = (panelId: string) =>
  isLauncherPanelId(panelId) ||
  (!!toolOfPanelId(panelId) && toolOfPanelId(panelId)?.toolId !== 'terminal');

/** Whether a panel is a git or GitHub tool's tab (a former review sub-tab). */
export const isGitToolPanelId = (panelId: string) =>
  !!findTool(toolOfPanelId(panelId)?.toolId)?.legacyReviewTab;

type Intent = () => void;

/** The tools the workbench owns now; every other tool opens through today's stores. */
let workbenchTools: ReadonlySet<ToolId> = new Set();
let dock: WorkbenchDock | null = null;
let detachDock: (() => void) | null = null;
let queue: Intent[] = [];
/** The view on screen shows no workbench: it stays hidden, whatever opens or is restored in it. */
let suspended = false;
let nextInstance = 0;
let nextLauncher = 0;
/** The right panels at the last change, to tell the user closing the last tool. */
let lastRightPanels: readonly string[] = [];
let newInstanceId = () => `${Date.now().toString(36)}${(nextInstance++).toString(36)}`;

/**
 * What an empty right area becomes: closing its last TOOL tab leaves a New
 * tab (the launcher) in its place; closing the last New tab hides the area.
 */
function settleEmptyArea(right: readonly string[]): void {
  const before = lastRightPanels;
  lastRightPanels = right;
  if (!dock || right.length > 0 || before.length === 0) return;
  const closedTool = before.some((id) => !isLauncherPanelId(id));
  if (closedTool && useWorkbenchStore.getState().shown) {
    addLauncherTab();
    return;
  }
  useWorkbenchStore.setState({ shown: false });
}

function mirror(): void {
  if (!dock) return;
  // A tab added in a new group would show it.
  if (suspended) dock.setShown(false);
  const panels = dock.panels().filter((p) => p.id.startsWith(PANEL_PREFIX));
  const activePanelId = panels.find((p) => p.active)?.id ?? null;
  const openPanelIds = panels.map((p) => p.id);
  const right = openPanelIds.filter(isRightWorkbenchPanelId);
  useWorkbenchStore.setState({ openPanelIds, activePanelId });
  // The area shows once it has a tab again (opened by any entry point or restored).
  if (right.length > 0 && lastRightPanels.length === 0) useWorkbenchStore.setState({ shown: true });
  settleEmptyArea(right);
  // The git tool looked at last is the review's sub-tab (what the review state loads first).
  const activeTool = activePanelId ? findTool(toolOfPanelId(activePanelId)?.toolId) : undefined;
  const tab = activeTool?.legacyReviewTab;
  if (tab && useUIStore.getState().reviewSubTab !== tab) useUIStore.setState({ reviewSubTab: tab });
}

function runOrQueue(intent: Intent): void {
  if (dock) intent();
  else queue.push(intent);
}

/** Tools that can live in the workbench: all but the center test runner. */
const WORKBENCH_CAPABLE: readonly ToolId[] = TOOLS.filter((t) => t.defaultArea !== 'center').map(
  (t) => t.id,
);

/**
 * Hand `tools` to the workbench (the desktop layout calls it on mount): from
 * now on they open as tabs, waiting for the dock when it is not attached yet.
 * Returns the switch back to the legacy stores (the layout unmounting).
 */
export function enableWorkbench(tools: readonly ToolId[] = WORKBENCH_CAPABLE): () => void {
  workbenchTools = new Set(tools.filter((t) => WORKBENCH_CAPABLE.includes(t)));
  useWorkbenchStore.setState({ enabled: true });
  return () => {
    workbenchTools = new Set();
    useWorkbenchStore.setState({ enabled: false });
  };
}

/** Whether a tool opens as a workbench tab now. */
export function isWorkbenchTool(toolId: ToolId): boolean {
  return workbenchTools.has(toolId);
}

/** True for a restored `tool:<id>` tab whose tool id has since been retired. */
function isRetiredToolPanelId(panelId: string): boolean {
  return (
    panelId.startsWith(PANEL_PREFIX) &&
    !panelId.startsWith(LAUNCHER_PREFIX) &&
    !toolOfPanelId(panelId)
  );
}

/** Attach the Dockview-backed dock (on Dockview's `onReady`); runs the queued intents. */
export function attachWorkbenchDock(next: WorkbenchDock): () => void {
  detachDock?.();
  dock = next;
  for (const panel of next.panels()) {
    if (isRetiredToolPanelId(panel.id)) next.close(panel.id);
  }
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

/** Show the right area before opening a tool in it. */
function revealRightArea(): void {
  if (!dock || useWorkbenchStore.getState().shown) return;
  if (!suspended) dock.setShown(true);
  useWorkbenchStore.setState({ shown: true });
}

function addLauncherTab(): void {
  if (!dock) return;
  revealRightArea();
  const id = `${LAUNCHER_PREFIX}${++nextLauncher}`;
  dock.addLauncher(id);
}

function openInDock(tool: ToolDef, opts: OpenToolOptions): void {
  if (!dock) return;
  if (tool.defaultArea !== 'bottom') revealRightArea();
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

function legacyIsOpen(tool: ToolDef, opts: OpenToolOptions): boolean {
  const ui = useUIStore.getState();
  if (tool.legacyReviewTab) {
    return ui.openPanels.right !== undefined && ui.reviewSubTab === tool.legacyReviewTab;
  }
  if (tool.id === 'comments' || tool.id === 'activity') return ui.openPanels.right === tool.id;
  return isSideDockOpen(tool.id, legacyScope(opts));
}

function legacyOpen(tool: ToolDef, opts: OpenToolOptions): void {
  const ui = useUIStore.getState();
  if (tool.legacyReviewTab) ui.openReviewTab(tool.legacyReviewTab);
  else if (tool.id === 'comments' || tool.id === 'activity') ui.openPanel(tool.id);
  else {
    openSideDock(tool.id, legacyScope(opts));
  }
}

function legacyClose(tool: ToolDef, opts: OpenToolOptions): void {
  if (tool.legacyReviewTab || tool.id === 'comments' || tool.id === 'activity') {
    useUIStore.getState().closeRightPanel();
  } else {
    closeSideDock(tool.id, legacyScope(opts));
  }
}

// ── Public actions ──

/** Open a tool, or focus it when it is a singleton already open. */
export function openTool(toolId: ToolId, opts: OpenToolOptions = {}): void {
  const tool = findTool(toolId);
  if (!tool) return;
  log.debug('workbench.open_tool', { toolId, workbench: isWorkbenchTool(toolId) });
  if (!isWorkbenchTool(toolId)) {
    legacyOpen(tool, opts);
    return;
  }
  runOrQueue(() => openInDock(tool, opts));
}

/** Whether a tool has a tab open (any instance for a multi-instance tool). */
export function isToolOpen(toolId: ToolId, opts: OpenToolOptions = {}): boolean {
  const tool = findTool(toolId);
  if (!tool) return false;
  if (!isWorkbenchTool(toolId)) return legacyIsOpen(tool, opts);
  return useWorkbenchStore
    .getState()
    .openPanelIds.some((id) => toolOfPanelId(id)?.toolId === toolId);
}

/** Whether a singleton tool tab is currently shown and active in the workbench (or legacy fallback). */
export function useWorkbenchToolActive(toolId: ToolId, legacyActive: boolean): boolean {
  const enabled = useWorkbenchStore((s) => s.enabled);
  const active = useWorkbenchStore((s) => s.shown && s.activePanelId === toolPanelId(toolId));
  return enabled ? active : legacyActive;
}

/** Close a tool tab by panel id (workbench), or the tool (legacy). */
export function closeTool(toolId: ToolId, opts: OpenToolOptions & { panelId?: string } = {}): void {
  const tool = findTool(toolId);
  if (!tool) return;
  if (!isWorkbenchTool(toolId)) {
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
  if (!isWorkbenchTool(toolId)) {
    if (legacyIsOpen(tool, opts)) legacyClose(tool, opts);
    else legacyOpen(tool, opts);
    return;
  }
  if (tool.instances === 'singleton') {
    const id = toolPanelId(tool.id);
    const { activePanelId, shown } = useWorkbenchStore.getState();
    if (shown && activePanelId === id) {
      closeTool(toolId, opts);
      return;
    }
  }
  openTool(toolId, opts);
}

/** Close a workbench panel by its id (a New tab, or one instance of a tool). */
export function closeWorkbenchPanel(panelId: string): void {
  runOrQueue(() => {
    if (dock?.panels().some((p) => p.id === panelId)) dock.close(panelId);
  });
}

/**
 * A view without a workbench (a single view, the inbox, a board with no thread open)
 * hides it while it is on screen, without changing whether the workbench is shown, so
 * leaving it brings the tabs back as they were.
 */
export function suspendWorkbench(next: boolean): void {
  suspended = next;
  if (suspended) dock?.setShown(false);
  else if (useWorkbenchStore.getState().shown) dock?.setShown(true);
}

/** Open a New tab (the launcher) in the right area; `+` and an empty workbench call it. */
export function openLauncher(): void {
  runOrQueue(addLauncherTab);
}

/**
 * Show or hide the right workbench (the header's toggle and Ctrl+Alt+B):
 * hiding keeps its tabs, showing brings them back, and showing an empty
 * workbench opens the launcher.
 */
export function setWorkbenchShown(shown: boolean): void {
  runOrQueue(() => {
    if (!dock) return;
    if (!shown) {
      dock.setShown(false);
      useWorkbenchStore.setState({ shown: false });
      return;
    }
    if (useWorkbenchStore.getState().openPanelIds.some(isRightWorkbenchPanelId)) {
      revealRightArea();
    } else {
      addLauncherTab();
    }
  });
}

export function toggleWorkbench(): void {
  setWorkbenchShown(!useWorkbenchStore.getState().shown);
}

/** Test-only: reset the controller between tests. */
export function resetWorkbenchControllerForTests(opts: { instanceIds?: () => string } = {}): void {
  detachDock?.();
  workbenchTools = new Set();
  dock = null;
  queue = [];
  suspended = false;
  nextInstance = 0;
  nextLauncher = 0;
  lastRightPanels = [];
  newInstanceId =
    opts.instanceIds ?? (() => `${Date.now().toString(36)}${(nextInstance++).toString(36)}`);
  useWorkbenchStore.setState({
    openPanelIds: [],
    activePanelId: null,
    enabled: false,
    shown: false,
  });
}
