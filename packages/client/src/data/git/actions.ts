import type { GitStatusInfo } from '@funny/shared';
import { worktreeCheckoutKey, rootCheckoutKey } from '@funny/shared/git-checkout';

import { gitApi } from '@/lib/api/git';
import { isWorktreeMissing } from '@/lib/diff-load-errors';
import { isScratch, runsInSandbox, sandboxSetupFailed } from '@/lib/thread-variant';

import type { DataLayer } from '../data-layer';
import { DataRequestError, unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';
import { heldProjectThreadIds, readThreadRow } from '../threads/read';
import { checkoutsScope, type Checkout, type CheckoutsView } from './checkouts';
import { hasNoGitState, MISSING_CHECKOUT, type AnswerKind } from './entries';
import { comparisonKey, isAskedWithProject, threadCheckoutKey, type GitThread } from './keys';
import {
  registeredThreadIds,
  resolveThreadScope,
  scopeCovers,
  scopedProjectIds,
  scopeWidened,
} from './scopes';
import {
  getGitData,
  nextGitSeq,
  writeCheckout,
  writeProjectStatus,
  writePullRequest,
  writeStatuses,
} from './store';

/**
 * Git status requests, and which one answers a question (openspec
 * `git-repository-per-checkout`, D4). A project's threads are asked for
 * together; a request of its own is made only for what that one cannot answer:
 * a sandbox, another user's thread, an archived one, one that names no branch,
 * the folder of a project with no thread, a checkout no thread works in.
 *
 * Each request kind is a query: concurrent callers share the one in flight, a
 * fresh result (younger than `STATUS_FRESH_MS`) is reused, and `force` cancels
 * one in flight (aborting it through the query signal) before asking again.
 * Status is best-effort: failures are swallowed (and reused like a result) and
 * the entries stay as they were.
 */

const STATUS_FRESH_MS = 5_000;

const projectKey = (projectId: string) => ['git', 'project', projectId] as const;
const threadKey = (threadId: string) => ['git', 'thread', threadId] as const;
const rootKey = (projectId: string) => ['git', 'root', projectId] as const;

type Scope = string[] | 'all';

/** A project request being made, for the callers it also answers. */
interface ProjectAsk {
  seq: number;
  /** The threads it names; `null` until it starts, when it reads them. */
  scope: Scope | null;
  done: Promise<void>;
}

/** Threads asked for one by one in the same tick, sent together. */
interface ThreadBatch {
  ids: Set<string>;
  done: Promise<void>;
}

interface Planner {
  /** What the last request of each project named. */
  readonly askedScope: Map<string, Scope>;
  readonly asks: Map<string, ProjectAsk>;
  readonly batches: Map<string, ThreadBatch>;
  /**
   * Threads whose worktree the runner reported removed (`409 worktree-missing`),
   * with the worktree path the thread had then. Their status is not asked again
   * until that path changes: the answer can only be the same refusal, and the
   * review pane, the grid and every git event re-asked it (28 refusals in 90
   * minutes for one thread while other threads were open).
   */
  readonly missingWorktrees: Map<string, string | null>;
}

const planners = new WeakMap<DataLayer, Planner>();

function plannerOf(layer: DataLayer): Planner {
  let planner = planners.get(layer);
  if (!planner) {
    planner = {
      askedScope: new Map(),
      asks: new Map(),
      batches: new Map(),
      missingWorktrees: new Map(),
    };
    planners.set(layer, planner);
  }
  return planner;
}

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
  const seq = nextGitSeq(getGitData(layer));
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

/** Whether the project's last answer can still be reused. */
function hasFreshProjectAnswer(projectId: string, layer: DataLayer): boolean {
  const state = layer.queryClient.getQueryState(projectKey(projectId));
  if (!state || state.isInvalidated || state.dataUpdatedAt === 0) return false;
  return Date.now() - state.dataUpdatedAt < STATUS_FRESH_MS;
}

const scopeKey = (scope: Scope) => (scope === 'all' ? '' : scope.join(','));

/**
 * The runner answers a request with more ids for the whole project
 * (`MAX_SCOPED_THREAD_IDS`), and a URL of many hundreds is refused.
 */
const MAX_IDS_IN_REQUEST = 200;

function askStatuses(projectId: string, signal: AbortSignal, scope: Scope) {
  return unwrapResult(
    scope === 'all' || scope.length > MAX_IDS_IN_REQUEST
      ? gitApi.getGitStatuses(projectId, signal)
      : gitApi.getGitStatuses(projectId, signal, scope),
  );
}

/** Write an answer, and remember the worktrees it found gone. */
function record(
  statuses: readonly GitStatusInfo[],
  kind: AnswerKind,
  seq: number,
  layer: DataLayer,
): string[] {
  const { missingWorktrees } = plannerOf(layer);
  for (const { threadId, worktreeMissing } of statuses) {
    if (!worktreeMissing) missingWorktrees.delete(threadId);
    else missingWorktrees.set(threadId, readThreadRow(threadId, layer)?.worktreePath ?? null);
  }
  return writeStatuses(statuses, { kind, seq }, layer);
}

/**
 * The threads shown now that the project's last request, fresh or in flight,
 * did not name; `undefined` when there is no such request to add them to.
 */
function threadsToAdd(projectId: string, asked: Scope, layer: DataLayer): string[] | undefined {
  const { askedScope, asks } = plannerOf(layer);
  const last = askedScope.get(projectId);
  if (!last || last === 'all' || asked === 'all') return undefined;
  const ask = asks.get(projectId);
  // One that has not started reads the scope when it does: nothing to add.
  const answers = ask ? ask.scope !== null : hasFreshProjectAnswer(projectId, layer);
  return answers ? asked.filter((id) => !last.includes(id)) : undefined;
}

/**
 * Status of the threads of a project that mounted views show, in one request;
 * nothing when none shows any. Threads that appear while its last answer is
 * fresh or on its way are asked for alone: the others are known.
 */
export function fetchForProject(
  projectId: string,
  force = false,
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  const planner = plannerOf(layer);
  const asked = resolveThreadScope(projectId);
  if (!asked) return Promise.resolve();
  const last = planner.askedScope.get(projectId);
  const added = force ? undefined : threadsToAdd(projectId, asked, layer);
  if (added?.length) {
    planner.askedScope.set(projectId, [...(last ?? []), ...added].sort());
    return askThreads(projectId, added, false, layer);
  }
  const again = force || scopeWidened(last && scopeKey(last), scopeKey(asked));
  const reused = !again && hasFreshProjectAnswer(projectId, layer);
  // One already in flight answers this call too, unless it is asked again.
  const current = again ? undefined : planner.asks.get(projectId);
  if (current?.scope) return current.done;

  const ask: ProjectAsk = {
    seq: nextGitSeq(getGitData(layer)),
    scope: null,
    done: Promise.resolve(),
  };
  ask.done = request(layer, projectKey(projectId), again, async (signal, seq) => {
    // Read again when the request starts: views that registered in the same
    // tick share this one request, which must cover all of them.
    const scope = resolveThreadScope(projectId) ?? asked;
    ask.scope = scope;
    planner.askedScope.set(projectId, scope);
    const { statuses } = await askStatuses(projectId, signal, scope);
    record(statuses, 'project', seq, layer);
  }).finally(() => {
    if (planner.asks.get(projectId) === ask) planner.asks.delete(projectId);
  });
  if (!reused) planner.asks.set(projectId, ask);
  return ask.done;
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
  const moved = (ref: string | null | undefined) =>
    !!ref && branches.has(ref.replace(/^refs\/heads\//, ''));
  return shownThreads(projectId, layer, (thread) => {
    if (thread.worktreePath && worktrees.has(folderName(thread.worktreePath))) return true;
    return moved(thread.branch) || moved(thread.baseBranch);
  });
}

/** The threads on screen that work in one of these folders. */
export function shownThreadsIn(
  projectId: string,
  checkouts: ReadonlySet<string>,
  layer: DataLayer = getDataLayer(),
): string[] {
  return shownThreads(projectId, layer, (thread) =>
    checkouts.has(threadCheckoutKey(thread, layer.userId) ?? ''),
  );
}

function shownThreads(
  projectId: string,
  layer: DataLayer,
  concerns: (thread: GitThread) => boolean,
): string[] {
  const ids = new Set(registeredThreadIds(projectId));
  if (resolveThreadScope(projectId) === 'all') {
    for (const id of heldProjectThreadIds(projectId, layer)) ids.add(id);
  }
  return [...ids].sort().filter((id) => {
    const thread = readThreadRow(id, layer);
    if (!thread) return true;
    // The project's request never covers a sandbox thread.
    if (runsInSandbox(thread)) return false;
    return concerns(thread);
  });
}

/**
 * One request for some of a project's threads: it neither cancels nor stands
 * for the project's (`fetchForProject`), and the others keep their status.
 */
function askThreads(
  projectId: string,
  threadIds: readonly string[],
  force: boolean,
  layer: DataLayer,
): Promise<void> {
  const ids = [...threadIds].sort();
  const key = [...projectKey(projectId), 'threads', ids.join(',')];
  return request(layer, key, force, async (signal, seq) => {
    const { statuses } = await askStatuses(projectId, signal, ids);
    record(statuses, 'project', seq, layer);
  });
}

/** Ask again for threads a change concerns, with whatever else asks for them in this tick. */
export function refetchThreadStatuses(
  projectId: string,
  threadIds: readonly string[],
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  return askWithProject(projectId, threadIds, true, layer);
}

/**
 * Re-ask the status of every project a mounted view shows. Nothing tells the
 * client when a pull request is merged or closed on GitHub, so a periodic call
 * keeps the sidebar, kanban and search PR badges from staying "open".
 */
export function refreshScopedProjects(layer: DataLayer = getDataLayer()): void {
  for (const projectId of scopedProjectIds()) void fetchForProject(projectId, false, layer);
}

/**
 * Ask the thread's status again even though its worktree was found missing:
 * a restore recreates it at the same path, which would not reset the memo.
 */
export function forgetMissingWorktree(threadId: string, layer: DataLayer = getDataLayer()): void {
  plannerOf(layer).missingWorktrees.delete(threadId);
}

/**
 * Ask for threads their project's request can answer: with that request when one
 * is made in this same tick, is in flight or answered a moment ago; else with
 * the other threads asked for in this tick. After an action (`force`) only a
 * request made since then will do.
 */
function askWithProject(
  projectId: string,
  threadIds: readonly string[],
  force: boolean,
  layer: DataLayer,
): Promise<void> {
  const planner = plannerOf(layer);
  const batchKey = `${force ? 'forced' : 'read'} ${projectId}`;
  const open = planner.batches.get(batchKey);
  if (open) {
    for (const id of threadIds) open.ids.add(id);
    return open.done;
  }
  const since = nextGitSeq(getGitData(layer));
  const ids = new Set(threadIds);
  const send = async () => {
    // The views of one render ask one after another: hear them all first.
    await Promise.resolve();
    planner.batches.delete(batchKey);
    const ask = planner.asks.get(projectId);
    const answers = ask && (!force || ask.seq > since) ? ask : undefined;
    const answered = !force && hasFreshProjectAnswer(projectId, layer);
    const covered = (threadId: string) => {
      if (answers) {
        return scopeCovers(answers.scope ?? resolveThreadScope(projectId), threadId);
      }
      return answered && scopeCovers(planner.askedScope.get(projectId) ?? null, threadId);
    };
    const rest = [...ids].filter((threadId) => !covered(threadId));
    // The first question about a project: ask for all it shows, once.
    const shown = resolveThreadScope(projectId);
    const first = !force && !planner.askedScope.has(projectId);
    const askRest = () =>
      first && rest.every((threadId) => scopeCovers(shown, threadId))
        ? fetchForProject(projectId, false, layer)
        : askThreads(projectId, rest, force, layer);
    await Promise.all([
      answers && rest.length < ids.size ? answers.done : undefined,
      rest.length > 0 ? askRest() : undefined,
    ]);
  };
  const batch: ThreadBatch = { ids, done: send() };
  planner.batches.set(batchKey, batch);
  return batch.done;
}

/** Whether asking about the thread can only be refused, or has nothing to answer. */
function cannotAnswer(thread: GitThread, layer: DataLayer): boolean {
  // A sandbox whose setup failed has no runner. A removed worktree's row says so.
  if (sandboxSetupFailed(readThreadRow(thread.id, layer))) return true;
  return threadCheckoutKey(thread, layer.userId) === null;
}

/** Status of one thread. */
export function fetchForThread(
  threadId: string,
  force = false,
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  const thread = readThreadRow(threadId, layer);
  // No view shows a thread this session holds no row of.
  if (!thread || cannotAnswer(thread, layer)) return Promise.resolve();
  const { missingWorktrees } = plannerOf(layer);
  const worktreePath = thread.worktreePath ?? null;
  if (missingWorktrees.has(threadId)) {
    if (missingWorktrees.get(threadId) === worktreePath) return Promise.resolve();
    missingWorktrees.delete(threadId); // the thread got another checkout: ask again
  }
  if (isAskedWithProject(thread, layer.userId))
    return askWithProject(thread.projectId, [threadId], force, layer);
  return request(layer, threadKey(threadId), force, async (signal, seq) => {
    const result = await gitApi.getGitStatus(threadId, signal);
    if (result.isOk()) {
      record([result.value], 'folder', seq, layer);
      return;
    }
    if (!isWorktreeMissing(result.error)) throw new DataRequestError(result.error);
    record([{ threadId, branchKey: '', ...MISSING_CHECKOUT }], 'folder', seq, layer);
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

/** Status of a project's own folder (the project-mode review pane). */
export function fetchProjectStatus(
  projectId: string,
  force = false,
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  return request(layer, rootKey(projectId), force, async (signal, seq) => {
    const status = await unwrapResult(gitApi.projectGitStatus(projectId, signal));
    writeProjectStatus(projectId, status, seq, layer);
  });
}

/**
 * What is uncommitted in the checkouts no thread's status covers
 * (`readCheckoutChanges`), never another. `version` names the commits they are
 * on: at another one, a recent answer is not reused.
 */
export function fetchCheckoutStats(
  view: CheckoutsView,
  checkouts: readonly Checkout[],
  { version = '', force = false }: { version?: string; force?: boolean } = {},
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  const { threadId, projectModeId } = view;
  if (checkouts.length === 0 || (!threadId && !projectModeId)) return Promise.resolve();
  const scope = checkoutsScope(view, layer);
  const branches = checkouts.map(({ branch }) => branch);
  const key = ['git', 'checkouts', scope, branches.join('\n'), version];
  return request(layer, key, force, async (signal, seq) => {
    const { stats } = await unwrapResult(
      threadId
        ? gitApi.getBranchUncommittedStats(threadId, signal, branches)
        : gitApi.projectBranchUncommittedStats(projectModeId ?? '', signal, branches),
    );
    for (const { branch, path, isMain } of checkouts) {
      // A branch that is not in the answer has a clean checkout.
      const found = stats.find((entry) => entry.branch === branch);
      const { filesChanged = 0, linesAdded = 0, linesDeleted = 0 } = found ?? {};
      const at = isMain ? rootCheckoutKey(scope) : worktreeCheckoutKey(scope, path);
      const state = { branch, filesChanged, linesAdded, linesDeleted };
      writeCheckout(getGitData(layer), at, state, seq);
    }
  });
}

/**
 * Make sure the listed threads have status, with ONE request per project that
 * still has an unknown branch: per-thread requests saturate the runner's data
 * channel.
 */
export function ensureStatusForThreads(
  threads: readonly GitThread[],
  layer: DataLayer = getDataLayer(),
): void {
  const { comparisons } = getGitData(layer);
  const projects = new Set<string>();
  for (const thread of threads) {
    if (isScratch(thread) || !thread.projectId || hasNoGitState(thread, layer.userId)) continue;
    // A project's request never covers a sandbox thread (its checkout is on
    // its own runner); asking per thread would wake a stopped sandbox.
    if (runsInSandbox(thread)) continue;
    if (!comparisons.getSynced(comparisonKey(thread, layer.userId))) {
      projects.add(thread.projectId);
    }
  }
  for (const projectId of projects) void fetchForProject(projectId, false, layer);
}

/**
 * `git:status` event: what the runner just found in the threads' folders. It
 * takes the newest token (wins over older requests in flight) and makes the
 * answers kept for these projects stale, so the next fetch asks again.
 *
 * `prOnly`: only the pull request is new; the rest of the status is as old as
 * the request that looked it up, and must not replace a newer one.
 */
export function applyGitStatusEvent(
  statuses: readonly GitStatusInfo[],
  { prOnly = false }: { prOnly?: boolean } = {},
  layer: DataLayer = getDataLayer(),
): void {
  const news = prOnly
    ? statuses.filter((status) => !writePullRequest(status.threadId, status, layer))
    : statuses;
  const threadOf = (threadId: string) => readThreadRow(threadId, layer);
  if (news.length === 0) return;
  const seq = nextGitSeq(getGitData(layer));
  const elsewhere = record(news, 'folder', seq, layer);
  const projectIds = news.flatMap(({ threadId }) => threadOf(threadId)?.projectId ?? []);
  markGitStatusStale(projectIds, layer);
  // On another branch than its folder: only the project's request compares it.
  for (const threadId of elsewhere) {
    const projectId = threadOf(threadId)?.projectId ?? '';
    const shown = scopeCovers(resolveThreadScope(projectId), threadId);
    if (shown) void refetchThreadStatuses(projectId, [threadId], layer);
  }
}

/** Make the answers kept for these projects, and for their threads, stale. */
export function markGitStatusStale(
  projectIds: readonly string[],
  layer: DataLayer = getDataLayer(),
): void {
  const { queryClient } = layer;
  for (const projectId of new Set(projectIds)) {
    const threads = heldProjectThreadIds(projectId, layer).map(threadKey);
    for (const queryKey of [projectKey(projectId), rootKey(projectId), ...threads]) {
      void queryClient.invalidateQueries({ queryKey, refetchType: 'none' });
    }
  }
}

/** PR metadata discovered by the PR tab, written as a fresh status write. */
export function applyPRMetadata(
  threadId: string,
  pr: { prNumber: number; prUrl: string; prState: NonNullable<GitStatusInfo['prState']> },
  layer: DataLayer = getDataLayer(),
): void {
  writePullRequest(threadId, pr, layer);
}
