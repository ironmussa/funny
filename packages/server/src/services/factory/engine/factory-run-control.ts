/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * A member's controls over their factory's runs (issue-factory phase 4):
 *
 * - **Stop** a run: it becomes `stopped`, its flow stops in this process and
 *   its running agent threads are stopped on the enabler's runner. A run the
 *   factory took by its label has the label taken off its issue, so automatic
 *   mode does not take it again.
 * - **Retry** a failed or parked run: it goes back in flight on the same
 *   branch and pull request, when the factory has a free slot (`maxConcurrent`,
 *   checked in the same step as the write); otherwise it waits at the head of
 *   the queue for the next one. A completed implement step is kept (its thread
 *   replays); every later step runs again, so a CI fix loop gets its fixes
 *   back. A "no change" run keeps nothing: a new agent implements the issue.
 *   The threads a retry does not keep are archived, so the list does not
 *   show the old failed thread next to the new one with the same title.
 * - **Split** a run parked because its issue is too large: the parts triage
 *   proposed are opened as issues and queued, and the run ends `done`.
 * - **Approve the merge** of a run held because its change is high risk: the
 *   member's approval of that head commit is recorded, and the run is retried.
 *   The merge gate lets only the approved commit through, or a merge of it
 *   with the base that settled nothing (the approval is carried with the
 *   review and the proof); any other push needs a new approval. Every other
 *   gate (review, proof, CI) still applies.
 * - **Take over** a run: a member follows up on the run's last agent thread;
 *   when that thread completes again, a failed or parked run goes back in
 *   flight with all its steps replayed, so the flow continues from that step
 *   with the member's input (`onFactoryThreadTerminal`).
 *
 * The caller (the tRPC port) has checked `steer` and that the factory is
 * theirs; here a run must belong to that factory.
 */

import {
  contractOf,
  decodeFactoryRunReason,
  FACTORY_ON_HOLD_LABEL,
  FACTORY_RUN_CONTROL_REFUSALS,
  FACTORY_RUN_PARKED_BEFORE_WORK_STATES,
  isFactoryRunAwaitingApproval,
  offeredFactoryRunControls,
  type FactoryRunControl,
  type FactoryRunReasonKind,
  implementingThreadOf,
  isBehaviorNeutralLintCleanup,
  type FactoryChangeKind,
  type FactoryRiskWaiver,
} from '@funny/shared/contracts/factory';
import { FACTORY_GATES } from '@funny/shared/contracts/factory-gate-outcomes';
import { errorMessage } from '@funny/shared/errors';
import { and, eq, inArray } from 'drizzle-orm';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../../db/index.js';
import { threads } from '../../../db/schema.js';
import { log } from '../../../lib/logger.js';
import { signalThreadTerminal } from '../../thread-waits/thread-waits.js';
import { prNumberOf, type FactoryCloseOutcome, type FactoryPullRequestRef } from '../host/index.js';
import { isProofReason } from '../proof/index.js';
import { createSpecControls, onFactorySpecTurn, releaseSpecOf } from '../roles/index.js';
import {
  factoryRunBranch,
  RETRYABLE_STATES,
  createFactoryRunsRepository,
  HIGH_RISK_HOLD,
  noteGateResolution,
  threadsOf,
  type FactoryRunView,
  type FactoryRunControlError,
} from '../runs/index.js';
import { getWatchedFactory } from '../settings/index.js';
import { NO_CHANGE_REASON, NOT_PUSHED_REASON } from './factory-action-provider.js';
import { forgetOwnerFollowUp, ownerFollowUpAt } from './factory-follow-ups.js';
import { moveOffMissingBase } from './factory-missing-base.js';
import { replacedPullRequest, type ReplacedPullRequest } from './factory-replaced-pr.js';
import { retryResumesAtCi, type ReadPullHead } from './factory-retry-resume.js';
import {
  archiveReplacedFactoryThreads,
  freeRunBranchForRetry,
  stopFactoryThreads,
  type KeptWorktree,
} from './factory-thread-requests.js';
import { processFactoryEngine, type FactoryEngine } from './factory-watcher.js';

export type { FactoryRunControlError } from '../runs/index.js';

/** What a retry may do to the worktrees of the run's earlier attempt. */
export interface FactoryRetryOptions {
  /** Remove them even with uncommitted changes (the member confirmed it). */
  discardUnsaved?: boolean;
}

/** The refusal of an approval that names another commit than the held one. */
const HELD_COMMIT_CHANGED =
  'The change was updated after you opened it. Reload and review the new commit.';

const notFound: FactoryRunControlError = { kind: 'not-found', message: 'Run not found' };
const storage = (error: { message: string }): FactoryRunControlError => ({
  kind: 'storage',
  message: error.message,
});

/** Runs parked before any work (on their issue or their spec): a retry triages them again. */
const PARKED_BEFORE_WORK: ReadonlySet<string> = new Set(FACTORY_RUN_PARKED_BEFORE_WORK_STATES);

/**
 * `run` when it offers `control` now (`offeredFactoryRunControls`, the same
 * answer the board and the agent's tools were sent), else refused with that
 * control's one message. The compare-and-set that follows still guards a run
 * that moved meanwhile.
 */
