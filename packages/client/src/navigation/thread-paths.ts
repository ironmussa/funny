/**
 * Path builders for thread routes.
 *
 * A thread opens in the grid view (`/threads?thread=<id>`): UI code that needs
 * a thread URL — `navigate(...)`, `<Link to={...} />`, `href={...}` — MUST go
 * through `buildThreadPath` instead of hand-rolling
 * `/projects/${projectId}/threads/${id}`, which opens the single thread view.
 * Only a board view that shows a thread beside itself (inbox, kanban, factory)
 * uses the detail path, through `buildThreadDetailPath`.
 *
 * Part of the route-driven-threads migration — see
 * `docs/rfc/route-driven-threads.md`.
 */

import type { Thread } from '@funny/shared';

import { gridThreadPath } from '@/lib/grid-url';
import { getThreadRoute } from '@/lib/thread-variant';
import { buildPath } from '@/lib/url';

/** The minimal thread shape needed to build a detail route. */
export type ThreadRouteTarget = Pick<Thread, 'id' | 'projectId' | 'isScratch'>;

/** App-internal, org-prefixed path that opens the thread in the grid view. */
export function buildThreadPath(thread: Pick<Thread, 'id'>): string {
  return buildPath(gridThreadPath(thread.id));
}

/**
 * App-internal, org-prefixed path to a thread's detail route, for a board view
 * that shows the thread beside itself (`?left=<view>`).
 * Scratch threads → `/scratch/:id`; normal → `/projects/:projectId/threads/:id`.
 */
export function buildThreadDetailPath(thread: ThreadRouteTarget): string {
  return buildPath(getThreadRoute(thread));
}
