import type { LeftViewState } from '@/lib/left-view';
import {
  type DockId,
  type ToolId,
  findTool,
  findToolDock,
  reviewPanelOf,
} from '@/lib/tool-panels/registry';
import type { ReviewSubTab } from '@/stores/ui-store';

/**
 * The views of the window (openspec `composed-views`). A view is either
 * **single** (one content filling the window beside the global sidebar, no
 * tool docks) or **composed** (a navigator, a main dock and the tool docks it
 * accepts). This table is the one place that says which is which.
 *
 * Plain data and pure functions: no React and no store state, so tests and
 * non-React code can read it.
 */

export type { DockId };

export type ComposedViewId = 'threads' | 'grid' | 'inbox' | 'kanban' | 'factory';
export type SingleViewId =
  | 'preferences'
  | 'project-settings'
  | 'workflows'
  | 'analytics'
  | 'artifacts'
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
  /** The tool docks this view accepts. */
  docks: readonly DockId[];
  /** The docks open the first time the view is entered; closing one is remembered. */
  defaultDocks: readonly DockId[];
  /** The review sub-tabs shown when the review dock is open here. */
  reviewTabs: readonly ReviewSubTab[];
  /**
   * The review sub-tabs that show only an open thread's git here. Without one
   * they explain what to open instead of falling back to the project's own
   * checkout, which a board's work (worktrees, sandboxes) never touches.
   */
  threadReviewTabs: readonly ReviewSubTab[];
  /** A board view: its board is the main dock until a thread is opened beside it. */
  board: boolean;
}

export type ViewDef = SingleViewDef | ComposedViewDef;

const ALL_REVIEW_TABS: readonly ReviewSubTab[] = [
  'changes',
  'graph',
  'stash',
  'worktrees',
  'prs',
  'ci',
  'issues',
];

/** Board views drop the local-checkout tabs (stash, worktrees). */
const BOARD_REVIEW_TABS: readonly ReviewSubTab[] = ['changes', 'graph', 'prs', 'ci', 'issues'];

/** On a board, Changes and History are the open thread's, never the local checkout's. */
const BOARD_THREAD_REVIEW_TABS: readonly ReviewSubTab[] = ['changes', 'graph'];

const THREAD_DOCKS: readonly DockId[] = [
  'review',
  'github',
  'files',
  'comments',
  'activity',
  'terminal',
  'browser',
  'desktop',
  'tests',
];

/** Inbox, kanban and factory share these docks and the same review tabs. */
const BOARD_DOCKS: readonly DockId[] = [
  'review',
  'github',
  'files',
  'comments',
  'activity',
  'terminal',
  'browser',
  'desktop',
];

/** The factory alone has its lanes, and shows them from the start. */
const FACTORY_ONLY_DOCKS: readonly DockId[] = ['lanes'];

const NO_DOCKS: readonly DockId[] = [];

function composed(id: ComposedViewId, board: boolean): ComposedViewDef {
  if (!board) {
    return {
      kind: 'composed',
      id,
      docks: THREAD_DOCKS,
      defaultDocks: NO_DOCKS,
      reviewTabs: ALL_REVIEW_TABS,
      threadReviewTabs: [],
      board,
    };
  }
  const factory = id === 'factory';
  return {
    kind: 'composed',
    id,
    docks: factory ? [...BOARD_DOCKS, ...FACTORY_ONLY_DOCKS] : BOARD_DOCKS,
    defaultDocks: factory ? FACTORY_ONLY_DOCKS : NO_DOCKS,
    reviewTabs: BOARD_REVIEW_TABS,
    threadReviewTabs: BOARD_THREAD_REVIEW_TABS,
    board,
  };
}

const single = (id: SingleViewId): SingleViewDef => ({ kind: 'single', id });