function offering(
  control: Exclude<FactoryRunControl, 'close-replaced-pr'>,
  run: FactoryRunView,
): ResultAsync<FactoryRunView, FactoryRunControlError> {
  // Whether a newer run replaced it matters to `close-replaced-pr` only.
  return offeredFactoryRunControls(run, { replacement: null }).includes(control)
    ? okAsync(run)
    : errAsync({ kind: 'conflict', message: FACTORY_RUN_CONTROL_REFUSALS[control] });
}

/** Look at the factory now; the request does not wait for the tick. */
function wake(engine: FactoryEngine, factoryId: string): void {
  void engine.poke(factoryId).catch((cause: unknown) =>
    log.error('Issue factory poke failed', {
      namespace: 'factory',
      factoryId,
      error: errorMessage(cause),
    }),
  );
}

/**
 * A stopped run (or one taken out of the queue) that the factory took by its
 * label: take the label off the issue, so automatic mode does not queue it
 * again at the next poll. A person
 * who wants it run again puts the label back (or retries the run). Best
 * effort: the stop has happened either way, and a failure is logged.
 */
export async function releaseStoppedIssue(
  run: FactoryRunView,
  engine: FactoryEngine = processFactoryEngine,
): Promise<void> {
  if (run.source !== 'label') return;
  await relabelRunIssue(engine, run, (label) => (label ? { remove: label } : null), 'stopped');
}

/**
 * Swap labels on a run's issue as its factory's enabler: `labels` gets the
 * factory's trigger label (empty when it has none) and answers what to
 * remove and add, or null for nothing. Best effort: the run's change has
 * happened either way, and a failure is logged.
 */
async function relabelRunIssue(
  engine: FactoryEngine,
  run: FactoryRunView,
  labels: (factoryLabel: string) => { remove?: string; add?: string } | null,
  why: 'stopped' | 'put on hold' | 'released' | 'retried',
): Promise<void> {
  if (run.issueNumber === null) return;
  const factory = await getWatchedFactory(run.factoryId);
  const port = engine.github();
  const swap = factory ? labels(factory.label ?? '') : null;
  if (!factory || !port || !swap) return;
  const target = await engine.checkTarget(factory);
  if (!target || 'reason' in target) return;
  const reader = { repo: target.repo, ownerId: factory.userId, projectId: factory.projectId };
  const relabelled = await port.relabelIssue(reader, run.issueNumber, swap);
  if (relabelled.isErr()) {
    log.warn(`Issue factory could not relabel the issue of a run ${why}`, {
      namespace: 'factory',
      runId: run.id,
      issue: run.issueNumber,
      error: relabelled.error.message,
    });
  }
}

/**
 * A run put on hold: its issue gets the on-hold label and loses the
 * factory's trigger label, so neither this factory (which also skips issues
 * carrying the on-hold label) nor a person reading GitHub takes it as ready.
 */
const markIssueOnHold = (engine: FactoryEngine, run: FactoryRunView) =>
  relabelRunIssue(
    engine,
    run,
    (label) => ({ ...(label && { remove: label }), add: FACTORY_ON_HOLD_LABEL }),
    'put on hold',
  );

/**
 * A stopped run a member retries: a run the factory took by its label gets
 * the label back (Stop took it off), or the watcher drops it from the queue
 * at its next poll. Best effort, like taking it off.
 */
async function relabelRetriedIssue(engine: FactoryEngine, run: FactoryRunView): Promise<void> {
  if (run.state !== 'stopped' || run.source !== 'label') return;
  await relabelRunIssue(engine, run, (label) => (label ? { add: label } : null), 'retried');
}

/**
 * A run released from hold: the on-hold label comes off its issue, and a run
 * the factory took by its label gets the label back (the watcher drops a
 * labelled run from its queue when its issue no longer carries the label).
 */
const unmarkIssueOnHold = (engine: FactoryEngine, run: FactoryRunView) =>
  relabelRunIssue(
    engine,
    run,
    (label) => ({
      remove: FACTORY_ON_HOLD_LABEL,
      ...(run.source === 'label' && label && { add: label }),
    }),
    'released',
  );

/**
 * A run's pull request as its factory's enabler reaches it, or null when the
 * factory, its repository or the GitHub side cannot be resolved now. Only the
 * repository is resolved, never whether the factory's threads could start
 * (`checkTarget`): a Stop must take back a pending merge while the enabler's
 * sandboxes are down.
 */
async function replacedPullRequestRef(
  engine: FactoryEngine,
  run: FactoryRunView,
  replaced: Pick<ReplacedPullRequest, 'number' | 'branch'>,
): Promise<FactoryPullRequestRef | null> {
  const factory = await getWatchedFactory(run.factoryId);
  const github = engine.github();
  if (!factory || !github) return null;
  const repo = await github.resolveRepo(factory.userId, factory.projectId);
  if (!repo) return null;
  return {
    repo,
    number: replaced.number,
    branch: replaced.branch,
    userId: factory.userId,
    projectId: factory.projectId,
  };
}

/** The head commit of the run's own pull request now, as its enabler reads it; null when unknown. */
async function runPullHead(engine: FactoryEngine, run: FactoryRunView): Promise<string | null> {
  const number = prNumberOf(run.prUrl);
  const github = engine.github();
  if (number === null || !github) return null;
  const ref = await replacedPullRequestRef(engine, run, { number, branch: factoryRunBranch(run) });
  if (!ref) return null;
  const head = await github.pullRequests.pullHead(ref);
  return head.isOk() ? head.value.sha : null;
}

