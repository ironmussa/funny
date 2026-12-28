import type { GitStatusInfo } from '@funny/shared';

import type { DataLayer } from '../data-layer';
import { createEntityStore, type EntityStore } from '../entities';
import { getDataLayer } from '../runtime';
import { statusEqual, type ProjectGitStatus } from './keys';

/**
 * Git status as four collections:
 * - statuses keyed by branch key (threads sharing a working state share one);
 * - the server's thread → branch key mapping;
 * - project-root status keyed by project id;
 * - the uncommitted changes of the checkouts no thread works in, which have no
 *   status (`checkouts.ts`), keyed by repository and branch.
 * They are fed by status requests (`actions.ts`) and `git:status` events.
 *
 * Several paths write the same branch row (a thread fetch, a project bulk
 * fetch, events), so every write carries a dispatch token and a row is only
 * overwritten by a newer token: a slow bulk fetch sent before a pull cannot
 * land after a forced post-pull fetch and pin a stale "behind" badge.
 */

export type StatusRow = GitStatusInfo & { id: string };
export type ThreadKeyRow = { id: string; branchKey: string };
export type ProjectStatusRow = ProjectGitStatus & { id: string };

type CheckoutStatsRow = {
  id: string;
  filesChanged: number;
  linesAdded: number;
  linesDeleted: number;
};

/** Git branch names never contain a newline. */
export const checkoutStatsId = (repositoryKey: string, branch: string) =>
  `${repositoryKey}\n${branch}`;

export interface GitStatusData {
  readonly statuses: EntityStore<StatusRow>;
  readonly threadKeys: EntityStore<ThreadKeyRow>;
  readonly projects: EntityStore<ProjectStatusRow>;
  readonly checkoutStats: EntityStore<CheckoutStatsRow>;
  /** Newest token that wrote each branch row / project row. */
  readonly appliedSeqByBranch: Map<string, number>;
  readonly appliedSeqByProject: Map<string, number>;
  readonly appliedSeqByCheckout: Map<string, number>;
  seq: number;
  /** Scope key ('' = whole project) of the last bulk fetch per project. */
  readonly fetchedScopeByProject: Map<string, string>;
}

export function getGitStatusData(layer: DataLayer = getDataLayer()): GitStatusData {
  return layer.own('git-status', () => {
    const data: GitStatusData = {
      statuses: createEntityStore<StatusRow>(layer, 'git-status'),
      threadKeys: createEntityStore<ThreadKeyRow>(layer, 'git-status-thread-keys'),
      projects: createEntityStore<ProjectStatusRow>(layer, 'git-status-projects'),
      checkoutStats: createEntityStore<CheckoutStatsRow>(layer, 'git-status-checkouts'),
      appliedSeqByCheckout: new Map(),
      appliedSeqByBranch: new Map(),
      appliedSeqByProject: new Map(),
      seq: 0,
      fetchedScopeByProject: new Map(),
    };
    return {
      value: data,
      dispose: () => {
        for (const store of [data.statuses, data.threadKeys, data.projects, data.checkoutStats]) {
          void store.collection.cleanup({ dependents: true }).catch(() => undefined);
        }
      },
    };
  });
}

/** Reserve the write token of a freshly dispatched request (or an event). */
export function nextStatusSeq(data: GitStatusData): number {
  return ++data.seq;
}

/** Claim a write for `seq`; false when a newer write already landed. */
function claim(map: Map<string, number>, key: string, seq: number): boolean {
  if (seq < (map.get(key) ?? 0)) return false;
  map.set(key, seq);
  return true;
}

/**
 * Write branch statuses dispatched at `seq` and their thread mappings. Stale
 * statuses are dropped (the mapping is stable and always kept); unchanged
 * ones keep their row reference so views do not re-render.
 */
