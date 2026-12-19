import {
  Activity,
  Archive,
  CircleDot,
  FileDiff,
  FlaskConical,
  FolderGit2,
  FolderTree,
  GitPullRequest,
  Globe,
  History,
  ListOrdered,
  type LucideIcon,
  MessageSquare,
  Monitor,
  PlayCircle,
  Route,
  Presentation,
  Terminal,
} from 'lucide-react';

import type { ReviewSubTab } from '@/stores/ui-store';

/**
 * The tool panels: every panel that opens beside the thread is declared here
 * once (openspec `tool-panels`). The rail, `?panel=`, the keyboard shortcuts
 * and the layout read this list; none of them lists panels on its own.
 *
 * Plain data on purpose: no React state and no store import, so tests and
 * non-React code can read it.
 */

/** Where a panel opens. `bottom` joins when the terminal becomes a registry entry. */
export type ToolPanelLocation = 'right';

export type RightPanelId = 'review' | 'github' | 'comments' | 'activity';
export type ToolPanelId = RightPanelId;

/** What a panel's availability depends on, for the open thread or project. */
export interface ToolPanelContext {
  /** A thread is open (or selected in the grid). */
  hasThread: boolean;
  /** The thread's project, or the selected project when no thread is open. */
  projectId: string | null;
  /** `isScratch` from thread-variant: a projectless thread. */
  scratch: boolean;
  /** `canDoGitOps`, and the user may see git on a read-only share. */
  canShowGit: boolean;
  /** `canShowComments` for the open thread. */
  canShowComments: boolean;
  /**
   * The active view is a board (inbox, kanban, factory): with nothing open,
   * the review dock stays enabled and says what to open.
   */
  board: boolean;
}

export interface ToolPanelDef {
  id: ToolPanelId;
  location: ToolPanelLocation;
  icon: LucideIcon;
  /** i18n key of the title, and its English fallback. */
  titleKey: string;
  titleFallback: string;
  /** Alt+<key> toggles the panel; lower case. */
  altKey?: string;
  /** `?panel=<id>` opens it. */
  urlParam: boolean;
  /**
   * The rail shows an icon for it. False for a panel about the thread that its
   * own ⋮ menu already opens (comments, activity).
   */
  inRail: boolean;
  /**
   * It lists the view's own data, not the open thread's or project's: it
   * stays enabled with nothing open.
   */
  viewWide?: boolean;
  isAvailable: (ctx: ToolPanelContext) => boolean;
}

export const TOOL_PANELS: readonly ToolPanelDef[] = [
  {
    // The local checkout (Changes, History, Stash, Worktrees); the GitHub panel
    // holds the repository's GitHub tabs. Its id stays `review` (URLs, saved state).
    id: 'review',
    location: 'right',
    icon: FolderGit2,
    titleKey: 'review.local',
    titleFallback: 'Local',
    altKey: 'g',
    urlParam: true,
    inRail: true,
    // A thread with git, or a project with no thread open (compose mode). On a
    // board with nothing open it stays enabled: its tabs say what to open.
    isAvailable: (ctx) =>
      ctx.canShowGit || (!ctx.hasThread && (ctx.board || (!!ctx.projectId && !ctx.scratch))),
  },
  {
    // The repository on GitHub (PRs, Actions, Issues); the review panel keeps
    // the local checkout's tabs. Both are tabs of the same right pane
    // (`REVIEW_TAB_GROUPS`), split so neither shows a row of seven tabs.
    id: 'github',
    location: 'right',
    icon: GitPullRequest,
    titleKey: 'review.github',
    titleFallback: 'GitHub',
    altKey: 'p',
    urlParam: true,
    inRail: true,
    isAvailable: (ctx) =>
      ctx.canShowGit || (!ctx.hasThread && (ctx.board || (!!ctx.projectId && !ctx.scratch))),
  },
  {
    id: 'comments',
    location: 'right',
    icon: MessageSquare,
    titleKey: 'comments.title',
    titleFallback: 'Comments',
    altKey: 'm',
    urlParam: true,
    // The thread's ⋮ menu opens it, with its count (`MoreActionsMenu`).
    inRail: false,
    isAvailable: (ctx) => ctx.hasThread && ctx.canShowComments,
  },
  {
    id: 'activity',
    location: 'right',
    icon: Activity,
    titleKey: 'activity.title',
    titleFallback: 'Activity',
    urlParam: true,
    // The thread's ⋮ menu opens it (`MoreActionsMenu`).
    inRail: false,
    isAvailable: () => true,
  },
];