/**
 * Take back the auto-merge or merge queue entry of a run's pull request, so
 * GitHub does not merge what a member stopped, or a head a take-over pushed
 * before it is reviewed. Best effort, like the relabel: the run changes either
 * way, and a failure is logged.
 */
async function cancelPendingMerge(
  run: FactoryRunView,
  engine: FactoryEngine,
  why: 'stopped' | 'taken over',
): Promise<void> {
  // Best effort: nothing here may keep the Stop or the take-over from happening.
  await takeBackPendingMerge(run, engine, why).catch((cause: unknown) => {
    log.warn(`Issue factory could not take back the merge of a run ${why}`, {
      namespace: 'factory',
      runId: run.id,
      error: String(cause),
    });
  });
}

async function takeBackPendingMerge(
  run: FactoryRunView,
  engine: FactoryEngine,
  why: 'stopped' | 'taken over',
): Promise<void> {
  const number = prNumberOf(run.prUrl);
  const cancel = engine.github()?.pullRequests.cancelMerge;
  if (number === null || !cancel) return;
  const ref = await replacedPullRequestRef(engine, run, { number, branch: factoryRunBranch(run) });
  if (!ref) return;
  const cancelled = await cancel(ref);
  if (cancelled.isErr()) {
    log.warn(`Issue factory could not take back the merge of a run ${why}`, {
      namespace: 'factory',
      runId: run.id,
      pr: number,
      error: cancelled.error.message,
    });
    return;
  }
  if (cancelled.value !== 'none') {
    log.info(`Issue factory took back the merge of a run ${why}`, {
      namespace: 'factory',
      runId: run.id,
      pr: number,
      outcome: cancelled.value,
    });
  }
}

/**
 * What a Stop does once the run is stored as stopped: its flow and threads
 * end, GitHub's pending merge is taken back, and its issue and spec are let go.
 */
async function afterStop(engine: FactoryEngine, userId: string, run: FactoryRunView) {
  engine.stopFlow(run.id);
  const ports = engine.runnerPorts();
  await Promise.all([
    ports ? stopFactoryThreads(ports, userId, threadsOf(run)) : undefined,
    cancelPendingMerge(run, engine, 'stopped'),
    releaseStoppedIssue(run, engine),
    releaseSpecOf(run),
  ]);
}

/** A reopen the unique index refused: another run of the issue is in flight. */
function reopenRefused(error: { message: string }): FactoryRunControlError {
  return /unique|duplicate/i.test(error.message)
    ? { kind: 'conflict', message: 'Another run of this issue is already in flight.' }
    : storage(error);
}

/**
 * What is stored when a member says a run triage classed as a lint cleanup is
 * not one (`on: false`), or takes that back (`on: true`). A member never marks
 * a run as one: where triage did not class it, there is nothing to store.
 */
function lintCleanupWord(
  run: FactoryRunView,
  userId: string,
  on: boolean,
): FactoryRiskWaiver | null {
  if (on || !isBehaviorNeutralLintCleanup(contractOf(run))) return null;
  return { kind: 'not-lint-cleanup', userId, at: new Date().toISOString() };
}

/** The kinds of reason that are the regression proof's own. */
const PROOF_REASON_KINDS: ReadonlySet<FactoryRunReasonKind> = new Set<FactoryRunReasonKind>([
  'proof-impossible',
  'proof-runner-offline',
  'proof-failed-on-head',
]);

/**
 * Whether a run waits on its regression proof, so a new kind of change sends
 * it back to prove its head: the proof failed, was not repeated for a commit
 * the agent did not change, or could not be made, or its
 * pull request waits for its merge on a proof of another kind.
 */
function waitsOnProof(run: FactoryRunView, kind: FactoryChangeKind): boolean {
  if (run.state !== 'waiting_human') return false;
  const reason = decodeFactoryRunReason(run.failureReason);
  if (!reason) {
    return run.regressionProof !== null && (run.regressionProof.kind ?? 'behavior') !== kind;
  }
  if (reason.kind === 'message') return isProofReason(reason.text);
  return PROOF_REASON_KINDS.has(reason.kind);
}

/**
 * The implement step's thread, kept by a retry when it completed.
 *
 * Not for a "no change" run: its implement step ended without a commit, so
 * replaying that thread reaches "no change" again without running anything
 * (run #229 was retried four times this way). Its retry starts a new agent.
 * Nor for a "not pushed" one: the step ended before the push, the same way.
 */
async function keptOnRetry(run: FactoryRunView): Promise<string[]> {
  // A run on hold keeps what the state it was held from would.
  const state = run.state === 'on_hold' ? run.hold?.from : run.state;
  if (state === 'no_change' || state === 'needs_info') return [];
  if (run.failureReason === NO_CHANGE_REASON || run.failureReason === NOT_PUSHED_REASON) return [];
  const first = run.threadIds[0];
  if (!first) return [];
  const [row] = await db
    .select({
      id: threads.id,
      worktreePath: threads.worktreePath,
      branch: threads.branch,
      mode: threads.mode,
      runtime: threads.runtime,
    })
    .from(threads)
    .where(and(eq(threads.id, first), inArray(threads.status, ['completed'])));
  if (!row) return [];
  return keepsItsCheckout(row, factoryRunBranch(run)) ? [first] : [];
}

