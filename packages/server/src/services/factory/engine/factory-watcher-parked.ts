/**
 * Parked runs of the issue-factory watcher (`factory-watcher.ts`): closes the
 * runs whose pull request a person finished outside the factory, and proves
 * the moved head of a run waiting on GitHub's auto-merge.
 *
 * @domain subdomain: Issue Factory
 * @domain type: app-service
 * @domain layer: application
 */

import {
  FACTORY_RUN_REASON_TEXT,
  encodeFactoryRunReason,
  proofFailedOnHeadReason,
  runChangeKind,
} from '@funny/shared/contracts/factory';
import type { RegressionProofOpts } from '@funny/workflows/compiler';
import type { Result } from 'neverthrow';

import { log } from '../../../lib/logger.js';
import { serverActivities } from '../../activities/server-activities.js';
import { runsPushedCommits } from '../../thread-waits/thread-waits.js';
import type { CiLimitPause } from '../admission/index.js';
import { loadFactoryFlow } from '../flow/index.js';
import {
  blockedAtHead,
  blockedByHostLimit,
  nextBlockedCiStep,
  prNumberOf,
  type BlockedCiStep,
  type FactoryPullState,
  type CiState,
  type FailingCheck,
  type HostAccessError,
} from '../host/index.js';
import {
  proofAllowsMerge,
  proofCheckOf,
  proofRecordOf,
  proveOnRunner,
  regressionTestRequired,
  withRefusal,
  type FactoryProofDeps,
} from '../proof/index.js';
import {
  createFactoryRunsRepository,
  factoryRunBranch,
  threadsOf,
  type FactoryRunView,
  type RegressionProofRecord,
} from '../runs/index.js';
import { type WatchedFactory } from '../settings/index.js';
import { proofPlanOf } from '../test-guard/index.js';
import { ciLimitPauseOf, refusedHoldEnd, type CiHold } from './factory-ci-limit.js';
import type { TickReads } from './factory-watcher-reads.js';
import {
  cleanupMergedFor,
  cleanupMergedOutsideFor,
  closeSupersededFor,
  type FactoryWatcherContext,
} from './factory-watcher-state.js';

/**
 * Close the parked runs whose pull request a person merged (or closed) outside
 * the factory, e.g. after the run waited for them at a CI check that could not
 * run: otherwise they stay "waiting for you" and hold their issue. Works for any
 * flow: a run with no recorded pull request (its flow has no `create_pr` step)
 * is looked up by its branch. Best effort: a pull request that cannot be read
 * now is looked at again on the next tick.
 *
 * Resolves the pause of the queue those runs call for: a run still parked at
 * CI by a GitHub limit says the repository's CI does not run (issue #823).
 */
export async function reconcileParked(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  reads: TickReads,
): Promise<CiLimitPause | null> {
  const { repo } = reads.reader;
  if (w.stopped) return null;
  const parked = await w.runs.awaitingPullRequest(factory.id);
  if (parked.isErr()) return w.ciLimits.get(factory.id)?.pause ?? null;
  const looks = new Map<string, CiHold>();
  const states = await pullStatesOf(w, factory, repo, parked.value);
  if (states !== 'unread') {
    const blockedCi = await blockedCiOf(w, factory, repo, parked.value, states);
    for (const run of parked.value) {
      looks.set(run.id, await reconcileRun(w, factory, reads, run, states, blockedCi));
    }
  }
  await cleanUpMergedOutside(w, factory, repo);
  return ciLimitPauseOf(w, factory.id, parked.value, looks);
}

/**
 * The state and head of every recorded pull request of the parked runs, in one
 * GitHub request (`pullStates`): read one by one, two dozen parked runs spent
 * the installation's 5,000 calls an hour every hour, and every other GitHub call
 * of the factory was refused. `null` when the port cannot read them together
 * (each run is then read alone); `'unread'` when GitHub did not answer (the next
 * tick looks again).
 */
async function pullStatesOf(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  parked: FactoryRunView[],
): Promise<Map<number, FactoryPullState> | null | 'unread'> {
  const pullStates = w.deps.github.pullRequests.pullStates;
  if (!pullStates) return null;
  const numbers = parked.flatMap((run) => {
    const number = prNumberOf(run.prUrl);
    return number === null ? [] : [number];
  });
  if (numbers.length === 0) return new Map();
  const read = await pullStates(
    { repo, userId: factory.userId, projectId: factory.projectId },
    numbers,
  );
  return read.isOk() ? read.value : 'unread';
}

