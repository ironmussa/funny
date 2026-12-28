import { parseRoute, type ParsedRoute } from '@/hooks/route-parser';
import { LEFT_VIEW_ROUTES, leftViewOf } from '@/lib/left-view';

/**
 * The project scope: the projects the app is narrowed to, or every project
 * (none picked). The global sidebar's project selector and the project filter
 * of the kanban board, the factory queue, the inbox, the thread list and
 * analytics are the same thing.
 *
 * - a scoped view (`/kanban`, `/factory`, `/inbox`, `/list`, `/analytics`): the
 *   URL alone decides the scope there. `/kanban` shows every project,
 *   `/kanban?projects=a,b` those two.
 * - the threads and grid views (`/`, `/projects/<id>`, `/projects/<id>/threads/<id>`,
 *   `/grid`): the URL shows the scope too (`?projects=a,b`), so every composed
 *   view's link carries it. A link that names projects sets the scope; a link
 *   that names none keeps the one remembered on the device and is rewritten to
 *   show it. The project in the path names the page's project, which is not a
 *   filter: the scope follows the page when it does not include that project.
 * - anything else (settings, designs, `/scratch/…`, preferences): the URL holds
 *   no scope; it is the one remembered on the device
 *   (`stores/sidebar-project-store.ts`), and follows a project's page the same way.
 *
 * Two older forms are rewritten: the project in a scoped view's path
 * (`/projects/<id>/kanban`) and `?project=<id>[,<id>]`.
 */

/** The query parameter a scoped view carries its projects in. */
export const PROJECTS_PARAM = 'projects';

/** The query parameter older links carry the project in. */
const LEGACY_PROJECT_PARAM = 'project';

/** A view that shows every project or some, by its query. */
export type ScopedView =
  | '/kanban'
  | '/factory'
  | '/inbox'
  | '/inbox/automations'
  | '/list'
  | '/analytics'
  | '/artifacts';

/** The scoped view a route shows, or null when it shows none. */
export function scopedViewOf(route: ParsedRoute): ScopedView | null {
  if (route.kanban) return '/kanban';
  if (route.factory) return '/factory';
  if (route.inboxAutomations) return '/inbox/automations';
  if (route.inbox) return '/inbox';
  if (route.globalSearch) return '/list';
  if (route.analytics) return '/analytics';
  if (route.artifacts) return '/artifacts';
  return null;
}

/**
 * Whether the route is a view of the threads or the grid, whose URL shows the
 * remembered scope (`?projects=`) without being its only source.
 */
export function showsScope(route: ParsedRoute): boolean {
  if (scopedViewOf(route) !== null) return false;
  if (route.liveColumns) return true;
  const projectPage =
    route.settingsPage === null &&
    !route.workflows &&
    route.designId === null &&
    !route.designsList;
  if (route.projectId !== null) return projectPage;
  // The start page (`/`): no other page flag set.
  return (
    projectPage &&
    route.threadId === null &&
    route.preferencesPage === null &&
    !route.addProject &&
    !route.scratchNew &&
    route.externalClaudeSessionId === null
  );
}

const idsOf = (value: string | null): string[] => [
  ...new Set((value ?? '').split(',').filter((id) => id !== '')),
];

/** The projects a query names: `?projects=`, or the older `?project=` when that is absent. */
export function projectsOf(search: string): string[] {
  const params = new URLSearchParams(search);
  return idsOf(params.get(PROJECTS_PARAM) ?? params.get(LEGACY_PROJECT_PARAM));
}

/** `search` naming `projectIds` (none: no parameter), without the older `?project=`. */
export function withProjects(search: string, projectIds: readonly string[]): string {
  const params = new URLSearchParams(search);
  params.delete(LEGACY_PROJECT_PARAM);
  if (projectIds.length > 0) params.set(PROJECTS_PARAM, projectIds.join(','));
  else params.delete(PROJECTS_PARAM);
  const next = params.toString();
  return next ? `?${next}` : '';
}