/**
 * Whether a retry can go on in the implement thread's checkout.
 *
 * Not a thread put on another branch (the run's was held by an older
 * worktree): it is refused on every step. Not a worktree thread whose worktree
 * is gone (an earlier retry removed it) either: the runner would run the
 * run's `integrate` and commands in the project's own checkout, on whatever
 * branch the member has there (run #479 failed its `integrate` this way). The
 * retry starts a new agent on the run's branch for both. A sandbox thread and a
 * local-mode one have no worktree path to begin with.
 */
export function keepsItsCheckout(
  thread: {
    worktreePath: string | null;
    branch: string | null;
    mode: string | null;
    runtime: string | null;
  },
  runBranch: string,
): boolean {
  if (thread.worktreePath) return thread.branch === runBranch;
  return thread.mode !== 'worktree' || thread.runtime === 'sandbox';
}

/**
 * Why a retry cannot start: worktrees it could not free hold the run's branch.
 * When some hold work (not only a runner that did not answer) and the retry
 * did not already discard it, the member is offered to discard it.
 */
function keptWorktreesConflict(kept: KeptWorktree[], discarded: boolean): FactoryRunControlError {
  const where = kept
    .map((k) =>
      k.dirtyFileCount > 0 || k.unpushedCommitCount > 0
        ? `${k.worktreePath} (${k.dirtyFileCount} uncommitted file(s), ${k.unpushedCommitCount} unpushed commit(s))`
        : `${k.worktreePath} (its runner did not answer)`,
    )
    .join(', ');
  const message = `Not retried: the run's earlier worktree could not be removed without losing work: ${where}. Save or remove it, then retry.`;
  const holdsWork = kept.some((k) => k.dirtyFileCount > 0 || k.unpushedCommitCount > 0);
  return holdsWork && !discarded
    ? { kind: 'unsaved-work', message, worktrees: kept }
    : { kind: 'conflict', message };
}

/**
 * Remove the worktrees that would keep the retried run off its branch (see
 * `freeRunBranchForRetry`). With no runner ports (tests, a server without
 * runners) there is nothing to ask.
 */
const freedForRetry = (
  engine: FactoryEngine,
  run: FactoryRunView,
  kept: string[],
  { discardUnsaved = false }: FactoryRetryOptions = {},
): ResultAsync<undefined, FactoryRunControlError> => {
  const ports = engine.runnerPorts();
  // A run in flight goes on with its worktree: only a stopped attempt's are removed.
  const retryable: ReadonlySet<string> = new Set([...RETRYABLE_STATES, 'on_hold']);
  if (!ports || !retryable.has(run.state)) return okAsync(undefined);
  return ResultAsync.fromSafePromise(
    freeRunBranchForRetry(
      ports,
      { runBranch: factoryRunBranch(run), threadIds: run.threadIds },
      kept,
      engine.browserEvents(),
      { discardUnsaved },
    ),
  ).andThen((left) =>
    left.length === 0 ? okAsync(undefined) : errAsync(keptWorktreesConflict(left, discardUnsaved)),
  );
};

type FactoryRuns = ReturnType<typeof createFactoryRunsRepository>;

/** Put `run` on hold (a compare-and-set), then swap its issue's labels. */
function putRunOnHold(
  runs: FactoryRuns,
  engine: FactoryEngine,
  run: FactoryRunView,
  userId: string,
  reason: string,
): ResultAsync<undefined, FactoryRunControlError> {
  return runs
    .putOnHold(run.id, { reason, userId, at: new Date().toISOString(), from: run.state })
    .mapErr(reopenRefused)
    .andThen((held) =>
      held
        ? ResultAsync.fromSafePromise(
            Promise.all([markIssueOnHold(engine, run), releaseSpecOf(run)]),
          ).map(() => undefined)
        : errAsync<undefined, FactoryRunControlError>({
            kind: 'conflict',
            message:
              'Only a run waiting for a person, or one that ended without merging, can be put on hold. Stop a running one first.',
          }),
    );
}

/**
 * Send a run on hold back to the queue (a compare-and-set), keeping what a
 * retry of the state it was held from keeps; then its issue's labels are
 * swapped back and the threads it does not keep are archived.
 */
function releaseHeldRun(
  runs: FactoryRuns,
  engine: FactoryEngine,
  run: FactoryRunView,
): ResultAsync<undefined, FactoryRunControlError> {
  const notHeld = errAsync<never, FactoryRunControlError>({
    kind: 'conflict',
    message: 'Only a run on hold can be released.',
  });
  if (run.state !== 'on_hold') return notHeld;
  return ResultAsync.fromSafePromise(keptOnRetry(run)).andThen((kept) =>
    freedForRetry(engine, run, kept)
      .andThen(() => runs.release(run, kept).mapErr(storage))
      .andThen((moved) => (moved ? okAsync(undefined) : notHeld))
      .andThen(() =>
        ResultAsync.fromSafePromise(
          Promise.all([
            unmarkIssueOnHold(engine, run),
            archiveReplacedFactoryThreads(
              run.threadIds.filter((id) => !kept.includes(id)),
              engine.browserEvents(),
            ),
          ]),
        ).map(() => undefined),
      ),
  );
}

