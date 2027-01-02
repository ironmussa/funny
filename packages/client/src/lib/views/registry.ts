import type { LeftViewState } from '@/lib/left-view';
import type { ToolId } from '@/lib/tool-panels/registry';

/**
 * The views of the window (openspec `composed-views`). A view is either
 * **single** (one content filling the window under the app toolbar, no
 * tool docks) or **composed** (a navigator, a main dock and the tool docks it
 * accepts). This table is the one place that says which is which.
 *
 * Plain data and pure functions: no React and no store state, so tests and
 * non-React code can read it.
 */

export type ComposedViewId = 'threads' | 'grid' | 'inbox' | 'kanban' | 'factory';
export type SingleViewId =
  | 'pulse'
  | 'workflows'
  | 'analytics'
  | 'artifacts'
  | 'code-tours'
  | 'external-session'
  | 'add-project'
  | 'all-threads';
export type ViewId = ComposedViewId | SingleViewId;

/** The views whose board is the main dock until an item is opened beside it. */
export type BoardViewId = 'inbox' | 'kanban' | 'factory';

interface ViewBase {
  id: ViewId;
}

export interface SingleViewDef extends ViewBase {
  kind: 'single';
  id: SingleViewId;
}

export interface ComposedViewDef extends ViewBase {
  kind: 'composed';
  id: ComposedViewId;
  /** The tools this view accepts (openspec `unified-tool-workbench`). */
  tools: readonly ToolId[];
  /** The tools open the first time the view is entered; closing one is remembered. */
  defaultTools: readonly ToolId[];
  /**
   * The git tools that show only an open thread's git here. Without one they
   * explain what to open instead of falling back to the project's own
   * checkout, which a board's work (worktrees, sandboxes) never touches.
   */
  threadTools: readonly ToolId[];
  /** A board view: its board is the main dock until a thread is opened beside it. */
  board: boolean;
  /**
   * A thread opened from the board shows in a popup over it, and the board
   * keeps its size. Otherwise (the inbox) the board narrows to a column beside it.
   */
  threadInPopup: boolean;
}

export type ViewDef = SingleViewDef | ComposedViewDef;

/** The threads and grid views accept every tool but the factory's lanes. */
const THREAD_TOOLS: readonly ToolId[] = [
  'changes',
  'history',
  'stash',
  'worktrees',
  'prs',
  'actions',
  'merge-queue',
  'issues',
  'files',
  'browser',
  'desktop',
  'device',
  'terminal',
  'tests',
  'comments',
  'activity',
];

/** Inbox, kanban and factory: no local-checkout tools (stash, worktrees) and no test runner. */
const BOARD_TOOLS: readonly ToolId[] = THREAD_TOOLS.filter(
  (tool) => tool !== 'stash' && tool !== 'worktrees' && tool !== 'tests',
);

/** On a board, Changes and History are the open thread's, never the local checkout's. */
const BOARD_THREAD_TOOLS: readonly ToolId[] = ['changes', 'history'];

/** The factory alone has its lanes; its board shows them in a popup (`FactoryLanesDialog`). */
const FACTORY_ONLY_TOOLS: readonly ToolId[] = ['lanes'];

const NO_TOOLS: readonly ToolId[] = [];

function composed(id: ComposedViewId, board: boolean): ComposedViewDef {
  if (!board) {
    return {
      kind: 'composed',
      id,
      tools: THREAD_TOOLS,
      defaultTools: NO_TOOLS,
      threadTools: NO_TOOLS,
      board,
      threadInPopup: false,
    };
  }
  const factory = id === 'factory';
  return {
    kind: 'composed',
    id,
    tools: factory ? [...BOARD_TOOLS, ...FACTORY_ONLY_TOOLS] : BOARD_TOOLS,
    defaultTools: NO_TOOLS,
    threadTools: BOARD_THREAD_TOOLS,
    board,
    threadInPopup: factory || id === 'kanban',
  };
}

const single = (id: SingleViewId): SingleViewDef => ({ kind: 'single', id });

export const VIEWS: readonly ViewDef[] = [
  composed('threads', false),
  composed('grid', false),
  composed('inbox', true),
  composed('kanban', true),
  composed('factory', true),
  single('pulse'),
  single('workflows'),
  single('analytics'),
  single('artifacts'),
  single('code-tours'),
  single('external-session'),
  single('add-project'),
  single('all-threads'),
];

const BY_ID = new Map<ViewId, ViewDef>(VIEWS.map((v) => [v.id, v]));

/** The definition of a view. */
export function viewDef(id: ViewId): ViewDef {
  // SAFETY: VIEWS lists every ViewId (checked by the registry test).
  return BY_ID.get(id) as ViewDef;
}

/**
 * Whether `view` has a navigator column left of its
 * content: the thread list or the board in a composed view. Single views have
 * none (Settings and Preferences are a dialog, not a view).
 */
export function viewHasNavigator(view: ViewDef): boolean {
  return view.kind === 'composed';
}

/**
 * Whether the active view shows its navigator now. The tests fill the window
 * like a board (the navigator and the center), with the tool docks beside them.
 */
