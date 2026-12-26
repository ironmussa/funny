/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: application
 *
 * The factory's server `ActionProvider` (change factory-flow-execution, task
 * 3.1): how a flow's steps act when the server runs them as the factory's
 * enabler.
 *
 * - `spawn_agent` starts a thread on the enabler's runner (the caller's
 *   `launch`, i.e. `startThreadOnRunner`, so runner isolation and the
 *   project ↔ runner binding apply) and resolves from the thread's durable
 *   terminal status. A resumed run (after a server restart) does not start
 *   work twice:
 *   - With the engine's journal (change workflow-dag-engine, D6), a finished
 *     step is not called again, and an unfinished one gets what it
 *     checkpointed (`StepCheckpoint`): the thread it started, the launch it
 *     was making, or the follow-up it was sending; it adopts that work.
 *   - Without journal rows (a run from before the journal, or one a retry or
 *     take-over reopened), agent steps are numbered in call order and the
 *     N-th finds the thread `threadIds[N]` recorded (`legacyReplay`).
 * - Every agent step after the first CONTINUES the run's first thread with a
 *   follow-up message (when `continuation` is given), so a CI fix keeps the
 *   context of the implementation instead of starting cold. Such a step is
 *   recorded under the same thread id again.
 * - `git_commit` / `git_push` are acknowledged: the server has no checkout, the
 *   agent commits and pushes on the runner. `create_pr` finds the pull request
 *   the agent opened from the run's branch.
 * - `wait_ci` / `merge` act on that pull request with the App token capped by
 *   the enabler (`factory-ci-actions.ts`).
 * - `review` judges the pull request's head commit on a NEW read-only thread
 *   (`factory-review.ts`), never a follow-up on the implementing thread. Review
 *   threads are not recorded in `threadIds`, which stays the implementing
 *   agent's steps; each verdict keeps its thread id.
 * - `triage` decides on its own read-only thread whether the issue can be
 *   worked unattended and writes the run's contract (`factory-triage.ts`).
 * - `run_command` and `integrate` run on the runner in the run's checkout
 *   (`factory-step-runner.ts`, `factory-integrate.ts`), never on the server.
 * - `set_status`, `set_stage` and approvals are refused: the run has no thread
 *   of its own and nobody to approve.
 */

import type { FactoryMergeWait } from '@funny/shared/contracts/factory-run-waits';
import type { ActionProvider, ActionResult } from '@funny/workflows/compiler';
import { errAsync } from 'neverthrow';

import { log } from '../../../lib/logger.js';
import { createFactoryCiActions } from '../github/index.js';
import { createMergeLane } from '../landing/index.js';
import { createApprovalMoves } from './factory-action-provider/approvals.js';
import { createActionCore, type FlowSettings } from './factory-action-provider/core.js';
import { createApprovalGateHandler } from './factory-action-provider/gates.js';
import { createHeadChecks } from './factory-action-provider/head.js';
import { createMergeHolds } from './factory-action-provider/holds.js';
import { createMergeStep } from './factory-action-provider/merge.js';
import { createPullRequestStep } from './factory-action-provider/pr.js';
import { createProofGate } from './factory-action-provider/proof.js';
import { createRunRoles } from './factory-action-provider/roles.js';
import { ciGateOutcome, countCiResult, refused } from './factory-action-provider/shared.js';
import { createStepThreads, runCommandStep } from './factory-action-provider/threads.js';
import { createEarlyIntegration, createWorkspaceLock } from './factory-early-integration.js';
import { createFactoryIntegrate } from './factory-integrate.js';
import { createStacking } from './factory-stacking.js';
import type { StepCapabilities } from './factory-step-capabilities/index.js';

export {
  countCiResult,
  MAX_MERGE_ROUNDS_TO_AGENT,
  MAX_STALE_MERGES,
  MERGE_HOLD_REASONS,
  NO_CHANGE_LINE,
  NO_CHANGE_REASON,
  NOT_PUSHED_REASON,
  runReaderOf,
  type FactoryRunScope,
  type FactoryThreadMode,
  type StepAgentBody,
  type StepOptionsEntry,
} from './factory-action-provider/shared.js';
export type { FactoryProofDeps } from '../proof/index.js';
export { regressionTestRequired } from '../proof/index.js';

