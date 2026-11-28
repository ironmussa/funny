import type { ParsedRoute } from '@/hooks/route-parser';

/**
 * The project scope: the one project the app is narrowed to, or every project.
 * The sidebar's project dropdown and the project filter of the kanban board,
 * the factory queue, the inbox, the thread list and analytics are the same
 * thing.
 *
 * In the URL the project always comes first, in the path:
 *
 * - a scoped view: `/kanban` shows every project, `/projects/<id>/kanban` one.
 *   The path alone decides the scope there.
 * - a project's own page (`/projects/<id>/threads/<id>`, settings, designs…):
 *   the path names the project the page belongs to. The scope follows it when
 *   a project is picked, and stays on every project otherwise.
 * - anything else (`/grid`, `/scratch/…`, preferences): the scope is the one
 *   remembered on the device (`stores/sidebar-project-store.ts`).
 *
 * `?project=<id>` is the old form: a link that still has it is rewritten.
 * `?project=a,b` stays, as the factory's filter on several projects (the scope
 * is then every project).
 */

/** The query parameter older links carry the project in. */
export const LEGACY_PROJECT_PARAM = 'project';

/** A view that shows every project or one, by its path without a project. */
export type ScopedView =
  | '/kanban'
  | '/factory'
  | '/inbox'
  | '/inbox/automations'
  | '/list'
  | '/analytics';

/** The scoped view a route shows, or null when it shows none. */
export function scopedViewOf(route: ParsedRoute): ScopedView | null {
  if (route.kanban) return '/kanban';
  if (route.factory) return '/factory';
  if (route.inboxAutomations) return '/inbox/automations';
  if (route.inbox) return '/inbox';
  if (route.globalSearch) return '/list';
  if (route.analytics) return '/analytics';
  return null;
}

/**
 * The path of a scoped view for one project, or for every project (null).
 * `view` may carry a query (`/list?sort=updated`), which is kept.
 */
export function scopedViewPath(view: string, projectId: string | null): string {
  return projectId ? `/projects/${projectId}${view}` : view;
}

/** The single project a `?project=` names, or null (absent, or a list of several). */
export function legacyProjectOf(search: string): string | null {
  const value = new URLSearchParams(search).get(LEGACY_PROJECT_PARAM);
  return value && !value.includes(',') ? value : null;
}

/** `search` without a single-project `?project=` (a list of several is kept). */
export function withoutLegacyProject(search: string): string {
  const params = new URLSearchParams(search);
  const value = params.get(LEGACY_PROJECT_PARAM);
  if (value !== null && !value.includes(',')) params.delete(LEGACY_PROJECT_PARAM);
  const next = params.toString();
  return next ? `?${next}` : '';
}

interface SyncInput {
  /** The route of the current location. */
  route: ParsedRoute;
  search: string;
  /** The project in the path of the location seen before this one (null: none, or first load). */
  previousPathProjectId: string | null;
  storedProjectId: string | null;
  /** The caller's projects, or null while they load. */
  knownProjectIds: ReadonlySet<string> | null;
}

export interface SyncDecision {
  /** The project to remember, when it changes. */
  storedProjectId?: string | null;
  /**
   * Where to go instead, when the URL changes: a path without the organization
   * prefix (null: the current one) and the search to give it.
   */
  redirect?: { path: string | null; search: string };
}

/** How the URL and the remembered project agree after a navigation (see the rules above). */
export function decideProjectScopeSync(input: SyncInput): SyncDecision {
  const { route, search, knownProjectIds } = input;
  const view = scopedViewOf(route);
  const legacy = legacyProjectOf(search);
  const cleanSearch = withoutLegacyProject(search);
  const pathProjectId = route.projectId;

  if (view) {
    // Which projects exist decides everything here: wait for them.
    if (!knownProjectIds) return {};
    const wanted = pathProjectId ?? legacy;
    const projectId = wanted !== null && knownProjectIds.has(wanted) ? wanted : null;
    const decision: SyncDecision = {};
    // The list of quick chats (`/list?scratch=1`) belongs to no project: the remembered one stays.
    const scratchOnly = view === '/list' && new URLSearchParams(search).get('scratch') === '1';
    if (projectId !== null || !scratchOnly) decision.storedProjectId = projectId;
    if (projectId !== pathProjectId || legacy !== null) {
      decision.redirect = { path: scopedViewPath(view, projectId), search: cleanSearch };
    }
    return decision;
  }

  const decision: SyncDecision = {};
  if (legacy !== null) decision.redirect = { path: null, search: cleanSearch };
  // Entering another project's page with a project picked: the pick follows.
  if (
    pathProjectId !== null &&
    input.storedProjectId !== null &&
    input.storedProjectId !== pathProjectId &&
    input.previousPathProjectId !== pathProjectId &&
    knownProjectIds?.has(pathProjectId)
  ) {
    decision.storedProjectId = pathProjectId;
  }
  return decision;
}