export function writeStatuses(
  data: GitStatusData,
  statuses: readonly GitStatusInfo[],
  seq: number,
): void {
  const rows: StatusRow[] = [];
  const keys: ThreadKeyRow[] = [];
  for (const status of statuses) {
    const bk = status.branchKey;
    if (data.threadKeys.getSynced(status.threadId)?.branchKey !== bk) {
      keys.push({ id: status.threadId, branchKey: bk });
    }
    if (!claim(data.appliedSeqByBranch, bk, seq)) continue;
    const prev = data.statuses.getSynced(bk);
    if (!prev || !statusEqual(prev, status)) rows.push({ ...status, id: bk });
  }
  if (rows.length) data.statuses.upsert(rows);
  if (keys.length) data.threadKeys.upsert(keys);
}

export function writeProjectStatus(
  data: GitStatusData,
  projectId: string,
  status: ProjectGitStatus,
  seq: number,
): void {
  if (!claim(data.appliedSeqByProject, projectId, seq)) return;
  data.projects.upsert([{ ...status, id: projectId }]);
}

/** Write what a request dispatched at `seq` found in the checkouts it asked for. */
export function writeCheckoutStats(
  data: GitStatusData,
  rows: readonly CheckoutStatsRow[],
  seq: number,
): void {
  data.checkoutStats.upsert(
    rows.filter(
      (row) =>
        claim(data.appliedSeqByCheckout, row.id, seq) &&
        JSON.stringify(row) !== JSON.stringify(data.checkoutStats.getSynced(row.id)),
    ),
  );
}

/** Patch a branch row as a fresh write (e.g. PR metadata found by the PR tab). */
export function patchStatus(data: GitStatusData, bk: string, patch: Partial<GitStatusInfo>): void {
  const prev = data.statuses.getSynced(bk);
  if (!prev) return;
  const next = { ...prev, ...patch };
  if (statusEqual(prev, next)) return;
  if (!claim(data.appliedSeqByBranch, bk, nextStatusSeq(data))) return;
  data.statuses.upsert([next]);
}

// ── Thread scope ─────────────────────────────────────────────
// A project can hold thousands of threads while the sidebar shows a handful.
// Views register which threads they render; the bulk fetch asks the runner for
// just that union. A view that needs every thread (All threads, a board filtered
// by git state) registers 'all'. Views register by reading: see `hooks.ts`. No registration for a project = no view shows its
// threads, so nothing is requested: asking for the whole project then made the
// runner compute every thread of every loaded project on each connect.
export type GitStatusScope = Record<string, string[] | 'all'>;
const scopeByConsumer = new Map<string, GitStatusScope>();

/** Register (or replace) the threads a mounted view needs status for. */
export function setGitStatusScope(consumerId: string, scope: GitStatusScope): void {
  scopeByConsumer.set(consumerId, scope);
}

export function clearGitStatusScope(consumerId: string): void {
  scopeByConsumer.delete(consumerId);
}

/**
 * What to fetch for `projectId`: the sorted thread IDs mounted views show,
 * `'all'` when one of them needs the whole project, or `null` when no view
 * shows any of its threads.
 */
export function resolveThreadScope(projectId: string): string[] | 'all' | null {
  for (const scope of scopeByConsumer.values()) if (scope[projectId] === 'all') return 'all';
  const ids = registeredThreadIds(projectId);
  return ids.length > 0 ? ids : null;
}

/** The threads views named one by one, sorted; `'all'` names none. */
export function registeredThreadIds(projectId: string): string[] {
  const ids = new Set<string>();
  for (const scope of scopeByConsumer.values()) {
    const entry = scope[projectId];
    if (entry && entry !== 'all') for (const id of entry) ids.add(id);
  }
  return [...ids].sort();
}

/** The projects some mounted view registered threads (or 'all') of. */
export function scopedProjectIds(): string[] {
  const projects = new Set<string>();
  for (const scope of scopeByConsumer.values()) {
    for (const projectId of Object.keys(scope)) projects.add(projectId);
  }
  return [...projects].sort();
}

/** True when `next` asks for threads the previous fetch (`prev`) did not cover. */
export function scopeWidened(prev: string | undefined, next: string): boolean {
  if (prev === undefined) return true;
  if (prev === '') return false; // previous fetch covered the whole project
  if (next === '') return true;
  const covered = new Set(prev.split(','));
  return next.split(',').some((id) => !covered.has(id));
}

/** @internal Forget registered scopes (tests). */
export function resetGitStatusScopes(): void {
  scopeByConsumer.clear();
}