/** The right panels whose content is review sub-tabs (one dockview tab each). */
export type ReviewGroupPanelId = 'review' | 'github';

/**
 * Which review sub-tabs each panel shows: the local checkout in the review
 * panel, the repository on GitHub in the GitHub panel. Every sub-tab is in
 * exactly one group.
 */
export const REVIEW_TAB_GROUPS: Readonly<Record<ReviewGroupPanelId, readonly ReviewSubTab[]>> = {
  review: ['changes', 'graph', 'stash', 'worktrees'],
  github: ['prs', 'ci', 'issues'],
};

export function isReviewGroupPanel(id: string | null | undefined): id is ReviewGroupPanelId {
  return id === 'review' || id === 'github';
}

/** The panel that shows `tab`. */
export function reviewPanelOf(tab: ReviewSubTab): ReviewGroupPanelId {
  return REVIEW_TAB_GROUPS.github.includes(tab) ? 'github' : 'review';
}

const BY_ID = new Map(TOOL_PANELS.map((p) => [p.id, p]));

/** The panel with this id, or undefined for an unknown id (e.g. from a URL). */
export function findToolPanel(id: string | null | undefined): ToolPanelDef | undefined {
  // SAFETY: a lookup miss is the answer for any string that is not an id.
  return id ? BY_ID.get(id as ToolPanelId) : undefined;
}

export function isRightToolPanelId(id: string | null | undefined): id is RightPanelId {
  return findToolPanel(id)?.location === 'right';
}

/** Every tool dock of the window (openspec `composed-views`). */
export type DockId =
  | RightPanelId
  | 'lanes'
  | 'files'
  | 'terminal'
  | 'browser'
  | 'desktop'
  | 'tests';

/** Where a dock opens: beside the main dock, under it, or in its place (tests). */
export type DockLocation = 'right' | 'bottom' | 'center';

/**
 * Who keeps a dock's open state. The right panels share `ui-store.openPanels`;
 * the terminal's is per project, the browser's per browser session, and the
 * lanes', files' and desktop's their own (each has its own dockview panel,
 * like the browser), so they keep their own stores (see `stores/dock-state.ts`).
 */
export type DockOwner = 'panels' | 'lanes' | 'files' | 'terminal' | 'browser' | 'desktop' | 'tests';

export interface ToolDockDef {
  id: DockId;
  location: DockLocation;
  owner: DockOwner;
  icon: LucideIcon;
  titleKey: string;
  titleFallback: string;
  altKey?: string;
  inRail: boolean;
  viewWide?: boolean;
  isAvailable: (ctx: ToolPanelContext) => boolean;
}

/** The project tools need a project and are not offered on a scratch thread. */
const projectTools = (ctx: ToolPanelContext) => !ctx.scratch && !!ctx.projectId;

/**
 * The catalog of every tool dock: the right panels above, the factory's
 * lanes, then the project files, the test runner, the terminal, the browser and the desktop. A view
 * lists the ones it accepts (`lib/views/registry.ts`).
 */