/**
 * What a retry keeps: the implement thread by default; every thread and the
 * run's journal when it resumes at CI that could not run (`retryResumesAtCi`).
 */
async function retryPlan(
  run: FactoryRunView,
  readPullHead: ReadPullHead<FactoryRunView>,
): Promise<{ kept: string[]; keepJournal: boolean }> {
  const kept = await keptOnRetry(run);
  const atCi = await retryResumesAtCi(run, kept, readPullHead);
  return atCi ? { kept: [...run.threadIds], keepJournal: true } : { kept, keepJournal: false };
}

/**
 * Put a failed or parked run back in flight, as a retry does. Only a member's
 * Retry (`retry`) reopens a stopped run: an approval never undoes a Stop.
 */
function reopenRun(
  runs: FactoryRuns,
  engine: FactoryEngine,
  run: FactoryRunView,
  options: FactoryRetryOptions,
  readPullHead: ReadPullHead<FactoryRunView> = (pulled) => runPullHead(engine, pulled),
  { retry = false }: { retry?: boolean } = {},
): ResultAsync<undefined, FactoryRunControlError> {
  return ResultAsync.fromSafePromise(retryPlan(run, readPullHead)).andThen(
    ({ kept, keepJournal }) =>
      freedForRetry(engine, run, kept, options)
        // A base gone from GitHub: the factory's current one, before the run goes back in flight.
        .andThen(() => ResultAsync.fromSafePromise(moveOffMissingBase(engine, runs, run)))
        .andThen(() => runs.reopen(run, kept, { keepJournal, retry }).mapErr(reopenRefused))
        .andThen((outcome) => {
          // Queued: every slot is taken, and the run is first in line for the next one.
          if (outcome === 'reopened' || outcome === 'queued') {
            return ResultAsync.fromSafePromise(
              Promise.all([
                archiveReplacedFactoryThreads(
                  run.threadIds.filter((id) => !kept.includes(id)),
                  engine.browserEvents(),
                ),
                // Openspec factory-gate-outcomes: a member got the run past what held it.
                noteGateResolution(run.id, { kind: 'person', gates: FACTORY_GATES, sha: null }),
              ]),
            ).map(() => undefined);
          }
          return errAsync<undefined, FactoryRunControlError>({
            kind: 'conflict',
            message: 'Only a failed or stopped run, or one waiting for you, can be retried.',
          });
        }),
  );
}

/**
 * Reopen a run a member approved on its held commit `sha`. When the pull
 * request's head is still that commit, only the merge is left: the run keeps
 * its journal (the steps it passed are not run again; the held `merge` runs
 * with the approval) and goes back in flight without waiting for a free slot.
 * A head that moved (or cannot be read) needs its checks again: a plain retry.
 */
function reopenApproved(
  runs: FactoryRuns,
  engine: FactoryEngine,
  run: FactoryRunView,
  sha: string,
  readPullHead: (run: FactoryRunView) => Promise<string | null> = (pulled) =>
    runPullHead(engine, pulled),
): ResultAsync<undefined, FactoryRunControlError> {
  return ResultAsync.fromSafePromise(readPullHead(run)).andThen((head) => {
    // Which way the approval resumed the run: only the held commit goes straight back to its merge.
    log.info('Issue factory approved run reopened', {
      namespace: 'factory',
      runId: run.id,
      issue: run.issueNumber,
      approvedSha: sha,
      pullHead: head,
      path: head === sha ? 'merge' : head === null ? 'retry:head-unreadable' : 'retry:head-moved',
    });
    if (head !== sha) return reopenRun(runs, engine, run, {});
    return runs
      .reopen(run, [...run.threadIds], { keepJournal: true, anySlot: true })
      .mapErr(reopenRefused)
      .andThen((outcome) =>
        outcome === 'not-reopenable'
          ? errAsync<undefined, FactoryRunControlError>({
              kind: 'conflict',
              message: 'The run is no longer waiting for your approval.',
            })
          : okAsync(undefined),
      );
  });
}

/** Reopen `run` at its CI step when a retry would resume there; false otherwise (`resumeBlockedCi`). */
function resumeAtCiOnly(
  runs: FactoryRuns,
  engine: FactoryEngine,
  run: FactoryRunView,
): ResultAsync<boolean, FactoryRunControlError> {
  return ResultAsync.fromSafePromise(
    retryPlan(run, (pulled) => runPullHead(engine, pulled)),
  ).andThen(({ kept, keepJournal }) => {
    if (!keepJournal) return okAsync(false);
    return freedForRetry(engine, run, kept)
      .andThen(() => runs.reopen(run, kept, { keepJournal }).mapErr(reopenRefused))
      .map((outcome) => outcome !== 'not-reopenable');
  });
}

/** Send a run parked on its issue back to the queue, to be triaged again. */
function retriaged(
  runs: FactoryRuns,
  run: FactoryRunView,
): ResultAsync<undefined, FactoryRunControlError> {
  return runs
    .retriage(run)
    .mapErr(storage)
    .andThen((moved) =>
      moved
        ? // A run that waited on its spec gives its writer's checkout back.
          ResultAsync.fromSafePromise(releaseSpecOf(run)).map(() => undefined)
        : errAsync<undefined, FactoryRunControlError>({
            kind: 'conflict',
            message: 'Only a failed or stopped run, or one waiting for you, can be retried.',
          }),
    );
}

