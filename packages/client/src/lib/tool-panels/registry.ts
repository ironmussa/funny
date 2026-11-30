import {
  Activity,
  FlaskConical,
  FolderGit2,
  FolderTree,
  GitPullRequest,
  Globe,
  type LucideIcon,
  MessageSquare,
  Monitor,
  Route,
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
    // It replaces the main dock; its rail icon opens and leaves it (`ToolRail`).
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