/**
 * The CI of every parked run a GitHub limit blocked, still at its blocked
 * commit, in one GitHub request (`blockedCiStates`): read one by one, each
 * failing check's job, log and annotations of a dozen runs an exhausted
 * Actions budget had parked spent about 75 of the installation's calls a
 * minute. `null` when the port cannot read them together, or the pull
 * requests' heads are not known (each run is then read alone).
 */
async function blockedCiOf(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  parked: FactoryRunView[],
  states: Map<number, FactoryPullState> | null,
): Promise<Map<number, CiState> | null> {
  const read = w.deps.github.pullRequests.blockedCiStates;
  if (!read || !states) return null;
  const numbers = parked.flatMap((run) => {
    const number = prNumberOf(run.prUrl);
    const head = number === null ? undefined : states.get(number);
    return number !== null && head && blockedAtHead(run.failureReason, head.sha) ? [number] : [];
  });
  if (numbers.length === 0) return new Map();
  const ci = await read({ repo, userId: factory.userId, projectId: factory.projectId }, numbers);
  // Unread: an empty answer, so no run is read alone this tick either.
  return ci.isOk() ? ci.value : new Map();
}

/** At most this many ended runs are looked at per tick. */
const MERGED_OUTSIDE_BATCH = 10;
/** A run whose worktrees were kept (unsaved work) is looked at again after this long. */
const MERGED_OUTSIDE_RECHECK_MS = 60 * 60 * 1000;
/** When each ended run's pull request was last read, by run id. */
const mergedOutsideChecks = new Map<string, number>();

/**
 * Remove the worktrees of stopped or on-hold runs whose pull request a person
 * merged outside the factory (openspec worktree-setup-queue, D11), keeping any
 * with uncommitted changes or unpushed commits. The run's state does not
 * change. Best effort: an unreadable pull request or an offline runner leaves
 * them for a later tick.
 */
async function cleanUpMergedOutside(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
): Promise<void> {
  const ended = await w.runs.endedWithWorktrees(factory.id, MERGED_OUTSIDE_BATCH * 3);
  if (ended.isErr()) return;
  const now = Date.now();
  const due = ended.value
    .filter((run) => now - (mergedOutsideChecks.get(run.id) ?? 0) >= MERGED_OUTSIDE_RECHECK_MS)
    .slice(0, MERGED_OUTSIDE_BATCH);
  for (const run of due) {
    if (w.stopped) return;
    mergedOutsideChecks.set(run.id, now);
    const number = prNumberOf(run.prUrl);
    if (number === null) continue;
    const pr = await w.deps.github.pullRequests.prState({
      repo,
      number,
      userId: factory.userId,
      projectId: factory.projectId,
    });
    if (pr.isErr() || pr.value !== 'merged') continue;
    log.info('Issue factory removes the worktrees of a run merged outside the factory', {
      namespace: 'factory',
      factoryId: factory.id,
      runId: run.id,
      state: run.state,
      pullRequest: number,
    });
    await cleanupMergedOutsideFor(w.deps, factory.userId, threadsOf(run));
  }
}

/** A parked run whose pull request head needs its proof on GitHub. */
interface ParkedProofTarget {
  run: FactoryRunView;
  threadId: string;
  pr: { repo: string; number: number; userId: string; projectId: string };
  /** The pull request's head now. */
  sha: string;
  config: RegressionProofOpts;
  testRequired: boolean;
}

/** The flow's proof rules of a run, read from the default branch; null without rules. */
async function proofConfigOf(
  factory: WatchedFactory,
  reads: TickReads,
  run: FactoryRunView,
): Promise<RegressionProofOpts | null> {
  const flow = await loadFactoryFlow(run.flowName ?? factory.flowName, reads.flows);
  const config = flow.isOk() ? flow.value.regressionProof : undefined;
  return config && config.rules.length > 0 ? config : null;
}

/**
 * What to prove or publish for a run waiting on GitHub's auto-merge: its pull
 * request head when that is not the proved commit, or the proved commit when
 * its check never reached GitHub. Null when there is nothing to do, or
 * something could not be read (the next tick looks again).
 */