/** Store what a member says of the lint-cleanup class; refused once the run ended. */
function recordLintCleanup(
  runs: FactoryRuns,
  run: FactoryRunView,
  userId: string,
  on: boolean,
): ResultAsync<undefined, FactoryRunControlError> {
  return runs
    .setRiskWaiver(run.id, lintCleanupWord(run, userId, on))
    .mapErr(storage)
    .andThen((written) =>
      written
        ? okAsync<undefined, FactoryRunControlError>(undefined)
        : errAsync<undefined, FactoryRunControlError>({
            kind: 'conflict',
            message: 'The run has ended: there is nothing left to class.',
          }),
    );
}

/** Store the kind of change a member sets; refused while the run merges and once it ended. */
function recordChangeKind(
  runs: FactoryRuns,
  run: FactoryRunView,
  userId: string,
  kind: FactoryChangeKind,
): ResultAsync<undefined, FactoryRunControlError> {
  const refuse = (message: string) =>
    errAsync<undefined, FactoryRunControlError>({ kind: 'conflict', message });
  if (run.state === 'merging') {
    return refuse('The run is merging: its kind of change can no longer be set.');
  }
  return runs
    .setChangeKind(run.id, { kind, userId, at: new Date().toISOString() })
    .mapErr(storage)
    .andThen((written) =>
      written
        ? okAsync<undefined, FactoryRunControlError>(undefined)
        : refuse('The run is merging or has ended: its kind of change can no longer be set.'),
    );
}