/** Whether two scopes name the same projects, in any order. */
export function sameProjects(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/**
 * The path of a scoped view for some projects (one id or a list), or for every
 * project (null, or none). `view` may carry a query (`/list?sort=updated`),
 * which is kept.
 */
export function scopedViewPath(view: string, projects: readonly string[] | string | null): string {
  const projectIds = projects === null ? [] : Array.isArray(projects) ? projects : [projects];
  const queryAt = view.indexOf('?');
  const pathname = queryAt === -1 ? view : view.slice(0, queryAt);
  return pathname + withProjects(queryAt === -1 ? '' : view.slice(queryAt), projectIds);
}

/**
 * The page of a project that was just added (created, initialized or cloned).
 * Its link names the project, so the scope becomes that project alone: left on
 * every project, the new one would be lost among the others.
 */
export function addedProjectPath(projectId: string): string {
  return `/projects/${projectId}${withProjects('', [projectId])}`;
}

/**
 * The pick after a thread was created in `projectId`: the pick with that
 * project added, so the new thread shows (null: unchanged, because every
 * project is picked or it is already in the pick). Unlike entering a
 * project's page, the other picked projects stay.
 */
export function pickWithCreatedThread(
  projectIds: readonly string[],
  projectId: string,
): string[] | null {
  if (projectIds.length === 0 || projectIds.includes(projectId)) return null;
  return [...projectIds, projectId];
}

/**
 * Where to go when the picked projects leave out the project of the page that
 * is open, so nothing of that project stays on screen: the board that was
 * beside the thread, for the pick; the same page of the one picked project
 * (its settings page, workflows, designs, or the project itself); or the
 * start (the workflows' project picker, from that view), when several are picked
 * and no board is open.
 */
export function pathForPick(
  pathname: string,
  search: string,
  projectIds: readonly string[],
): string {
  const beside = leftViewOf(pathname, search).view;
  if (beside !== 'threads') return scopedViewPath(LEFT_VIEW_ROUTES[beside], projectIds);
  const route = parseRoute(pathname);
  if (projectIds.length !== 1) return route.workflows ? '/workflows' : '/';
  const base = `/projects/${projectIds[0]}`;
  if (route.settingsPage) return `${base}/settings/${route.settingsPage}`;
  if (route.workflowsProjectId) return `${base}/workflows`;
  if (route.designsList || route.designId) return `${base}/designs`;
  return base;
}

/** Whether the page at `route` belongs to a project that the pick leaves out. */
export function pickLeavesOutPage(route: ParsedRoute, projectIds: readonly string[]): boolean {
  return route.projectId !== null && projectIds.length > 0 && !projectIds.includes(route.projectId);
}

interface SyncInput {
  /** The route of the current location. */
  route: ParsedRoute;
  search: string;
  /** The project in the path of the location seen before this one (null: none, or first load). */
  previousPathProjectId: string | null;
  storedProjectIds: readonly string[];
  /** The caller's projects, or null while they load. */
  knownProjectIds: ReadonlySet<string> | null;
}

export interface SyncDecision {
  /** The projects to remember, when they change. */
  storedProjectIds?: string[];
  /**
   * Where to go instead, when the URL changes: a path without the organization
   * prefix (null: the current one) and the search to give it.
   */
  redirect?: { path: string | null; search: string };
}

/** How the URL and the remembered projects agree after a navigation (see the rules above). */
export function decideProjectScopeSync(input: SyncInput): SyncDecision {
  const { route, search } = input;
  const view = scopedViewOf(route);
  const params = new URLSearchParams(search);
  const hasLegacy = params.has(LEGACY_PROJECT_PARAM);

  if (view) return decideScopedView(input, view, params, hasLegacy);
  if (showsScope(route)) return decideShownScope(input, params, hasLegacy);

  const decision: SyncDecision = {};
  // Outside the views that show it, the URL holds no scope: neither form of the parameter stays.
  if (hasLegacy || params.has(PROJECTS_PARAM)) {
    decision.redirect = { path: null, search: withProjects(search, []) };
  }
  const followed = followPage(input, input.storedProjectIds);
  if (followed) decision.storedProjectIds = followed;
  return decision;
}

/** A scoped view (`/kanban`, `/list`, …): its query is the scope, in the canonical form. */
function decideScopedView(
  input: SyncInput,
  view: NonNullable<ReturnType<typeof scopedViewOf>>,
  params: URLSearchParams,
  hasLegacy: boolean,
): SyncDecision {
  const { route, search, knownProjectIds } = input;
  const pathProjectId = route.projectId;
  // Which projects exist decides everything here: wait for them.
  if (!knownProjectIds) return {};
  // The older path form names one project and wins over the query.
  const wanted = pathProjectId !== null ? [pathProjectId] : projectsOf(search);
  const projectIds = wanted.filter((id) => knownProjectIds.has(id));
  const decision: SyncDecision = {};
  // The list of quick chats (`/list?scratch=1`) belongs to no project: the remembered ones stay.
  const scratchOnly = view === '/list' && params.get('scratch') === '1';
  const remembered = projectIds.length > 0 || !scratchOnly;
  if (remembered && !sameProjects(projectIds, input.storedProjectIds)) {
    decision.storedProjectIds = projectIds;
  }
  const canonical = withProjects(search, projectIds);
  // A project that is unknown, or named twice, is dropped from the link.
  const rewritten = canonical !== withProjects(search, idsOf(params.get(PROJECTS_PARAM)));
  if (pathProjectId !== null || hasLegacy || rewritten) {
    decision.redirect = { path: view, search: canonical };
  }
  return decision;
}

/**
 * The pick after entering a project's page that `projectIds` leave out: that
 * project alone (null: unchanged). Staying in the same project keeps the pick,
 * and so do a project's workflows: that view has its own project picker.
 */
function followPage(input: SyncInput, projectIds: readonly string[]): string[] | null {
  const pathProjectId = input.route.projectId;
  if (
    pathProjectId !== null &&
    !input.route.workflows &&
    projectIds.length > 0 &&
    !projectIds.includes(pathProjectId) &&
    input.previousPathProjectId !== pathProjectId &&
    input.knownProjectIds?.has(pathProjectId)
  ) {
    return [pathProjectId];
  }
  return null;
}

/** The threads and grid views: a scope in the URL sets it, none shows the remembered one. */
function decideShownScope(
  input: SyncInput,
  params: URLSearchParams,
  hasLegacy: boolean,
): SyncDecision {
  const { search, knownProjectIds } = input;
  // Which projects exist decides which ones the link keeps: wait for them.
  if (!knownProjectIds) return {};
  const named = hasLegacy || params.has(PROJECTS_PARAM);
  const wanted = named
    ? projectsOf(search).filter((id) => knownProjectIds.has(id))
    : input.storedProjectIds;
  const projectIds = followPage(input, wanted) ?? [...wanted];
  const decision: SyncDecision = {};
  if (!sameProjects(projectIds, input.storedProjectIds)) decision.storedProjectIds = projectIds;
  const canonical = withProjects(search, projectIds);
  if (canonical !== search) decision.redirect = { path: null, search: canonical };
  return decision;
}