async function parkedProofTarget(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  reads: TickReads,
  run: FactoryRunView,
  number: number,
  head: FactoryPullState,
): Promise<ParkedProofTarget | null> {
  const { repo } = reads.reader;
  const threadId = run.threadIds[0];
  const proved = run.regressionProof;
  if (!threadId || !proved) return null;
  const pr = { repo, number, userId: factory.userId, projectId: factory.projectId };
  // Only while GitHub's auto-merge waits on it.
  const sha = head.autoMerge ? head.sha : null;
  if (!sha || (sha === proved.headSha && proved.checkPublished !== false)) return null;
  const config = await proofConfigOf(factory, reads, run);
  if (!config) return null;
  const testRequired = await parkedTestRequired(w, factory, repo, run, config);
  return testRequired === null ? null : { run, threadId, pr, sha, config, testRequired };
}

/**
 * Whether a parked run's issue needs a regression test, which decides its
 * check's conclusion. Null when the issue cannot be read: nothing is published
 * then (an unread label must not exempt it).
 */
async function parkedTestRequired(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  run: FactoryRunView,
  config: RegressionProofOpts,
): Promise<boolean | null> {
  if (run.issueNumber === null) return null;
  const reader = { repo, ownerId: factory.userId, projectId: factory.projectId };
  const issue = await w.deps.github.getIssue(reader, run.issueNumber);
  if (issue.isOk()) return regressionTestRequired(config, issue.value.labels ?? []);
  log.warn("Issue factory could not read a parked run's issue, its new head is not proved yet", {
    namespace: 'factory',
    runId: run.id,
    error: issue.error.message,
  });
  return null;
}

/** What a proof the runner could not pass says, stored so the same head is not looked at again. */
const PROOF_IMPOSSIBLE_FINDING =
  'Only tests changed, so they cannot fail without the change and no regression proof was run';

/** The record of a head whose proof cannot pass (`ProofPlan.impossible`): no proof is run. */
const impossibleProofOf = (sha: string, refusal: string | null): RegressionProofRecord => ({
  headSha: sha,
  verdict: 'fail',
  kind: 'behavior',
  finding: withRefusal(PROOF_IMPOSSIBLE_FINDING, refusal),
  ranAt: new Date().toISOString(),
});

/** Prove the target's head on the runner; null when there is no verdict of that commit. */
async function proveParkedHead(
  w: FactoryWatcherContext,
  target: ParkedProofTarget,
  proofDeps: FactoryProofDeps,
  signal: AbortSignal,
): Promise<RegressionProofRecord | null> {
  const { run, sha } = target;
  // A head this checkout lacks was pushed by someone else: fetched and run only in a sandbox.
  const fetchHead = await (w.deps.runsPushedCommits ?? runsPushedCommits)(target.threadId);
  const files = await w.deps.github.pullRequests.changedFiles(target.pr);
  const plan = proofPlanOf(
    runChangeKind(run).kind,
    target.config,
    files.isOk() ? files.value : null,
  );
  if (plan.impossible) return impossibleProofOf(sha, plan.refusal);
  const proof = await proveOnRunner(proofDeps, target.threadId, target.config, signal, {
    kind: plan.kind,
    headSha: sha,
    fetchHead,
  });
  // A verdict of another commit (or of none) says nothing about this head.
  const why =
    proof.kind === 'unavailable'
      ? proof.why
      : proof.result.headSha === sha
        ? null
        : `the runner proved ${proof.result.headSha || 'no commit'}`;
  if (proof.kind === 'unavailable' || why) {
    log.warn("Issue factory could not prove a parked run's new head", {
      namespace: 'factory',
      runId: run.id,
      headSha: sha,
      error: why,
    });
    return null;
  }
  return proofRecordOf(proof.result, plan.refusal);
}

/**
 * Record the proof of the target's head and publish its check. The record is
 * stored first, marked unpublished, and only while the run is still parked;
 * a publish that fails is tried again on a later tick without proving again.
 */
async function settleParkedProof(
  w: FactoryWatcherContext,
  target: ParkedProofTarget,
  proofDeps: FactoryProofDeps,
  repository: ReturnType<typeof createFactoryRunsRepository>,
  signal: AbortSignal,
): Promise<void> {
  const { run, sha } = target;
  const held = run.regressionProof?.headSha === sha ? run.regressionProof : null;
  const ran = held ? null : await proveParkedHead(w, target, proofDeps, signal);
  const proved =
    held ?? (ran && { ...ran, allowsMerge: proofAllowsMerge(ran, target.testRequired) });
  if (!proved) return;
  const reason = held ? run.failureReason : parkedFailureReason(target, proved);
  await publishParkedProof(w, target, repository, proved, reason);
}

