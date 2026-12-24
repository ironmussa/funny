import type { GitStatusInfo } from '@funny/shared';
import type { DomainError } from '@funny/shared/errors';
import { isWorktreeRemoved } from '@funny/shared/worktree-state';

import { gitApi } from '@/lib/api/git';
import { isScratch, runsInSandbox, sandboxSetupFailed } from '@/lib/thread-variant';

import type { DataLayer } from '../data-layer';
import { DataRequestError, unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';
import { readThreadRow } from '../threads/read';
import { branchKey } from './keys';
import {
  getGitStatusData,
  nextStatusSeq,
  patchStatus,
  resolveThreadScope,
  scopedProjectIds,
  scopeWidened,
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
    const threadIds = resolved === 'all' ? null : resolved;
    data.fetchedScopeByProject.set(projectId, scopeKey(resolved));
    const result = threadIds
      ? await unwrapResult(gitApi.getGitStatuses(projectId, signal, threadIds))
      : await unwrapResult(gitApi.getGitStatuses(projectId, signal));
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

/** The runner's refusal for a thread whose worktree no longer exists. */
function isWorktreeMissing(error: DomainError): boolean {
  // The API client keeps the server's `code` on the error object it rejects with.
  return 'code' in error && error.code === 'worktree-missing';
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
