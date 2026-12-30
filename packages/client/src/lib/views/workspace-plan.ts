import { parseRoute } from '@/hooks/route-parser';
import { leftViewOf } from '@/lib/left-view';
import {
  pickLeavesOutPage,
  projectsOf,
  sameProjects,
  scopedViewOf,
  showsScope,
  withProjects,
} from '@/lib/project-scope';
import type { ToolId } from '@/lib/tool-panels/registry';

import { type ComposedViewId, type ViewDef, viewAcceptsTool } from './registry';

/**
 * What a composed view had when the user left it (openspec `composed-views`,
 * `unified-tool-workbench`): where it was and which tools were open.
 */
export interface ViewWorkspace {
  /** Path and search, as the router had them (org prefix included). */
  location: string;
  /** The tools open, in tab order. */
  tools: readonly ToolId[];
  /** The active workbench tool tab when the view was left, if any. */
  activeTool?: ToolId;
  /** Whether the right workbench was shown when the view was left. */
  shown?: boolean;
  /**
   * The view's default tools that were already opened for the user: a default
   * opens once, so closing it is remembered. Absent in a workspace saved
   * before the view had defaults.
   */
  defaults?: readonly ToolId[];
}

export type ViewWorkspaces = Partial<Record<ComposedViewId, ViewWorkspace>>;

export interface ViewEntry {
  /** The view the user was in before, or null on the first view of the session. */
  from: ViewDef | null;
  to: ViewDef;
  /** The saved workspace of `to`, if any. */
  saved: ViewWorkspace | undefined;
  /** Entered from the view switcher (not a link, a card or back / forward). */
  fromSwitcher: boolean;
  /** The current location is the view's home (no thread named in it). */
  atHome: boolean;
  /** The current location (path and search). */
  location: string;
  /** The tools open now. */
  open: readonly ToolId[];
  /** The projects the app is narrowed to now (none: every project). */
  pickedProjectIds: readonly string[];
}

export interface ViewEntryPlan {
  /** Replace the location with this one. */
  navigateTo?: string;
  openTools: ToolId[];
  closeTools: ToolId[];
  /** Focus this tool tab after restoring `openTools`, when saved. */
  focusTool?: ToolId;
  /** Restore the workbench's shown/hidden state for this view, when saved. */
  workbenchShown?: boolean;
}

const EMPTY: ViewEntryPlan = { openTools: [], closeTools: [] };

type Route = ReturnType<typeof parseRoute>;

/** Whether the route is a single view's (search, analytics, settings, …): no composed view owns it. */
function isSingleViewRoute(r: Route): boolean {
  return Boolean(
    r.globalSearch ||
    r.analytics ||
    r.artifacts ||
    r.workflows ||
    r.settingsPage ||
    r.preferencesPage ||
    r.addProject ||
    r.externalClaudeSessionId,
  );
}

/** The composed view the route's path names (null: the threads view's paths). */
function composedViewNamedBy(r: Route): ComposedViewId | null {
  if (r.inbox) return 'inbox';
  if (r.kanban) return 'kanban';
  if (r.factory) return 'factory';
  if (r.liveColumns) return 'grid';
  return null;
}

/**
 * Whether `location` can be saved as `view`'s location. A navigation away
 * from the inbox renders once with the new URL before the route sync clears
 * the inbox flag (`/analytics`, or the thread the user goes back to, while the
 * inbox is still the active view); that URL is not the inbox's and must not
 * overwrite it. The same goes for the search view (`/list`): saved as the
 * threads view's location, back from it would restore it and land on it again. A board's location names it (`/inbox`, `?left=inbox`).
 */
export function locationBelongsToView(view: ComposedViewId, location: string): boolean {
  const [path = '', query = ''] = location.split('?');
  const r = parseRoute(path);
  if (isSingleViewRoute(r)) return false;
  const named = composedViewNamedBy(r);
  const left = new URLSearchParams(query).get('left');
  if (view === 'inbox' || view === 'kanban' || view === 'factory')
    return named === view || (named === null && left === view);
  // The grid opens threads in its cells, never in the URL: only its own route
  // is its location. The start page (`/?projects=…`) is the threads view's.
  if (view === 'grid') return named === 'grid';
  return named === null && left === null;
}

/** The open tools that `view` does not accept. */
export function unacceptedTools(view: ViewDef, open: readonly ToolId[]): ToolId[] {
  return open.filter((tool) => !viewAcceptsTool(view, tool));
}

const queryOf = (location: string): string =>
  location.includes('?') ? location.slice(location.indexOf('?')) : '';