/** Why a parked run cannot merge after `proved`, the proof of its new head; null when it can. */
function parkedFailureReason(target: ParkedProofTarget, proved: RegressionProofRecord) {
  if (proofAllowsMerge(proved, target.testRequired)) return null;
  if (proved.finding?.startsWith(PROOF_IMPOSSIBLE_FINDING)) {
    return FACTORY_RUN_REASON_TEXT['proof-impossible'];
  }
  return encodeFactoryRunReason(proofFailedOnHeadReason(target.sha, proved.finding));
}

/** Store the proof marked unpublished, publish its check, then mark it published. */
async function publishParkedProof(
  w: FactoryWatcherContext,
  target: ParkedProofTarget,
  repository: ReturnType<typeof createFactoryRunsRepository>,
  proved: RegressionProofRecord,
  reason: string | null,
): Promise<void> {
  const { run } = target;
  const stored = await repository.recordParkedProof(
    run.id,
    { ...proved, checkPublished: false },
    reason,
  );
  // Retried or taken over meanwhile (or not stored): its check is not this watcher's to publish.
  if (stored.isErr() || !stored.value) return;
  const published = await w.deps.github.pullRequests.publishProofCheck(
    target.pr,
    proofCheckOf(proved, target.testRequired),
  );
  if (published.isErr()) {
    log.warn('Issue factory could not publish the regression proof check', {
      namespace: 'factory',
      runId: run.id,
      headSha: target.sha,
      error: published.error.message,
    });
    return;
  }
  await repository.recordParkedProof(run.id, { ...proved, checkPublished: true }, reason);
}

/**
 * A run waiting on GitHub's auto-merge whose pull request head is no longer
 * the proved commit: prove the new head and publish its check, in the
 * background (one at a time per run). GitHub does not merge before that check
 * passes; a failing proof leaves a failing check and the finding on the run.
 */
async function reproveMovedHead(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  reads: TickReads,
  run: FactoryRunView,
  number: number,
  head: FactoryPullState,
): Promise<void> {
  if (w.reproving.has(run.id)) return;
  const repository = w.runs;
  const proofsFor = w.proofs;
  const target = await parkedProofTarget(w, factory, reads, run, number, head);
  if (!target || w.reproving.has(run.id)) return;
  const controller = new AbortController();
  w.reproving.set(run.id, controller);
  const proofDeps = proofsFor(factory.userId, target.threadId);
  void settleParkedProof(w, target, proofDeps, repository, controller.signal)
    .catch((cause: unknown) => {
      log.error("Issue factory failed while proving a parked run's new head", {
        namespace: 'factory',
        runId: run.id,
        headSha: target.sha,
        error: String(cause),
      });
    })
    .finally(() => w.reproving.delete(run.id));
}

/**
 * A run waiting on GitHub's auto-merge with no proof to hold it (its flow asks
 * for neither a review nor a proof) whose head is no longer the commit its
 * risk was classified for: auto-merge is turned off, and the run says why, so
 * a retry asks its gates about the new head. Resolves whether it did.
 * Only the factory's own auto-merge: its flow then ends with the run waiting
 * for no reason (`parked-ready`). A run that failed or is held says why, and an
 * auto-merge on its pull request is a person's.
 */
async function stopUnprovedAutoMerge(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  run: FactoryRunView,
  number: number,
  head: FactoryPullState,
): Promise<boolean> {
  if (!head.autoMerge || run.regressionProof) return false;
  if (run.state !== 'waiting_human' || run.failureReason) return false;
  if (!run.risk?.headSha || run.risk.headSha === head.sha) return false;
  const pullRequests = w.deps.github.pullRequests;
  const pr = { repo, number, userId: factory.userId, projectId: factory.projectId };
  const cancelled = await pullRequests.cancelMerge?.(pr);
  if (!cancelled || cancelled.isErr()) {
    log.warn("Issue factory could not turn off a moved head's auto-merge", {
      namespace: 'factory',
      runId: run.id,
      headSha: head.sha,
      error: cancelled ? cancelled.error.message : 'the host takes nothing back',
    });
    return false;
  }
  if (cancelled.value === 'merged') return false;
  await w.runs.recordParkedReason(
    run.id,
    `The pull request moved to ${head.sha} while GitHub waited to merge ${run.risk.headSha}: auto-merge was turned off. Retry the run to check the new commit.`,
  );
  return true;
}