export const TOOL_DOCKS: readonly ToolDockDef[] = [
  ...TOOL_PANELS.map((p): ToolDockDef => ({ ...p, owner: 'panels' })),
  {
    // The issue factory's lanes. Its own dock with a tab, like the files, so it
    // can stay open beside the review panel.
    id: 'lanes',
    location: 'right',
    owner: 'lanes',
    // Not a branch icon: these are the issue factory's lanes, not git branches.
    icon: Route,
    titleKey: 'factoryView.factoryLanes',
    titleFallback: 'Factory lanes',
    inRail: true,
    // It lists the factory's own lanes: it needs no thread or project.
    viewWide: true,
    isAvailable: () => true,
  },
  {
    // The project's file tree. Its own dock with a tab, like the desktop, so it
    // can stay open beside the review panel.
    id: 'files',
    location: 'right',
    owner: 'files',
    icon: FolderTree,
    titleKey: 'projectFiles.title',
    titleFallback: 'Project Files',
    altKey: 'f',
    inRail: true,
    isAvailable: projectTools,
  },
  {
    id: 'tests',
    location: 'center',
    owner: 'tests',
    icon: FlaskConical,
    titleKey: 'tests.title',
    titleFallback: 'Tests',
    // It replaces the main dock; the workbench's launcher opens it.
    inRail: true,
    isAvailable: projectTools,
  },
  {
    id: 'terminal',
    location: 'bottom',
    owner: 'terminal',
    icon: Terminal,
    titleKey: 'terminal.toggle',
    titleFallback: 'Toggle Terminal',
    inRail: true,
    isAvailable: projectTools,
  },
  {
    id: 'browser',
    location: 'right',
    owner: 'browser',
    icon: Globe,
    titleKey: 'preview.browser',
    titleFallback: 'Browser',
    inRail: true,
    isAvailable: (ctx) => ctx.hasThread || !!ctx.projectId,
  },
  {
    // What the thread's agent does on the user's desktop (`funny_desktop`),
    // and the live view of the user's screen. Its own dock, beside the browser.
    id: 'desktop',
    location: 'right',
    owner: 'desktop',
    icon: Monitor,
    titleKey: 'desktopPanel.title',
    titleFallback: 'Desktop',
    inRail: true,
    isAvailable: (ctx) => ctx.hasThread,
  },
];

const DOCKS_BY_ID = new Map(TOOL_DOCKS.map((d) => [d.id, d]));

/** The dock with this id, or undefined for an unknown id. */
export function findToolDock(id: string | null | undefined): ToolDockDef | undefined {
  // SAFETY: a lookup miss is the answer for any string that is not an id.
  return id ? DOCKS_BY_ID.get(id as DockId) : undefined;
}

// ── The tool catalog (openspec `unified-tool-workbench`) ──────────────────────

/**
 * Every tool of the right workbench, one tab each. Replaces the right panels'
 * groups (`review`, `github`) and the side docks: each Git and GitHub tool is
 * its own tool, and the launcher, the shortcuts, `?panel=` and the menus all
 * open them through `openTool` (`components/workbench/workbench-controller.ts`).
 */
export type ToolId =
  | 'changes'
  | 'history'
  | 'stash'
  | 'worktrees'
  | 'prs'
  | 'actions'
  | 'merge-queue'
  | 'issues'
  | 'files'
  | 'browser'
  | 'desktop'
  | 'comments'
  | 'activity'
  | 'board'
  | 'lanes'
  | 'terminal'
  | 'tests';

/** The launcher's sections, in display order. */
export type ToolGroup = 'git' | 'github' | 'workspace' | 'thread' | 'factory';
export const TOOL_GROUPS: readonly ToolGroup[] = [
  'git',
  'github',
  'workspace',
  'thread',
  'factory',
];

/** Where a tool opens by default. `center` replaces the main dock (the test runner). */
export type ToolArea = 'right' | 'bottom' | 'center';

export interface ToolDef {
  id: ToolId;
  group: ToolGroup;
  icon: LucideIcon;
  /** i18n key of the title, and its English fallback. */
  titleKey: string;
  titleFallback: string;
  /** Extra words the launcher's search matches. */
  keywords: readonly string[];
  /** `multi`: every open makes a new tab (the terminal). The browser is the thread's one. */
  instances: 'singleton' | 'multi';
  /** Alt+<key> opens it; lower case. */
  altKey?: string;
  /** `?panel=<value>` opens it; the first is the canonical value, the rest legacy aliases. */
  urlParams: readonly string[];
  defaultArea: ToolArea;
  /** It lists the view's own data: available with nothing open. */
  viewWide?: boolean;
  /** The review sub-tab it was before the workbench (legacy store and `?tab=`). */
  legacyReviewTab?: ReviewSubTab;
  isAvailable: (ctx: ToolPanelContext) => boolean;
}

/** The git tools need a thread with git, or a project (or a board) with no thread open. */
const gitTools = (ctx: ToolPanelContext) =>
  ctx.canShowGit || (!ctx.hasThread && (ctx.board || (!!ctx.projectId && !ctx.scratch)));