/**
 * Whether going back to `saved` keeps the project scope of `current`, the
 * location the view was entered at. On a scoped view (`/kanban`,
 * `/kanban?projects=a,b`) the query holds the scope the user picked: a saved
 * board of other projects, or of every project, would undo that pick, and so
 * would a thread of a project the pick leaves out (its page moves the scope
 * to it).
 */
function keepsProjectScope(saved: string, current: string): boolean {
  const here = parseRoute(current.split('?')[0] ?? current);
  if (!scopedViewOf(here)) return true;
  const picked = here.projectId ? [here.projectId] : projectsOf(queryOf(current));
  const there = parseRoute(saved.split('?')[0] ?? saved);
  if (scopedViewOf(there)) {
    const savedPick = there.projectId ? [there.projectId] : projectsOf(queryOf(saved));
    return sameProjects(savedPick, picked);
  }
  if (picked.length === 0) return true;
  return there.projectId !== null && picked.includes(there.projectId);
}

/**
 * Whether `saved` may be restored as the location of `view`. A board view
 * (kanban, factory, inbox) opens on its board: a thread (or a run) that was open beside
 * it is not brought back, or choosing the board would show that thread and
 * the user would have to choose the board again.
 */
function restoresLocation(view: ViewDef, saved: string): boolean {
  if (view.kind !== 'composed' || !view.board) return true;
  const [path = '', query = ''] = saved.split('?');
  return !parseRoute(path).threadId && !leftViewOf(path, query).runId;
}

/**
 * `saved` with the project scope of now. The threads and grid views carry the
 * scope in their URL, and a link that names projects sets it: restored as it
 * was saved, the location would bring back an older pick in every view. Null
 * when it is a page of a project the pick leaves out, which would move the
 * scope to that project.
 */
function inPickedScope(saved: string, picked: readonly string[]): string | null {
  const [path = ''] = saved.split('?');
  const route = parseRoute(path);
  if (pickLeavesOutPage(route, picked)) return null;
  return showsScope(route) ? path + withProjects(queryOf(saved), picked) : saved;
}

/**
 * The saved location to open instead of `location` on entering `to`, or null
 * to stay at `location`. It is not restored when it would change the project
 * scope the view is entered with (`keepsProjectScope`), nor when it is a
 * thread beside a board (`restoresLocation`).
 *
 * The view switcher asks this before it navigates, so choosing a view is one
 * navigation to where the view was left.
 */
export function restoredLocation(
  to: ViewDef,
  saved: ViewWorkspace | undefined,
  location: string,
  pickedProjectIds: readonly string[],
): string | null {
  if (to.kind !== 'composed' || !saved || saved.location === location) return null;
  if (!restoresLocation(to, saved.location)) return null;
  if (!keepsProjectScope(saved.location, location)) return null;
  // The projects the view's own link names win over the remembered ones.
  const named = projectsOf(queryOf(location));
  const back = inPickedScope(saved.location, named.length > 0 ? named : pickedProjectIds);
  return back === location ? null : back;
}

/**
 * What to do on entering a view. A single view does nothing (it shows no tool;
 * the open ones wait, hidden, for the next composed view). A composed view is
 * restored as it was left when it is entered from the view switcher or from a
 * single view; otherwise (a link, a card, back / forward, a first visit) the
 * URL wins and only the tools it does not accept close. Its tools always come
 * back; its location only when it is entered at its home from a single view
 * (`navigateTo`), since the switcher already navigated to it
 * (`restoredLocation`).
 */
export function planViewEntry(e: ViewEntry): ViewEntryPlan {
  if (e.to.kind !== 'composed') return EMPTY;
  const shown = e.saved?.defaults ?? [];
  const fresh = e.to.defaultTools.filter((tool) => !shown.includes(tool));
  const restore = !!e.saved && (e.fromSwitcher || e.from?.kind === 'single');
  if (!restore || !e.saved) {
    return {
      openTools: fresh.filter((tool) => !e.open.includes(tool)),
      closeTools: unacceptedTools(e.to, e.open),
    };
  }
  const saved = e.saved;
  const wanted = [
    ...saved.tools.filter((tool) => viewAcceptsTool(e.to, tool) && !fresh.includes(tool)),
    ...fresh,
  ];
  const plan: ViewEntryPlan = {
    openTools: wanted.filter((tool) => !e.open.includes(tool)),
    closeTools: e.open.filter((tool) => !wanted.includes(tool)),
  };
  if (saved.activeTool && wanted.includes(saved.activeTool)) {
    plan.focusTool = saved.activeTool;
  }
  if (saved.shown !== undefined) {
    plan.workbenchShown = saved.shown;
  }
  const back =
    !e.fromSwitcher && e.atHome
      ? restoredLocation(e.to, saved, e.location, e.pickedProjectIds)
      : null;
  if (back) plan.navigateTo = back;
  return plan;
}