/** The run's pull request number: the recorded one, else the one on its branch (then recorded). */
async function pullRequestOf(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  run: FactoryRunView,
): Promise<number | null> {
  const recorded = prNumberOf(run.prUrl);
  if (recorded !== null) return recorded;
  const found = await w.deps.github.findPullRequest(
    { repo, ownerId: factory.userId, projectId: factory.projectId },
    factoryRunBranch(run),
    'all',
  );
  if (found.isErr() || !found.value) return null;
  const saved = await w.runs.recordParkedPr(run.id, found.value.url);
  return saved.isOk() && saved.value ? found.value.number : null;
}

/** Close one parked run when its pull request is merged or closed; whether it holds the queue. */
async function reconcileRun(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  reads: TickReads,
  run: FactoryRunView,
  states: Map<number, FactoryPullState> | null,
  blockedCi: Map<number, CiState> | null,
): Promise<CiHold> {
  const { repo } = reads.reader;
  const number = await pullRequestOf(w, factory, repo, run);
  if (number === null) return 'unread';
  const pr = await pullStateOf(w, factory, repo, number, states);
  if (!pr) return 'unread';
  if (pr.state === 'open') {
    if (await stopUnprovedAutoMerge(w, factory, repo, run, number, pr)) return 'free';
    await reproveMovedHead(w, factory, reads, run, number, pr);
    return recoverBlockedCi(w, factory, repo, run, number, pr, blockedCi);
  }
  const closed = await w.runs.closeParked(run.id, pr.state);
  if (closed.isErr() || !closed.value) return 'free';
  log.info('Issue factory run closed: its pull request was finished outside the factory', {
    namespace: 'factory',
    factoryId: factory.id,
    runId: run.id,
    issue: run.issueNumber,
    pullRequest: pr.state,
  });
  if (pr.state !== 'merged') return 'free';
  await cleanupMergedFor(w.deps, factory.userId, threadsOf(run));
  await closeSupersededFor(w, factory, repo, run.id);
  return 'free';
}

/**
 * A parked run's pull request from the tick's batch read, else read alone (a
 * pull request found by its branch this tick, or a port without batch reads).
 * Null when it cannot be read now.
 */
async function pullStateOf(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  number: number,
  states: Map<number, FactoryPullState> | null,
): Promise<FactoryPullState | null> {
  const known = states?.get(number);
  if (known) return known;
  const pr = { repo, number, userId: factory.userId, projectId: factory.projectId };
  const github = w.deps.github.pullRequests;
  const state = await github.prState(pr);
  if (state.isErr()) return null;
  if (state.value !== 'open') return { state: state.value, sha: '', baseRef: '', autoMerge: false };
  const head = await github.pullHead(pr);
  return head.isOk() ? { state: 'open', ...head.value } : null;
}

/** Each parked run's last re-run of its blocked checks, by run id. */
const lastReruns = new Map<string, { at: number; refused: boolean }>();

/**
 * What a recovery step says of the queue: only checks that still do not run hold
 * it, and for a limited time when they could not be re-run (nothing would then
 * show that the limit was lifted).
 */
function holdOf(run: FactoryRunView, ci: CiState, step: BlockedCiStep): CiHold {
  if (step.kind === 'skip' || step.kind === 'resume') return 'free';
  if (ci.kind !== 'blocked' || !lastReruns.get(run.id)?.refused) return 'holds';
  return Date.now() < refusedHoldEnd(run) ? 'holds-for-now' : 'free';
}

/**
 * A run parked at CI that a GitHub limit kept from running: re-run its blocked
 * checks, then retry it at its CI step once they have a verdict again
 * (`factory-blocked-ci.ts`). Best effort: anything GitHub does not answer is
 * looked at again on the next tick. A run it still waits on holds the queue; one
 * it leaves to a person, or whose checks have a verdict, does not.
 */
async function recoverBlockedCi(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  run: FactoryRunView,
  number: number,
  head: FactoryPullState,
  blockedCi: Map<number, CiState> | null,
): Promise<CiHold> {
  if (run.state !== 'waiting_human' || !blockedByHostLimit(run.failureReason)) {
    lastReruns.delete(run.id);
    return 'free';
  }
  if (!blockedAtHead(run.failureReason, head.sha)) return 'free';
  const pr = { repo, number, userId: factory.userId, projectId: factory.projectId };
  const ci = await blockedCiStateOf(w, pr, blockedCi);
  if (!ci) return 'unread';
  const step = nextBlockedCiStep({
    reason: run.failureReason,
    head: head.sha,
    ci,
    lastRerunAt: lastReruns.get(run.id)?.at ?? null,
    now: Date.now(),
  });
  if (step.kind === 'rerun') await rerunBlockedChecks(w, factory, run, pr, step.checks);
  else if (step.kind === 'resume') await resumeAtCi(w, factory, run);
  return holdOf(run, ci, step);
}