export const TOOLS: readonly ToolDef[] = [
  {
    id: 'changes',
    group: 'git',
    icon: FileDiff,
    titleKey: 'workbench.tools.changes',
    titleFallback: 'Changes',
    keywords: ['diff', 'review', 'commit', 'stage', 'git'],
    instances: 'singleton',
    altKey: 'g',
    urlParams: ['changes', 'review'],
    defaultArea: 'right',
    legacyReviewTab: 'changes',
    isAvailable: gitTools,
  },
  {
    id: 'history',
    group: 'git',
    icon: History,
    titleKey: 'workbench.tools.history',
    titleFallback: 'History',
    keywords: ['log', 'graph', 'commits', 'git'],
    instances: 'singleton',
    urlParams: ['history', 'graph'],
    defaultArea: 'right',
    legacyReviewTab: 'graph',
    isAvailable: gitTools,
  },
  {
    id: 'stash',
    group: 'git',
    icon: Archive,
    titleKey: 'workbench.tools.stash',
    titleFallback: 'Stash',
    keywords: ['git'],
    instances: 'singleton',
    urlParams: ['stash'],
    defaultArea: 'right',
    legacyReviewTab: 'stash',
    isAvailable: gitTools,
  },
  {
    id: 'worktrees',
    group: 'git',
    icon: FolderGit2,
    titleKey: 'workbench.tools.worktrees',
    titleFallback: 'Worktrees',
    keywords: ['branches', 'git'],
    instances: 'singleton',
    urlParams: ['worktrees'],
    defaultArea: 'right',
    legacyReviewTab: 'worktrees',
    isAvailable: gitTools,
  },
  {
    id: 'prs',
    group: 'github',
    icon: GitPullRequest,
    titleKey: 'workbench.tools.prs',
    titleFallback: 'Pull Requests',
    keywords: ['pr', 'github', 'review'],
    instances: 'singleton',
    altKey: 'p',
    urlParams: ['prs', 'github'],
    defaultArea: 'right',
    legacyReviewTab: 'prs',
    isAvailable: gitTools,
  },
  {
    id: 'actions',
    group: 'github',
    icon: PlayCircle,
    titleKey: 'workbench.tools.actions',
    titleFallback: 'Actions',
    keywords: ['ci', 'checks', 'workflows', 'github'],
    instances: 'singleton',
    urlParams: ['actions', 'ci'],
    defaultArea: 'right',
    legacyReviewTab: 'ci',
    isAvailable: gitTools,
  },
  {
    id: 'merge-queue',
    group: 'github',
    icon: ListOrdered,
    titleKey: 'workbench.tools.mergeQueue',
    titleFallback: 'Merge queue',
    keywords: ['queue', 'merge', 'github', 'pr'],
    instances: 'singleton',
    urlParams: ['merge-queue'],
    defaultArea: 'right',
    isAvailable: gitTools,
  },
  {
    id: 'issues',
    group: 'github',
    icon: CircleDot,
    titleKey: 'workbench.tools.issues',
    titleFallback: 'Issues',
    keywords: ['github', 'bugs'],
    instances: 'singleton',
    urlParams: ['issues'],
    defaultArea: 'right',
    legacyReviewTab: 'issues',
    isAvailable: gitTools,
  },
  {
    id: 'files',
    group: 'workspace',
    icon: FolderTree,
    titleKey: 'workbench.tools.files',
    titleFallback: 'Project Files',
    keywords: ['tree', 'explorer'],
    instances: 'singleton',
    altKey: 'f',
    urlParams: ['files'],
    defaultArea: 'right',
    isAvailable: projectTools,
  },
  {
    id: 'browser',
    group: 'workspace',
    icon: Globe,
    titleKey: 'workbench.tools.browser',
    titleFallback: 'Browser',
    keywords: ['web', 'preview', 'url'],
    instances: 'singleton',
    urlParams: ['browser'],
    defaultArea: 'right',
    isAvailable: (ctx) => ctx.hasThread || !!ctx.projectId,
  },
  {
    id: 'desktop',
    group: 'workspace',
    icon: Monitor,
    titleKey: 'workbench.tools.desktop',
    titleFallback: 'Desktop',
    keywords: ['screen', 'apps'],
    instances: 'singleton',
    urlParams: ['desktop'],
    defaultArea: 'right',
    isAvailable: (ctx) => ctx.hasThread,
  },
  {
    id: 'terminal',
    group: 'workspace',
    icon: Terminal,
    titleKey: 'workbench.tools.terminal',
    titleFallback: 'Terminal',
    keywords: ['shell', 'console'],
    instances: 'multi',
    urlParams: ['terminal'],
    defaultArea: 'bottom',
    isAvailable: projectTools,
  },
  {
    id: 'tests',
    group: 'workspace',
    icon: FlaskConical,
    titleKey: 'workbench.tools.tests',
    titleFallback: 'Tests',
    keywords: ['playwright', 'runner', 'e2e'],
    instances: 'singleton',
    urlParams: ['tests'],
    defaultArea: 'center',
    isAvailable: projectTools,
  },
  {
    id: 'comments',
    group: 'thread',
    icon: MessageSquare,
    titleKey: 'workbench.tools.comments',
    titleFallback: 'Comments',
    keywords: ['notes', 'discussion'],
    instances: 'singleton',
    altKey: 'm',
    urlParams: ['comments'],
    defaultArea: 'right',
    isAvailable: (ctx) => ctx.hasThread && ctx.canShowComments,
  },
  {
    id: 'activity',
    group: 'thread',
    icon: Activity,
    titleKey: 'workbench.tools.activity',
    titleFallback: 'Activity',
    keywords: ['events', 'log', 'timeline'],
    instances: 'singleton',
    urlParams: ['activity'],
    defaultArea: 'right',
    isAvailable: () => true,
  },
  {
    // board-artifacts: a board a thread's agent drew, opened from its card.
    id: 'board',
    group: 'thread',
    icon: Presentation,
    titleKey: 'workbench.tools.board',
    titleFallback: 'Board',
    keywords: ['whiteboard', 'diagram', 'drawing', 'sequence', 'flow'],
    instances: 'singleton',
    urlParams: ['board'],
    defaultArea: 'right',
    isAvailable: (ctx) => ctx.hasThread,
  },
  {
    id: 'lanes',
    group: 'factory',
    icon: Route,
    titleKey: 'workbench.tools.lanes',
    titleFallback: 'Factory lanes',
    keywords: ['factory', 'lanes', 'delivery'],
    instances: 'singleton',
    urlParams: ['lanes'],
    defaultArea: 'right',
    viewWide: true,
    isAvailable: () => true,
  },
];