export function createFactoryRunControl(
  runs = createFactoryRunsRepository(),
  engine: FactoryEngine = processFactoryEngine,
) {
  /** The run, when it belongs to `factoryId`. */
  const runOf = (factoryId: string, runId: string) =>
    runs
      .get(runId)
      .mapErr(storage)
      .andThen((run) => (run && run.factoryId === factoryId ? okAsync(run) : errAsync(notFound)));

  /** The run as it is now (after a change). */
  const reread = (runId: string) =>
    runs
      .get(runId)
      .mapErr(storage)
      .andThen((run) => (run ? okAsync(run) : errAsync(notFound)));

  const reopened = (run: FactoryRunView, options: FactoryRetryOptions = {}) =>
    reopenRun(runs, engine, run, options);
  /** A member's Retry: the one reopen that may undo a Stop. */
  const retried = (run: FactoryRunView, options: FactoryRetryOptions) =>
    reopenRun(runs, engine, run, options, undefined, { retry: true });

  /** What a member said of a run is stored: the run goes on when it waited for it. */
  const afterMembersWord = (
    run: FactoryRunView,
    recorded: ResultAsync<undefined, FactoryRunControlError>,
    goesOn: boolean,
  ) =>
    recorded
      .andThen(() =>
        goesOn ? reopened(run) : okAsync<undefined, FactoryRunControlError>(undefined),
      )
      .andThen(() => {
        wake(engine, run.factoryId);
        return reread(run.id);
      });

  return {
    /** The head commit of the run's pull request as the host says it now; null when unknown. */
    currentHead: (run: FactoryRunView): Promise<string | null> => runPullHead(engine, run),

    stop(
      userId: string,
      factoryId: string,
      runId: string,
    ): ResultAsync<FactoryRunView, FactoryRunControlError> {
      return runOf(factoryId, runId)
        .andThen((run) => offering('stop', run))
        .andThen((run) =>
          runs
            .updateInFlight(run.id, { state: 'stopped' })
            .mapErr(storage)
            .andThen((stopped) =>
              stopped
                ? okAsync(run)
                : errAsync<FactoryRunView, FactoryRunControlError>({
                    kind: 'conflict',
                    message: 'The run has already ended.',
                  }),
            )
            .andThen((run) =>
              ResultAsync.fromSafePromise(afterStop(engine, userId, run)).andThen(() =>
                reread(run.id),
              ),
            ),
        );
    },

    retry(
      factoryId: string,
      runId: string,
      options: FactoryRetryOptions = {},
    ): ResultAsync<FactoryRunView, FactoryRunControlError> {
      return runOf(factoryId, runId)
        .andThen((run) => offering('retry', run))
        .andThen((run) =>
          // A run parked on its issue (or its spec) has done no work to keep: it is triaged again.
          PARKED_BEFORE_WORK.has(run.state)
            ? retriaged(runs, run)
            : ResultAsync.fromSafePromise(relabelRetriedIssue(engine, run)).andThen(() =>
                retried(run, options),
              ),
        )
        .andThen(() => {
          wake(engine, factoryId);
          return reread(runId);
        });
    },

    /**
     * The factory's own retry of a run parked on CI that a GitHub limit kept
     * from running, once its checks were re-run (`factory-blocked-ci.ts`).
     * Unlike a member's retry it only ever resumes at the CI step on the same
     * commit (`retryResumesAtCi`): true when the run went back in flight (or
     * to the head of the queue), false when it cannot resume at CI (its head
     * moved, its checkout is gone, it is no longer parked). It never discards
     * unsaved work.
     */
    resumeBlockedCi(
      factoryId: string,
      runId: string,
    ): ResultAsync<boolean, FactoryRunControlError> {
      return runOf(factoryId, runId).andThen((run) => resumeAtCiOnly(runs, engine, run));
    },

    /**
     * Archive (the board's word; the control is `mark-done`): a member says
     * the run needs nothing more. One that ended as `no_change` (they agree
     * with the agent) or `stopped` (e.g. its issue was closed as a duplicate)
     * and stayed on the board for a person becomes `done`, and a run the
     * factory took by its label has the label taken off its issue, so
     * automatic mode does not take the issue again. Best effort for the label.
     */
    markDone(
      factoryId: string,
      runId: string,
    ): ResultAsync<FactoryRunView, FactoryRunControlError> {
      return runOf(factoryId, runId)
        .andThen((run) => offering('mark-done', run))
        .andThen((run) =>
          runs
            .markDone(run.id)
            .mapErr(storage)
            .andThen((written) =>
              written
                ? ResultAsync.fromSafePromise(releaseStoppedIssue(run, engine)).andThen(() =>
                    reread(runId),
                  )
                : errAsync<FactoryRunView, FactoryRunControlError>({
                    kind: 'conflict',
                    message: 'Only a run that ended with no change or was stopped can be archived.',
                  }),
            ),
        );
    },

    /**
     * Put a run on hold, as `userId`, with the member's `reason`: one that
     * waits for a person or ended without merging (`HOLDABLE_STATES`) and
     * cannot go on until something outside it changes. It holds its issue but
     * no slot, and the issue gets the on-hold label instead of the trigger
     * label. A run in flight is stopped first.
     */
    hold(
      userId: string,
      factoryId: string,
      runId: string,
      reason: string,
    ): ResultAsync<FactoryRunView, FactoryRunControlError> {
      return runOf(factoryId, runId)
        .andThen((run) => offering('hold', run))
        .andThen((run) => putRunOnHold(runs, engine, run, userId, reason))
        .andThen(() => reread(runId));
    },

    ...createSpecControls({ runs, runOf, reread, wake: (id) => wake(engine, id) }),

    /**
     * Release a run on hold: it goes back to the end of the queue and is
     * triaged again, keeping what a retry of the state it was held from keeps.
     * The on-hold label comes off its issue.
     */
    release(factoryId: string, runId: string): ResultAsync<FactoryRunView, FactoryRunControlError> {
      return runOf(factoryId, runId)
        .andThen((run) => offering('release', run))
        .andThen((run) => releaseHeldRun(runs, engine, run))
        .andThen(() => {
          wake(engine, factoryId);
          return reread(runId);
        });
    },

    /**
     * Close the pull request of a run that a newer run of its issue replaced,
     * and delete its branch, as the factory's enabler. Refused for a run that
     * was not replaced, has not ended, or has no pull request of its own. The
     * run itself does not change.
     */
    closeReplacedPr(
      factoryId: string,
      runId: string,
    ): ResultAsync<{ run: FactoryRunView; outcome: FactoryCloseOutcome }, FactoryRunControlError> {
      const refuse = (message: string) =>
        errAsync<never, FactoryRunControlError>({ kind: 'conflict', message });
      return runOf(factoryId, runId).andThen((run) =>
        runs
          .list(factoryId)
          .mapErr(storage)
          .andThen((all) => {
            const replaced = replacedPullRequest(run, all);
            if (replaced.isErr()) return refuse(replaced.error);
            return ResultAsync.fromSafePromise(
              replacedPullRequestRef(engine, run, replaced.value),
            ).andThen((ref) => {
              const close = engine.github()?.pullRequests.closeReplaced;
              if (!ref || !close) {
                return refuse("The factory cannot reach the run's repository on GitHub now.");
              }
              return close(ref, replaced.value.by)
                .mapErr((error): FactoryRunControlError => ({
                  kind: 'github',
                  message: error.message,
                }))
                .map((outcome) => ({ run, outcome }));
            });
          }),
      );
    },

    /**
     * Say, as `userId`, that a run triage classed as a lint cleanup is not one
     * (`on: false`), or take that back (`on: true`): then its size and its
     * contract's risk hints do not make it high risk again, when the
     * factory's own checks of the diff pass. A run held for its risk is put
     * back in flight so the change is applied to it at once.
     */
    setLintCleanup(
      userId: string,
      factoryId: string,
      runId: string,
      on: boolean,
    ): ResultAsync<FactoryRunView, FactoryRunControlError> {
      return runOf(factoryId, runId).andThen((run) => {
        const held = run.state === 'waiting_human' && run.failureReason === HIGH_RISK_HOLD;
        return afterMembersWord(run, recordLintCleanup(runs, run, userId, on), on && held);
      });
    },

    /**
     * Say, as `userId`, what kind of change a run is, in place of triage
     * (openspec factory-change-kinds, D5). The pull request's files are still
     * checked against it. A run that waits on its proof goes on from it. Not
     * while it merges: its proof was already read there.
     */
    setChangeKind(
      userId: string,
      factoryId: string,
      runId: string,
      kind: FactoryChangeKind,
    ): ResultAsync<FactoryRunView, FactoryRunControlError> {
      return runOf(factoryId, runId).andThen((run) =>
        afterMembersWord(run, recordChangeKind(runs, run, userId, kind), waitsOnProof(run, kind)),
      );
    },

    /**
     * Split a run parked because triage found its issue too large: its
     * proposed parts are opened as issues and queued in this factory, and the
     * run ends `done` (no agent runs). Refused unless it is parked that way.
     */
    split(factoryId: string, runId: string): ResultAsync<FactoryRunView, FactoryRunControlError> {
      return runOf(factoryId, runId)
        .andThen((run) =>
          run.state === 'needs_info' && run.triage?.decision === 'too_big'
            ? ResultAsync.fromSafePromise(engine.splitParked(run))
            : errAsync<never, FactoryRunControlError>({
                kind: 'conflict',
                message: 'Only a run parked because its issue is too large can be split.',
              }),
        )
        .andThen((opened) =>
          opened.isOk()
            ? okAsync(undefined)
            : errAsync<undefined, FactoryRunControlError>({
                kind: 'conflict',
                message: opened.error,
              }),
        )
        .andThen(() => {
          wake(engine, factoryId);
          return reread(runId);
        });
    },

    /**
     * Approve merging the run's held high-risk head commit, then retry it.
     * Refused unless the run waits for a person because of that risk, and
     * unless `expectedSha` (the commit the member was shown) is the held one. When
     * the factory has no free slot the run waits at the head of the queue.
     */
    approveMerge(
      userId: string,
      factoryId: string,
      runId: string,
      expectedSha: string,
    ): ResultAsync<{ run: FactoryRunView; sha: string }, FactoryRunControlError> {
      return runOf(factoryId, runId).andThen((run) => {
        const sha = run.risk?.level === 'high' ? run.risk.headSha : null;
        if (!isFactoryRunAwaitingApproval(run) || !sha) {
          return errAsync<{ run: FactoryRunView; sha: string }, FactoryRunControlError>({
            kind: 'conflict',
            message: FACTORY_RUN_CONTROL_REFUSALS['approve-merge'],
          });
        }
        // The member approves the commit they saw, never the one that replaced it.
        if (sha !== expectedSha) {
          return errAsync<{ run: FactoryRunView; sha: string }, FactoryRunControlError>({
            kind: 'conflict',
            message: HELD_COMMIT_CHANGED,
          });
        }
        return runs
          .approveMerge(run.id, {
            sha,
            userId,
            at: new Date().toISOString(),
            // What the member accepted: an adjustment may add no risk key to these.
            riskKeys: run.risk?.keys,
            paths: run.risk?.paths,
          })
          .mapErr(storage)
          .andThen((written) =>
            written
              ? reopenApproved(runs, engine, run, sha)
              : errAsync<undefined, FactoryRunControlError>({
                  kind: 'conflict',
                  message: 'The run is no longer waiting for your approval.',
                }),
          )
          .andThen(() => {
            wake(engine, factoryId);
            return reread(runId);
          })
          .map((current) => ({ run: current, sha }));
      });
    },
  };
}