/** A blocked run's CI from the tick's batch read, else read alone; null when unread now. */
async function blockedCiStateOf(
  w: FactoryWatcherContext,
  pr: { repo: string; number: number; userId: string; projectId: string },
  blockedCi: Map<number, CiState> | null,
): Promise<CiState | null> {
  if (blockedCi) return blockedCi.get(pr.number) ?? null;
  const ci = await w.deps.github.pullRequests.ciState(pr);
  return ci.isOk() ? ci.value : null;
}

/** A re-run the host may accept later (it did not answer, or its call limit is used up). */
const mayAcceptLater = (error: HostAccessError) =>
  error.failure === 'transient' || error.failure === 'rate-limited';

/**
 * Ask the host to re-run a parked run's blocked checks and remember whether it
 * took it: `refused` when it cannot or had no workflow run to re-run. A failure
 * that may pass changes nothing of what the last re-run said. Null: the host
 * re-runs nothing.
 */
async function askRerun(
  w: FactoryWatcherContext,
  run: FactoryRunView,
  pr: { repo: string; number: number; userId: string; projectId: string },
  checks: FailingCheck[],
): Promise<Result<number, HostAccessError> | null> {
  const last = { at: Date.now(), refused: lastReruns.get(run.id)?.refused ?? false };
  // Marked before the call: a refusal is not asked again on every tick.
  lastReruns.set(run.id, last);
  const rerun = (await w.deps.github.pullRequests.rerunBlockedChecks?.(pr, checks)) ?? null;
  if (!rerun) last.refused = true;
  else if (rerun.isOk()) last.refused = rerun.value === 0;
  else if (!mayAcceptLater(rerun.error)) last.refused = true;
  return rerun;
}

/** Re-run a parked run's blocked checks, and record what came of it. */
async function rerunBlockedChecks(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  run: FactoryRunView,
  pr: { repo: string; number: number; userId: string; projectId: string },
  checks: FailingCheck[],
): Promise<void> {
  const rerun = await askRerun(w, run, pr, checks);
  if (!rerun) return;
  if (rerun.isOk() && rerun.value === 0) {
    // Nothing was asked of the host: saying "re-ran" would be false.
    log.warn('Issue factory found no workflow run to re-run for the blocked checks', {
      namespace: 'factory',
      runId: run.id,
      pullRequest: pr.number,
      checks: checks.slice(0, 20).map((check) => ({ name: check.name, url: check.url ?? null })),
    });
    return;
  }
  const names = checks.map((check) => check.name).slice(0, 20);
  await (w.deps.activities ?? serverActivities).recordServerActivity(
    {
      kind: 'factory.ci_rerun',
      userId: factory.userId,
      projectId: factory.projectId,
      title: `Re-ran the checks a GitHub limit blocked on #${pr.number}`,
      input: { issueNumber: run.issueNumber ?? undefined, prNumber: pr.number, checks: names },
      origin: 'system',
    },
    rerun.isOk() ? { ok: true, effects: [] } : { ok: false, error: rerun.error.message },
  );
  if (rerun.isErr()) {
    log.warn('Issue factory could not re-run the checks a GitHub limit blocked', {
      namespace: 'factory',
      runId: run.id,
      pullRequest: pr.number,
      error: rerun.error.message,
    });
    return;
  }
  log.info('Issue factory re-ran the checks a GitHub limit blocked', {
    namespace: 'factory',
    runId: run.id,
    pullRequest: pr.number,
    workflowRuns: rerun.value,
  });
}

async function resumeAtCi(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  run: FactoryRunView,
): Promise<void> {
  if (!w.deps.resumeBlockedCi) return;
  const resumed = await w.deps.resumeBlockedCi(run);
  if (resumed) lastReruns.delete(run.id);
  log.info(
    resumed
      ? 'Issue factory resumed a run at CI after its blocked checks ran again'
      : 'Issue factory could not resume a run at CI: it waits for a person',
    { namespace: 'factory', factoryId: factory.id, runId: run.id, issue: run.issueNumber },
  );
}