const TOOLS_BY_ID = new Map(TOOLS.map((tool) => [tool.id, tool]));
const TOOLS_BY_URL_PARAM = new Map(
  TOOLS.flatMap((tool) => tool.urlParams.map((param) => [param, tool] as const)),
);
const TOOLS_BY_LEGACY_TAB = new Map(
  TOOLS.flatMap((tool) => (tool.legacyReviewTab ? [[tool.legacyReviewTab, tool] as const] : [])),
);

/** The tool with this id, or undefined for any other string. */
export function findTool(id: string | null | undefined): ToolDef | undefined {
  // SAFETY: a lookup miss is the answer for any string that is not an id.
  return id ? TOOLS_BY_ID.get(id as ToolId) : undefined;
}

/** The tool a `?panel=` value names, legacy values (`review`, `github`) included. */
export function toolForUrlParam(value: string | null | undefined): ToolDef | undefined {
  return value ? TOOLS_BY_URL_PARAM.get(value) : undefined;
}

/** The tool a legacy review sub-tab (`?tab=`, the stored sub-tab) became. */
export function toolForReviewTab(tab: string | null | undefined): ToolDef | undefined {
  // SAFETY: a lookup miss is the answer for any string that is not a sub-tab.
  return tab ? TOOLS_BY_LEGACY_TAB.get(tab as ReviewSubTab) : undefined;
}

/** The tools available in `ctx`, in catalog order. */
export function availableTools(ctx: ToolPanelContext): ToolDef[] {
  return TOOLS.filter((tool) => tool.isAvailable(ctx));
}