/**
 * The runner persisted a terminal status for a thread: wake the flow step
 * waiting on it, and when a member's follow-up completed the last agent thread
 * of a failed or parked run, put the run back in flight (take over).
 */
/** Whether the owner followed up on the thread after the run parked (`completedAt`). */
function followedUpAfterParking(run: FactoryRunView, threadId: string): boolean {
  const noted = ownerFollowUpAt(threadId);
  if (noted === undefined || !run.completedAt) return false;
  return noted >= Date.parse(run.completedAt);
}

async function notifyWaitingSpecRuns(
  runs: ReturnType<typeof createFactoryRunsRepository>,
  threadId: string,
): Promise<void> {
  // A spec writer's turn (openspec factory-spec-stage): its result is read and
  // stored on the run. A role thread never takes a run over.
  const waitingOnSpec = await runs.waitingOnSpec();
  if (waitingOnSpec.isErr()) return;
  for (const run of waitingOnSpec.value) {
    if (run.spec?.threadId === threadId) await onFactorySpecTurn(run, threadId);
  }
}

async function tryTakeOverRun(
  runs: ReturnType<typeof createFactoryRunsRepository>,
  engine: FactoryEngine,
  run: FactoryRunView,
  threadId: string,
): Promise<void> {
  // Only the implementing thread takes a run over, never a step's own read-only thread.
  if (implementingThreadOf(run) !== threadId || !followedUpAfterParking(run, threadId)) return;
  // The head the follow-up pushed comes back through review before anything merges it.
  await cancelPendingMerge(run, engine, 'taken over');
  const reopened = await runs.reopen(run, run.threadIds);
  forgetOwnerFollowUp(threadId);
  // Queued: the factory is full, and the run takes the next free slot.
  if (reopened.isOk() && (reopened.value === 'reopened' || reopened.value === 'queued')) {
    log.info('Issue factory run taken over by a follow-up', {
      namespace: 'factory',
      runId: run.id,
      threadId,
      queued: reopened.value === 'queued',
    });
    wake(engine, run.factoryId);
  }
}

export async function onFactoryThreadTerminal(
  threadId: string,
  status: string,
  engine: FactoryEngine = processFactoryEngine,
): Promise<void> {
  signalThreadTerminal(threadId);
  if (status !== 'completed') return;
  const runs = createFactoryRunsRepository();
  await notifyWaitingSpecRuns(runs, threadId);
  const found = await runs.reopenableByThread(threadId);
  if (found.isErr()) return;
  for (const run of found.value) {
    await tryTakeOverRun(runs, engine, run, threadId);
  }
}