/**
 * What the provider of one run's flow attempt takes (openspec
 * factory-step-capabilities, D2): its step capabilities, the flow's settings
 * and the run's stop signal. No member is optional.
 */
export interface FactoryProviderInput {
  record: StepCapabilities['record'];
  threads: StepCapabilities['threads'];
  issue: StepCapabilities['issue'];
  pullRequest: StepCapabilities['pullRequest'];
  gates: StepCapabilities['gates'];
  coordination: StepCapabilities['coordination'];
  flow: FlowSettings;
  signal: AbortSignal;
}

/** The provider of a run's flow: each step module takes the capabilities it uses. */
export function createFactoryActionProvider(input: FactoryProviderInput): ActionProvider {
  const { flow, signal } = input;
  const caps: StepCapabilities = input;
  const { record, threads, pullRequest, coordination } = caps;
  const core = createActionCore(caps, { signal, flow });
  const { scope, threadIds, state, count } = core;
  /** A run stacked on its blocker's branch (D10): its base until the blocker lands. */
  const stacking = createStacking({
    stackedOn: coordination.stacking.stackedOn,
    defaultBranch: pullRequest.defaultBranch ?? undefined,
    blockerState: coordination.stacking.blockerState ?? undefined,
    retarget: pullRequest.retarget ?? undefined,
    record: (update) => record.write(update),
    signal,
  });
  /**
   * Record where the merge waits, or that a CI read waits for GitHub, for the
   * board (openspec factory-run-waits).
   * Written each time, so the row is the only copy (a look every interval).
   */
  const noteMergeWait = (wait: FactoryMergeWait | null): Promise<void> =>
    record.write({ mergeWait: wait });
  /**
   * Whether the merge step waits on checks now: the lane's wait for a head it
   * brought up to date, or the merge's own wait for checks GitHub reported
   * still running. Only then do pending looks name their checks on the run;
   * `wait_ci` has its own state.
   */
  let mergeAwaitsChecks = false;
  const ci = createFactoryCiActions({
    prs: pullRequest.port,
    pullRequest: () => pullRequest.ref(),
    signal,
    markMerged: () => record.write({ state: 'merged', currentStep: null }),
    onPending: (checks) =>
      mergeAwaitsChecks ? noteMergeWait({ kind: 'ci', pendingChecks: checks }) : Promise.resolve(),
    // In `wait_ci` as in the merge: neither its state nor the checks say it waits for GitHub.
    onUnreadable: (failure) => noteMergeWait(failure && { kind: 'github', ...failure }),
  });
  /** `wait` with the merge's checks watched: their pending looks recorded, the record cleared after. */
  async function watchingMergeChecks<T>(wait: () => Promise<T>): Promise<T> {
    mergeAwaitsChecks = true;
    try {
      return await wait();
    } finally {
      mergeAwaitsChecks = false;
      await noteMergeWait(null);
    }
  }
  /** One CI round as a gate decision on the commit it judged. */
  const noteCiGate = async (result: ActionResult, sha: string | null) => {
    const decision = ciGateOutcome(result);
    if (decision) await record.gates.decided({ gate: 'ci', headSha: sha, ...decision });
  };
  const lane = createMergeLane({
    prs: pullRequest.port,
    pullRequest: () => pullRequest.ref(),
    branch: scope.branch,
    signal,
    noteWait: noteMergeWait,
    waitChecks: async () => {
      const result = await watchingMergeChecks(() => ci.waitCi(state.lastWaitCi ?? {}));
      const verdict = result.metadata?.verdict;
      await count(countCiResult(state.metrics, result), {
        event: 'ci_round',
        verdict: String(verdict),
      });
      await noteCiGate(result, (await classifyHead())?.sha ?? null);
      return result;
    },
  });
  const { agentStep, worktreeBase } = createStepThreads(core, caps, { stacking });
  const { classifyHead, publishVerdict, publishCarriedStatus } = createHeadChecks(core, caps, {
    triage: () => triager.current(),
  });
  const { triager, specStep, reviewer } = createRunRoles(core, caps, {
    worktreeBase,
    classifyHead,
    publishVerdict,
    publishCarriedStatus,
    integrationOf: (sha) => integration.integrationOf(sha),
    diffBase: () => stacking.diffBase(),
  });
  const proof = createProofGate(core, caps, { lane });
  const approvals = createApprovalMoves(core, caps, { classifyHead });
  /**
   * `to` merges only the base branch into `from` and settled nothing (its
   * caller checked that on the host, `lane.isBaseMergeOf`): what was
   * judged of `from` holds for `to`, its review, its proof, and a member's
   * approval to merge it although it is high risk. Without the approval, every
   * base merge of an approved commit would wait for a person again.
   */
  async function carryChecks(from: string, to: string): Promise<void> {
    await reviewer.carry(from, to);
    await proof.carryProof(from, to);
    await approvals.carryApprovalAcrossBaseMerge(from, to);
  }
  const holds = createMergeHolds(core, caps, {
    reviewer,
    lane,
    riskRecords: approvals.riskRecords,
    carryChecks,
  });
  const { provedMerge } = createMergeStep(core, caps, {
    holds,
    proof,
    lane,
    // A merge that finds checks still running waits for them: the board says so.
    ci: { ...ci, merge: (opts) => watchingMergeChecks(() => ci.merge(opts)) },
    stacking,
    carryChecks,
    clearMergeWait: () => noteMergeWait(null),
  });
  const missingBase = pullRequest.missingBase;
  const { createPr } = createPullRequestStep(core, caps, {
    base: () => stacking.base(),
    // A run stacked on its blocker targets the blocker's branch, not its base, until it landed.
    missingBase: missingBase
      ? async () => (stacking.onBlocker() && !(await stacking.landed()) ? null : missingBase())
      : undefined,
    leaveLandedBlocker: async (baseRef) =>
      (await stacking.landed()) ? stacking.retargetIfLanded(baseRef) : 'not-stacked',
  });

  // Triage and review judge a change against the run's issue. A run without
  // one never reaches them: its flow is refused when it has such a step
  // (`validateFlowForSubject`), and the step entries below refuse again. The
  // roles are still built, on a scope whose issue number is never used.
  const needsIssue = (step: string): ActionResult => ({
    ok: false,
    error: `The ${step} step needs an issue, and this run has none.`,
  });
  /** The run's checkout: one step at a time, an early integration included (D8). */
  const workspace = createWorkspaceLock();
  const early = createEarlyIntegration({
    lock: workspace,
    integrate: () => integration.integrate(),
    atMerge: () => state.atMerge,
    toImplementer: (feedback) => conflictToImplementer(feedback),
    markPending: (at) => record.write({ integrationPendingAt: at }),
  });
  coordination.registerEarly(early);
  /** A step that works in the run's checkout: it holds the lock; a pending integration follows it. */
  const inCheckout = <T>(fn: () => Promise<T>): Promise<T> => {
    state.atMerge = false;
    return workspace.hold(fn, () => early.afterStep());
  };

  /** An early integration's conflict, as a follow-up on the implementing thread, waited for. */
  async function conflictToImplementer(feedback: string): Promise<void> {
    const threadId = threadIds[0];
    const continuation = threads.continuation;
    if (!threadId || !continuation) return;
    const completedAt = await continuation.completedAt(threadId);
    const sentAt = new Date().toISOString();
    const sent = await continuation.followUp(threadId, feedback);
    if (sent.isErr()) return;
    await count(
      { ...state.metrics, agentFixes: state.metrics.agentFixes + 1 },
      { event: 'agent_fix_early' },
    );
    await threads.wait(threadId, signal, { completedAt, sentAt });
  }

  const integration = createFactoryIntegrate({
    steps: threads.steps ?? undefined,
    threadId: () => threadIds[0],
    branch: scope.branch,
    // A stacked run integrates its blocker's branch until the blocker landed.
    defaultBranch: () => stacking.base() ?? errAsync({ message: 'the base branch is unknown' }),
    config: flow.integrate,
    signal,
    metrics: () => state.metrics,
    count: (next, attributes) => count(next, attributes),
    decided: (decision) => record.gates.decided({ gate: 'integrate', ...decision }),
    carry: (from, to) => carryChecks(from, to),
    mergeOnHost: async (from, to) => {
      if (await lane.isBaseMergeOf(from, to)) return 'clean';
      return (await lane.mergesBaseInto(from, to)) ? 'base-merge' : 'other';
    },
    toImplementer: () => holds.mergeRoundToImplementer(),
  });
  const approvalGates = createApprovalGateHandler(core, {
    getHeadSha: async () => (await classifyHead())?.sha ?? null,
    note: (failureReason) => record.write({ failureReason }),
    park: (failureReason) => record.write({ state: 'waiting_human', failureReason }),
  });
  return {
    spawnAgent: (opts) => inCheckout(() => agentStep(opts)),

    async gitCommit() {
      return { ok: true, output: 'The agent commits on the runner.' };
    },

    async gitPush() {
      return { ok: true, output: 'The agent pushes on the runner.' };
    },

    createPr,

    async waitCi(opts) {
      state.lastWaitCi = {
        timeoutMs: opts.timeoutMs,
        intervalMs: opts.intervalMs,
        requiredChecks: opts.requiredChecks,
      };
      // Its checks come first: a wait for the blocker an earlier process recorded is over.
      await record.write({
        state: 'waiting_ci',
        ...(stacking.onBlocker() && { mergeWait: null }),
      });
      // When the commit's checks start: the report is ready before the review,
      // and the reviewer starts on this commit without waiting for green
      // (D7). A review of an older commit is stopped and its result dropped.
      const head = await classifyHead();
      if (head && opts.earlyReview && scope.issueNumber !== null) {
        await reviewer.startEarly(head.sha, opts.earlyReview);
      }
      const result = await ci.waitCi(opts);
      const verdict = result.metadata?.verdict;
      await count(countCiResult(state.metrics, result), {
        event: 'ci_round',
        verdict: String(verdict),
      });
      await noteCiGate(result, head?.sha ?? null);
      if (!result.ok) return result;
      // A stacked run waits here for its blocker (D10), holding no merge slot.
      const stuck = await stacking.waitForBlocker();
      return stuck ? { ok: false, error: stuck, metadata: { outcome: 'blocker-gone' } } : result;
    },

    async merge(opts) {
      if (scope.issueNumber === null) return needsIssue('merge');
      // A run resumed at its merge had its `wait_ci` in another process: the
      // lane's own wait is held to the flow's checks too.
      state.lastWaitCi ??= opts.waitCi ?? null;
      return provedMerge(opts);
    },

    regressionProof: async (opts) =>
      scope.issueNumber === null ? needsIssue('regression_proof') : proof.runRegressionProof(opts),

    review: async (opts) =>
      scope.issueNumber === null ? needsIssue('review') : reviewer.review(opts),

    triage: async (opts) =>
      scope.issueNumber === null ? needsIssue('triage') : triager.triage(opts),

    spec: async (opts) => (scope.issueNumber === null ? needsIssue('spec') : specStep.spec(opts)),

    async notify(opts) {
      log.info('Issue factory flow notice', {
        namespace: 'factory',
        runId: scope.runId,
        level: opts.level ?? 'info',
        message: opts.message,
      });
      return { ok: true };
    },

    runCommand: (opts) => inCheckout(() => runCommandStep(core, caps, opts)),

    integrate: () => inCheckout(() => integration.integrate()),

    async setStatus() {
      return refused('set_status', 'the run has no thread of its own.');
    },

    async setStage() {
      return refused('set_stage', 'the run has no thread of its own.');
    },

    requestApproval: (opts) => approvalGates.requestApproval(opts),
  };
}