export function showsNavigator(active: ActiveView): boolean {
  return viewHasNavigator(active.def) && !active.testsInCenter;
}

/** Whether the view has a left pane to hide now: a board that fills the window has none beside it. */
export function hasLeftPane(view: ActiveView): boolean {
  const popupBoard = view.def.kind === 'composed' && view.def.threadInPopup;
  return showsNavigator(view) && !view.boardFillsWindow && !popupBoard;
}

/**
 * Whether the view shows the workbench and its toggle now. The workbench is
 * about a thread: a board with no thread open from it has none. The inbox
 * never has one: it is for reading runs, and its thread takes the whole width.
 */
export function showsWorkbench({ def, boardFillsWindow }: ActiveView): boolean {
  return def.kind === 'composed' && def.id !== 'inbox' && !boardFillsWindow;
}

/**
 * `location` (path and query) without `?panel=tests`, the query that names the
 * tests view. The tests are a view of their own: the workspace of the view
 * under them never keeps them, and leaving them drops it.
 */
export function withoutTestsView(location: string): string {
  const [path = '', query = ''] = location.split('?');
  const params = new URLSearchParams(query);
  if (params.get('panel') !== 'tests') return location;
  params.delete('panel');
  const rest = params.toString();
  return rest ? `${path}?${rest}` : path;
}

/** Whether the git tool `tool` shows only an open thread's git in `view`. */
export function toolNeedsThread(view: ViewDef, tool: ToolId): boolean {
  return view.kind === 'composed' && view.threadTools.includes(tool);
}

/** Whether `view` accepts `tool` (openspec `unified-tool-workbench`). A single view accepts none. */
export function viewAcceptsTool(view: ViewDef, tool: ToolId): boolean {
  return view.kind === 'composed' && view.tools.includes(tool);
}

/** The window state the active view is resolved from. */
export interface ViewInputs {
  analyticsOpen: boolean;
  artifactsOpen: boolean;
  codeToursOpen: boolean;
  testRunnerOpen: boolean;
  automationInboxOpen: boolean;
  addProjectOpen: boolean;
  liveColumnsOpen: boolean;
  allThreadsOpen: boolean;
  workflowsOpen: boolean;
  pulseOpen?: boolean;
  externalClaudeSessionId: string | null;
  leftView: LeftViewState;
}

export interface ActiveView {
  def: ViewDef;
  /**
   * A board view with no thread open from it: its board fills the navigator
   * and the center. Always false for the other views.
   */
  boardFillsWindow: boolean;
  /** The tests fill the navigator and the main dock (threads and grid only). */
  testsInCenter: boolean;
}

const active = (id: ViewId, boardFillsWindow = false): ActiveView => ({
  def: viewDef(id),
  boardFillsWindow,
  testsInCenter: false,
});

/**
 * The active view, from the route, the view flags and the left view. The
 * order below is the precedence when several flags are set at once; it is the
 * one place that decides it.
 */
export function resolveActiveView(i: ViewInputs): ActiveView {
  const base = resolveBaseView(i);
  // The tests replace the main dock of a view that accepts them; elsewhere the
  // flag is ignored (and the dock closed by the view's workspace).
  if (i.testRunnerOpen && viewAcceptsTool(base.def, 'tests'))
    return { ...base, testsInCenter: true };
  return base;
}

const TOP_VIEW_RULES: ReadonlyArray<[(i: ViewInputs) => boolean, ViewId]> = [
  [(i) => Boolean(i.pulseOpen), 'pulse'],
  [(i) => i.workflowsOpen, 'workflows'],
  [(i) => i.analyticsOpen, 'analytics'],
  [(i) => i.artifactsOpen, 'artifacts'],
  [(i) => i.codeToursOpen, 'code-tours'],
  [(i) => Boolean(i.externalClaudeSessionId), 'external-session'],
];

const LOWER_VIEW_RULES: ReadonlyArray<[(i: ViewInputs) => boolean, ViewId]> = [
  [(i) => i.addProjectOpen, 'add-project'],
  [(i) => i.allThreadsOpen, 'all-threads'],
  [(i) => i.liveColumnsOpen, 'grid'],
];

function resolveBaseView(i: ViewInputs): ActiveView {
  for (const [match, id] of TOP_VIEW_RULES) {
    if (match(i)) return active(id);
  }
  const { view, fillsWindow, runId } = i.leftView;
  if (i.automationInboxOpen || (view === 'inbox' && fillsWindow)) {
    // The flag is on over the whole `/inbox` route; a run named there is open beside it.
    return active('inbox', !runId);
  }
  for (const [match, id] of LOWER_VIEW_RULES) {
    if (match(i)) return active(id);
  }
  if (view === 'kanban' || view === 'factory') return active(view, fillsWindow);
  return active(view === 'inbox' ? 'inbox' : 'threads');
}

/** The board view of an active view, if it is one. */
export function boardViewOf(view: ActiveView): BoardViewId | null {
  const { def } = view;
  return def.kind === 'composed' && def.board && isBoardViewId(def.id) ? def.id : null;
}

function isBoardViewId(id: ViewId): id is BoardViewId {
  return id === 'inbox' || id === 'kanban' || id === 'factory';
}
