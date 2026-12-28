import type { GitStatusInfo } from '@funny/shared';
import { isWorktreeRemoved } from '@funny/shared/worktree-state';

import { gitApi } from '@/lib/api/git';
import { isWorktreeMissing } from '@/lib/diff-load-errors';
import { isScratch, runsInSandbox, sandboxSetupFailed } from '@/lib/thread-variant';

import type { DataLayer } from '../data-layer';
import { DataRequestError, unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';
import { heldProjectThreadIds, readThreadRow } from '../threads/read';
import type { CheckoutsView } from './checkouts';
import { branchKey } from './keys';
import {
  checkoutStatsId,
  getGitStatusData,
  nextStatusSeq,
  patchStatus,
  registeredThreadIds,
  resolveThreadScope,
  scopedProjectIds,
  scopeWidened,
  writeCheckoutStats,
  writeProjectStatus,
  writeStatuses,
} from './store';

/**
 * Git status requests. Each request kind is a query: concurrent callers share
 * the in-flight request, a fresh result (younger than `STATUS_FRESH_MS`) is
 * reused, and `force` cancels an in-flight request (aborting it through the
 * query signal) before asking again. Status is best-effort: failures are
 * swallowed (and reused like a result) and the previous rows stay.
 */

const STATUS_FRESH_MS = 5_000;

type Thread = {
  id: string;
  projectId: string;
  mode?: string | null;
  branch?: string | null;
  worktreePath?: string | null;
  baseBranch?: string | null;
  runtime?: string | null;
  isScratch?: boolean;
};

const projectKey = (projectId: string) => ['git-status', 'project', projectId] as const;
const threadKey = (key: string) => ['git-status', 'thread', key] as const;
const rootKey = (projectId: string) => ['git-status', 'root', projectId] as const;

/**
 * `queryFn` gets the write token reserved when the call was made: the query
 * function itself starts a microtask later, after events that arrived in
 * between, which must still win over this (older) response.
 */
async function request<Status>(
  layer: DataLayer,
  queryKey: readonly unknown[],
  force: boolean,
  queryFn: (signal: AbortSignal, seq: number) => Promise<Status>,
): Promise<void> {
  const seq = nextStatusSeq(getGitStatusData(layer));
  const { queryClient } = layer;
  if (force) await queryClient.cancelQueries({ queryKey, exact: true });
  await queryClient
    .fetchQuery({
      queryKey,
      staleTime: force ? 0 : STATUS_FRESH_MS,
      // A failure resolves too, so it is reused for the freshness period like
      // a success: a repeatedly failing status does not re-request on every call.
      queryFn: ({ signal }) =>
        queryFn(signal, seq).then(
          () => true,
          () => false,
        ),
    })
    .catch(() => undefined);
}

/** The branch key of a thread: the server's mapping, else computed from its row. */
function resolveBranchKey(threadId: string, layer: DataLayer): string | undefined {
  const mapped = getGitStatusData(layer).threadKeys.getSynced(threadId)?.branchKey;
  if (mapped) return mapped;
  const thread = readThreadRow(threadId, layer);
  return thread ? branchKey(thread) : undefined;
}

const scopeKey = (scope: string[] | 'all') => (scope === 'all' ? '' : scope.join(','));

/**
 * The runner answers a request with more ids for the whole project
 * (`MAX_SCOPED_THREAD_IDS`), and a URL of many hundreds is refused.
 */
const MAX_IDS_IN_REQUEST = 200;

function askStatuses(projectId: string, signal: AbortSignal, scope: string[] | 'all') {
  return unwrapResult(
    scope === 'all' || scope.length > MAX_IDS_IN_REQUEST
      ? gitApi.getGitStatuses(projectId, signal)
      : gitApi.getGitStatuses(projectId, signal, scope),
  );
}

/**
 * Bulk status for a project's threads (the sidebar badges). Asks only for the
 * threads mounted views registered, and nothing when no view shows any; a
 * widened scope bypasses the freshness period, since the last request did not
 * cover the newly visible threads.
 */
export function fetchForProject(
  projectId: string,
  force = false,
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  const data = getGitStatusData(layer);
  const asked = resolveThreadScope(projectId);
  if (!asked) return Promise.resolve();
  const widened = scopeWidened(data.fetchedScopeByProject.get(projectId), scopeKey(asked));
  return request(layer, projectKey(projectId), force || widened, async (signal, seq) => {
    // Read again when the request starts: views that registered in the same
    // tick share this one request, which must cover all of them.
    const resolved = resolveThreadScope(projectId) ?? asked;
    data.fetchedScopeByProject.set(projectId, scopeKey(resolved));
    const result = await askStatuses(projectId, signal, resolved);
    writeStatuses(data, result.statuses, seq);
  });
}

/** What moved in a repository, as a `git:refs-updated` event names it. */
export interface MovedRefs {
  branches: ReadonlySet<string>;
  /** Folder names of worktrees. */
  worktrees: ReadonlySet<string>;
}

const folderName = (path: string) => path.split(/[\\/]/).findLast(Boolean) ?? path;

/**
 * The threads on screen that a move can change: on one of the branches, based
 * on one, or in one of the worktrees (which may have left the thread's branch).
 * A thread whose row this session does not hold counts.
 */
export function shownThreadsOn(
  projectId: string,
  { branches, worktrees }: MovedRefs,
  layer: DataLayer = getDataLayer(),
): string[] {
  const ids = new Set(registeredThreadIds(projectId));
  if (resolveThreadScope(projectId) === 'all') {
    for (const id of heldProjectThreadIds(projectId, layer)) ids.add(id);
  }
  const moved = (ref: string | null | undefined) =>
    !!ref && branches.has(ref.replace(/^refs\/heads\//, ''));
  return [...ids].sort().filter((id) => {
    const thread = readThreadRow(id, layer);
    if (!thread) return true;
    // The project's bulk status never covers a sandbox thread.
    if (runsInSandbox(thread)) return false;
    if (thread.worktreePath && worktrees.has(folderName(thread.worktreePath))) return true;
    return moved(thread.branch) || moved(thread.baseBranch);
  });
}

/**
 * Ask again the status of some of a project's threads. A request of its own:
 * it neither cancels nor stands for the project's (`fetchForProject`), and the
 * other threads keep the status they have.
 */
export function refetchThreadStatuses(
  projectId: string,
  threadIds: string[],
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  const data = getGitStatusData(layer);
  const key = [...projectKey(projectId), 'threads', threadIds.join(',')];
  return request(layer, key, true, async (signal, seq) => {
    const result = await askStatuses(projectId, signal, threadIds);
    writeStatuses(data, result.statuses, seq);
  });
}

/**
 * Re-ask the bulk status of every project a mounted view shows. Nothing tells
 * the client when a pull request is merged or closed on GitHub, so a periodic
 * call keeps the sidebar, kanban and search PR badges from staying "open".
 */
export function refreshScopedProjects(layer: DataLayer = getDataLayer()): void {
  for (const projectId of scopedProjectIds()) void fetchForProject(projectId, false, layer);
}

/**
 * Threads whose worktree the runner reported removed (`409 worktree-missing`),
 * with the worktree path the thread had then. Their status is not asked again
 * until that path changes: the answer can only be the same refusal, and the
 * review pane, the grid and every git event re-asked it (28 refusals in 90
 * minutes for one thread while other threads were open).
 */
const missingWorktrees = new WeakMap<DataLayer, Map<string, string | null>>();

function missingWorktreesOf(layer: DataLayer): Map<string, string | null> {
  let missing = missingWorktrees.get(layer);
  if (!missing) {
    missing = new Map();
    missingWorktrees.set(layer, missing);
  }
  return missing;
}

/**
 * The status row of a thread whose checkout is gone: no counts, so the
 * numbers shown before go away (missing-worktree-state). The bulk status
 * answers the same row.
 */
function missingWorktreeStatus(threadId: string, bk: string): GitStatusInfo {
  return {
    threadId,
    branchKey: bk,
    state: 'clean',
    dirtyFileCount: 0,
    unpushedCommitCount: 0,
    unpulledCommitCount: 0,
    hasRemoteBranch: false,
    isMergedIntoBase: false,
    linesAdded: 0,
    linesDeleted: 0,
    worktreeMissing: true,
  };
}

/**
 * Ask the thread's status again even though its worktree was found missing:
 * a restore recreates it at the same path, which would not reset the memo.
 */
export function forgetMissingWorktree(threadId: string, layer: DataLayer = getDataLayer()): void {
  missingWorktreesOf(layer).delete(threadId);
}

/** Status of one thread; threads sharing a branch share the request and its freshness. */
export function fetchForThread(
  threadId: string,
  force = false,
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  // Scratch threads have no git working tree (the runner rejects with 400),
  // and a sandbox whose setup failed has no runner to answer.
  const thread = readThreadRow(threadId, layer);
  if (isScratch(thread) || sandboxSetupFailed(thread)) return Promise.resolve();
  // funny removed its worktree: the row says so, and the runner would refuse.
  if (isWorktreeRemoved(thread)) return Promise.resolve();
  const missing = missingWorktreesOf(layer);
  const worktreePath = thread?.worktreePath ?? null;
  if (missing.has(threadId)) {
    if (missing.get(threadId) === worktreePath) return Promise.resolve();
    missing.delete(threadId); // the thread got another checkout: ask again
  }
  const data = getGitStatusData(layer);
  const key = resolveBranchKey(threadId, layer) ?? `pending:${threadId}`;
  return request(layer, threadKey(key), force, async (signal, seq) => {
    const result = await gitApi.getGitStatus(threadId, signal);
    if (result.isErr()) {
      if (!isWorktreeMissing(result.error)) throw new DataRequestError(result.error);
      missing.set(threadId, worktreePath);
      writeStatuses(data, [missingWorktreeStatus(threadId, key)], seq);
      return;
    }
    const status = result.value;
    writeStatuses(data, [status], seq);
    // Requested before the branch key was known: the answer is fresh for the
    // real key too, so a sibling on the same branch reuses it.
    if (status.branchKey !== key) layer.queryClient.setQueryData(threadKey(status.branchKey), true);
  });
}

/**
 * Re-ask the status a review view shows, ignoring freshness (after a pull,
 * fetch, push or commit): the thread's, else the project root's.
 */
export function refreshGitStatus(
  threadId: string | null | undefined,
  projectModeId: string | null | undefined,
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  if (threadId) return fetchForThread(threadId, true, layer);
  if (projectModeId) return fetchProjectStatus(projectModeId, true, layer);
  return Promise.resolve();
}

/** Status of a project root (project-mode review pane). */
export function fetchProjectStatus(
  projectId: string,
  force = false,
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  const data = getGitStatusData(layer);
  return request(layer, rootKey(projectId), force, async (signal, seq) => {
    const status = await unwrapResult(gitApi.projectGitStatus(projectId, signal));
    writeProjectStatus(data, projectId, status, seq);
  });
}

/**
 * What is uncommitted in the checkouts of these branches: the ones no thread's
 * status covers (`readCheckoutChanges`), never another. `version` names the
 * commits they are on: at another one, a recent answer is not reused.
 */
export function fetchCheckoutStats(
  { threadId, projectModeId, repositoryKey }: CheckoutsView,
  branches: readonly string[],
  { version = '', force = false }: { version?: string; force?: boolean } = {},
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  if (branches.length === 0 || (!threadId && !projectModeId)) return Promise.resolve();
  const key = ['git-status', 'checkouts', repositoryKey, branches.join('\n'), version];
  return request(layer, key, force, async (signal, seq) => {
    const { stats } = await unwrapResult(
      threadId
        ? gitApi.getBranchUncommittedStats(threadId, signal, branches)
        : gitApi.projectBranchUncommittedStats(projectModeId ?? '', signal, branches),
    );
    const rows = branches.map((branch) => {
      // A branch that is not in the answer has a clean checkout.
      const found = stats.find((entry) => entry.branch === branch);
      return {
        id: checkoutStatsId(repositoryKey, branch),
        filesChanged: found?.filesChanged ?? 0,
        linesAdded: found?.linesAdded ?? 0,
        linesDeleted: found?.linesDeleted ?? 0,
      };
    });
    writeCheckoutStats(getGitStatusData(layer), rows, seq);
  });
}

/**
 * Make sure the listed threads have status, with ONE bulk request per project
 * that still has an uncovered branch: per-thread requests for worktree threads
 * (each with its own branch key) saturate the runner's data channel.
 */
export function ensureStatusForThreads(
  threads: readonly Thread[],
  layer: DataLayer = getDataLayer(),
): void {
  const { statuses } = getGitStatusData(layer);
  const projects = new Set<string>();
  for (const thread of threads) {
    if (isScratch(thread) || !thread.projectId) continue;
    // A project's bulk status never covers a sandbox thread (its checkout is
    // on its own runner); asking per thread would wake a stopped sandbox.
    if (runsInSandbox(thread)) continue;
    if (!statuses.getSynced(branchKey(thread))) projects.add(thread.projectId);
  }
  for (const projectId of projects) void fetchForProject(projectId, false, layer);
}

/**
 * `git:status` event: freshly computed server state. It takes the newest
 * token (wins over older in-flight requests) and makes the matching request
 * caches stale, so the next fetch asks again instead of reusing them.
 */
export function applyGitStatusEvent(
  statuses: readonly GitStatusInfo[],
  layer: DataLayer = getDataLayer(),
): void {
  const data = getGitStatusData(layer);
  writeStatuses(data, statuses, nextStatusSeq(data));
  markGitStatusStale(
    statuses.map((s) => s.branchKey),
    layer,
  );
}

/** Make the request caches behind these branch keys (and their projects) stale. */
export function markGitStatusStale(
  branchKeys: readonly string[],
  layer: DataLayer = getDataLayer(),
): void {
  const { queryClient } = layer;
  for (const bk of branchKeys) {
    void queryClient.invalidateQueries({ queryKey: threadKey(bk), refetchType: 'none' });
    // Branch keys are "projectId", "projectId:branch" or "wt:projectId:…".
    const projectId = bk.startsWith('wt:') ? bk.split(':')[1] : bk.split(':')[0];
    if (!projectId) continue;
    void queryClient.invalidateQueries({ queryKey: projectKey(projectId), refetchType: 'none' });
    void queryClient.invalidateQueries({ queryKey: rootKey(projectId), refetchType: 'none' });
  }
}

/** PR metadata discovered by the PR tab, written as a fresh status write. */
export function applyPRMetadata(
  threadId: string,
  pr: { prNumber: number; prUrl: string; prState: NonNullable<GitStatusInfo['prState']> },
  layer: DataLayer = getDataLayer(),
): void {
  const bk = resolveBranchKey(threadId, layer);
  if (!bk) return;
  patchStatus(getGitStatusData(layer), bk, {
    prNumber: pr.prNumber,
    prUrl: pr.prUrl,
    prState: pr.prState,
  });
}