export const VIEWS: readonly ViewDef[] = [
  composed('threads', false),
  composed('grid', false),
  composed('inbox', true),
  composed('kanban', true),
  composed('factory', true),
  single('preferences'),
  single('project-settings'),
  single('workflows'),
  single('analytics'),
  single('artifacts'),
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
 * Whether `view` has a navigator column between the global sidebar and its
 * content: the thread list or the board in a composed view, the page list in
 * the settings and preferences. The other single views have none.
 */
export function viewHasNavigator(view: ViewDef): boolean {
  return view.kind === 'composed' || view.id === 'preferences' || view.id === 'project-settings';
}

/**
 * Whether the active view shows its navigator now. The tests fill the window
 * like a board (the navigator and the center), with the tool docks beside them.
 */
export function showsNavigator(active: ActiveView): boolean {
  return viewHasNavigator(active.def) && !active.testsInCenter;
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

/** Whether `tab` shows only an open thread's git in `view`. */
export function reviewTabNeedsThread(view: ViewDef, tab: ReviewSubTab): boolean {
  return view.kind === 'composed' && view.threadReviewTabs.includes(tab);
}

/** Whether `view` accepts `dock`. A single view accepts none. */
export function viewAcceptsDock(view: ViewDef, dock: DockId): boolean {
  return view.kind === 'composed' && view.docks.includes(dock);
}

/**
 * Whether `view` accepts the workbench tool `toolId` (openspec
 * `unified-tool-workbench`): a git or GitHub tool when the view accepts its
 * former review group and shows its former sub-tab, any other tool when the
 * view accepts its dock. A single view accepts none.
 */
export function viewAcceptsTool(view: ViewDef, toolId: ToolId): boolean {
  if (view.kind !== 'composed') return false;
  const tool = findTool(toolId);
  if (!tool) return false;
  if (tool.legacyReviewTab) {
    return (
      view.docks.includes(reviewPanelOf(tool.legacyReviewTab)) &&
      view.reviewTabs.includes(tool.legacyReviewTab)
    );
  }
  const dock = findToolDock(toolId);
  return !!dock && view.docks.includes(dock.id);
}

/** The review sub-tab to show in `view`: `wanted` when the view shows it, else its first. */
export function reviewTabFor(view: ViewDef, wanted: ReviewSubTab): ReviewSubTab {
  if (view.kind !== 'composed') return wanted;
  return view.reviewTabs.includes(wanted) ? wanted : (view.reviewTabs[0] ?? wanted);
}

/** The window state the active view is resolved from. */
export interface ViewInputs {
  settingsOpen: boolean;
  generalSettingsOpen: boolean;
  analyticsOpen: boolean;
  artifactsOpen: boolean;
  testRunnerOpen: boolean;
  automationInboxOpen: boolean;
  addProjectOpen: boolean;
  liveColumnsOpen: boolean;
  allThreadsOpen: boolean;
  workflowsProjectId: string | null;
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
  if (i.testRunnerOpen && viewAcceptsDock(base.def, 'tests'))
    return { ...base, testsInCenter: true };
  return base;
}

function resolveBaseView(i: ViewInputs): ActiveView {
  if (i.workflowsProjectId) return active('workflows');
  if (i.generalSettingsOpen) return active('preferences');
  if (i.settingsOpen) return active('project-settings');
  if (i.analyticsOpen) return active('analytics');
  if (i.artifactsOpen) return active('artifacts');
  if (i.externalClaudeSessionId) return active('external-session');
  // `/inbox` names the inbox before the route sync sets its flag.
  const inboxRoute = i.leftView.view === 'inbox' && i.leftView.fillsWindow;
  if (i.automationInboxOpen || inboxRoute) return active('inbox', true);
  if (i.addProjectOpen) return active('add-project');
  if (i.allThreadsOpen) return active('all-threads');
  if (i.liveColumnsOpen) return active('grid');
  const { view, fillsWindow } = i.leftView;
  if (view === 'kanban' || view === 'factory') return active(view, fillsWindow);
  if (view === 'inbox') return active('inbox');
  return active('threads');
}

/** The board view of an active view, if it is one. */
export function boardViewOf(view: ActiveView): BoardViewId | null {
  const { def } = view;
  return def.kind === 'composed' && def.board && isBoardViewId(def.id) ? def.id : null;
}

function isBoardViewId(id: ViewId): id is BoardViewId {
  return id === 'inbox' || id === 'kanban' || id === 'factory';
}
