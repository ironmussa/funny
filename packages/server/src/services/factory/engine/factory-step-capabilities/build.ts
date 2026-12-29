/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: application
 *
 * The step capabilities of one run's flow attempt, built from the flow runs'
 * host ports (`FactoryFlowRunsDeps`) and the stored run (openspec
 * factory-step-capabilities, D7). Every runner call is made as the run's
 * enabler (`scope.userId`): runner isolation holds here, once per attempt.
 */

import type { RefusedConnection } from '@funny/core/agents';
import { sleep } from '@funny/shared/async';
import {
  factoryEffortLevelSchema,
  lintCleanupSource,
  runChangeKind,
} from '@funny/shared/contracts/factory';

import { log } from '../../../../lib/logger.js';
import {
  FACTORY_RESUME_PROMPT,
  lastAgentError,
  refusedConnectionsSince,
  lastThreadMessage,
  readLastTurn,
  roleThreadWait,
  threadFailureReason,
  type InterruptionHooks,
  type WaitThread,
} from '../../../thread-waits/thread-waits.js';
import { createRoleRunner, type RoleAgent, type RoleRunner } from '../../role-runner/index.js';
import {
  createAccountPausesRepository,
  hasUnhandledComments,
  IN_FLIGHT_STATES,
  NO_FREE_SLOT,
  noteGateOutcome,
  noteGateResolution,
} from '../../runs/index.js';
import { getWatchedFactory } from '../../settings/index.js';
import { PREPARE_POLL_MS } from '../factory-action-provider/preparing.js';
import type { FactoryContinuation } from '../factory-action-provider/shared.js';
import type { FlowRunsContext, RunAttempt } from '../factory-flow-runs-provider.js';
import {
  findLaunchedThread,
  followedUpSince,
  readThreadStatus,
  recordApprovalMove,
  threadCompletedAt,
} from '../factory-flow-runs-support.js';
import { heldToStage, setStageEnvironment } from '../factory-stage-environment.js';
import { accountLimitHooks } from './build-account-limit.js';
import { runCoordinationOf } from './build-coordination.js';
import { runIssueOf, runPullRequestOf } from './build-github.js';
import type { RunGates } from './gates.js';
import type { StepCapabilities } from './index.js';
import type { RunRecord } from './record.js';
import type { RunThreads, StepRole, WorktreePreparation } from './threads.js';

/** A refused connection as the run records it: `host:port`, or the host alone. */
const hostOf = (refused: RefusedConnection): string =>
  refused.port === null ? refused.host : `${refused.host}:${refused.port}`;

/** The step capabilities of `attempt`, built once. */
export function buildStepCapabilities(ctx: FlowRunsContext, attempt: RunAttempt): StepCapabilities {
  const record = runRecordOf(ctx, attempt);
  return {
    record,
    threads: runThreadsOf(ctx, attempt, record),
    issue: runIssueOf(ctx.deps, attempt),
    pullRequest: runPullRequestOf(ctx.deps, attempt),
    gates: runGatesOf(ctx, attempt),
    coordination: runCoordinationOf(ctx, attempt),
  };
}

/** The run's row: the attempt's snapshot of it, and its writes. */
function runRecordOf(ctx: FlowRunsContext, attempt: RunAttempt): RunRecord {
  const { deps } = ctx;
  const { job, scope, controller } = attempt;
  const { run } = job;
  /** Log a write the run refused; the step goes on. */
  const warn = (message: string, extra: Record<string, string>, error: string) =>
    log.warn(message, { namespace: 'factory', runId: run.id, ...extra, error });
  return {
    scope,
    stored: {
      threadIds: run.threadIds,
      prUrl: run.prUrl,
      metrics: run.metrics ?? null,
      reviews: run.reviews,
      regressionProof: run.regressionProof ?? null,
      triage: run.triage ?? null,
      admittedAt: run.admittedAt ?? run.startedAt ?? null,
      launchStartedAt: run.launchStartedAt,
      specValidation: run.spec?.approved?.spec.validation ?? [],
      approvedSpec: run.spec?.approved?.spec ?? null,
    },
    legacyReplay: attempt.legacyReplay,
    write: attempt.record,
    enterStage: async (stage) => {
      const entered = await deps.runs.enterStage(run.id, stage);
      if (entered.isErr() || entered.value) return null;
      const stored = await deps.runs.get(run.id);
      const state = stored.isOk() ? stored.value?.state : undefined;
      // Still in flight, in a state that does not lead here: the step fails and
      // the run is parked. Aborted, it would write no end and be resumed forever.
      if (IN_FLIGHT_STATES.some((inFlight) => inFlight === state)) {
        return `The run cannot enter its ${stage} step from the state "${state}".`;
      }
      // Stopped or parked elsewhere: stop driving it.
      controller.abort();
      return 'The run was stopped.';
    },
    noteStepOptions: async (entry) => {
      attempt.stepOptions.push(entry);
      await attempt.record({ stepOptions: [...attempt.stepOptions] });
    },
    noteRefusedHosts: async (stepId, threadId, hosts) => {
      const entry = [...attempt.stepOptions]
        .reverse()
        .find((one) => one.stepId === stepId && one.threadId === threadId);
      if (!entry || hosts.length === 0) return;
      entry.refusedHosts = [...new Set([...(entry.refusedHosts ?? []), ...hosts])];
      await attempt.record({ stepOptions: [...attempt.stepOptions] });
    },
    noteRoleThread: async (role, threadId, agent?: RoleAgent) => {
      if (attempt.roleThreads.some((entry) => entry.threadId === threadId)) return;
      const entry: (typeof attempt.roleThreads)[number] = {
        role,
        threadId,
        startedAt: new Date().toISOString(),
      };
      if (agent) {
        entry.provider = agent.provider;
        entry.model = agent.model;
        entry.effort = factoryEffortLevelSchema.nullable().catch(null).parse(agent.effort);
      }
      attempt.roleThreads.push(entry);
      await attempt.record({ roleThreads: [...attempt.roleThreads] });
    },
    gates: {
      decided: (decision) =>
        noteGateOutcome({ ...decision, runId: run.id, factoryId: run.factoryId }),
      resolved: (event) => noteGateResolution(run.id, event),
    },
    // A member approves while the run waits: read from its row each time.
    approval: {
      approved: async (sha) => {
        const now = await deps.runs.get(run.id);
        return now.isOk() && now.value?.mergeApproval?.sha === sha;
      },
      current: async () => {
        const now = await deps.runs.get(run.id);
        return now.isOk() ? (now.value?.mergeApproval ?? null) : null;
      },
      carry: async (from, to, move) => {
        const carried = await deps.runs.carryMergeApproval(run.id, from, to, move);
        if (carried.isOk()) return carried.value;
        warn(
          'Issue factory could not move the merge approval to the new commit',
          { from, to },
          carried.error.message,
        );
        return false;
      },
      noteGap: async (approved, gap) => {
        const noted = await deps.runs.noteApprovalGap(run.id, approved, gap);
        if (noted.isErr()) {
          warn(
            'Issue factory could not record what changed since the approved commit',
            { approved },
            noted.error.message,
          );
        }
      },
      moved: (move) => recordApprovalMove(move, scope.projectId, run.issueNumber),
    },
  };
}

/**
 * What the run's waits do about a runner interruption: resume the thread with
 * a follow-up as the enabler (on the enabler's runner only: `followUp` routes
 * through the thread owner's runner, never another), say on the run that it
 * waits for the runner, and stop a thread whose interruptions failed its step.
 * They also wait through the account usage limit (`accountLimit`). Without
 * follow-ups on this host the waits only wait.
 */
function interruptionHooks(
  ctx: FlowRunsContext,
  attempt: RunAttempt,
  continuation: FactoryContinuation | null,
  abandon: (threadId: string) => Promise<void>,
): InterruptionHooks | undefined {
  const send = continuation?.followUpOffBranch;
  if (!send) return undefined;
  const { runId } = attempt.scope;
  return {
    // Off the run's branch: a resume continues the thread's own turn, wherever it is.
    resume: (threadId) => send(threadId, FACTORY_RESUME_PROMPT),
    waitingForRunner: async (waiting) => {
      const noted = await ctx.deps.runs.noteRunnerWait(runId, waiting);
      if (noted.isErr()) {
        log.warn('Issue factory could not record that a run waits for its runner', {
          namespace: 'factory',
          runId,
          waiting,
          error: noted.error.message,
        });
      }
    },
    stop: abandon,
    accountLimit: accountLimitHooks(
      {
        pauses: ctx.deps.accountPauses ?? createAccountPausesRepository(),
        runs: ctx.deps.runs,
        send,
      },
      attempt.scope,
    ),
  };
}

/** The run's threads on the enabler's runner, and its role runners. */
function runThreadsOf(ctx: FlowRunsContext, attempt: RunAttempt, record: RunRecord): RunThreads {
  const { deps } = ctx;
  const { job, scope } = attempt;
  const { userId } = scope;
  const abandon = async (threadId: string) => deps.stopThreads?.(userId, [threadId]);
  const launch: RunThreads['launch'] = async (body) =>
    heldToStage(await deps.launch({ userId, body }), body.stageEnvironment, abandon);
  const lastMessage = deps.lastThreadMessage ?? lastThreadMessage;
  const followUp = deps.followUp;
  const continuation: FactoryContinuation | null = followUp
    ? {
        // The run's branch: a worktree switched away refuses the step.
        followUp: async (threadId, content, options, environment) => {
          // Before the message starts its agent, which reads it.
          if (environment) await setStageEnvironment(threadId, environment);
          return followUp(userId, threadId, content, scope.branch, { ...options });
        },
        completedAt: threadCompletedAt,
        followedUpSince,
        // A reviewer's thread is on its own branch: no branch guard.
        followUpOffBranch: (threadId, content) => followUp(userId, threadId, content),
      }
    : null;
  const proof = deps.proof;
  const hooks = interruptionHooks(ctx, attempt, continuation, abandon);
  /** A wait that resumes its thread when its runner interrupted it and did not resume it. */
  const resuming =
    (wait: WaitThread): WaitThread =>
    (threadId, signal, after) =>
      wait(threadId, signal, after, hooks);

  /** One role runner per role: launched as the enabler, adopted by title, noted on the run. */
  const runners = new Map<StepRole, RoleRunner>();
  const role = (name: StepRole): RoleRunner => {
    const known = runners.get(name);
    if (known) return known;
    const runner = createRoleRunner(
      {
        launch,
        find: async (prefix, since) =>
          (await findLaunchedThread(scope, prefix, since, true)) ?? null,
        // A role's answer left in a turn that never ended is taken, and its thread stopped.
        wait: roleThreadWait(resuming(ctx.waitRoleThread), abandon, scope),
        finalMessage: async (threadId) => (await lastMessage(threadId)) ?? null,
        followUp: continuation?.followUpOffBranch
          ? { send: continuation.followUpOffBranch, completedAt: continuation.completedAt }
          : undefined,
        abandon,
        // Only an unchanged worktree (a read-only role's always is), with its branch.
        release: async (threadId) => {
          await deps.cleanupRoleThread?.(userId, threadId);
        },
        noted: async (threadId, agent) => record.noteRoleThread(name, threadId, agent),
      },
      { runId: scope.runId },
    );
    runners.set(name, runner);
    return runner;
  };

  return {
    launch,
    find: (titlePrefix, since) => findLaunchedThread(scope, titlePrefix, since),
    abandon,
    wait: resuming(ctx.waitThread),
    continuation,
    lastMessage,
    lastTurn: readLastTurn,
    lastError: lastAgentError,
    refusedHosts: async (threadId, since) =>
      (await refusedConnectionsSince(threadId, since)).map(hostOf),
    agentOptions: {
      // Read at every agent step: a change saved mid-run reaches the steps not started yet.
      overrides: async () =>
        (await getWatchedFactory(job.factory.id))?.stepOverrides ?? job.factory.stepOverrides,
      project: attempt.projectDefaults ?? null,
      stageAgents: async () =>
        (await getWatchedFactory(job.factory.id))?.stageAgents ?? job.factory.stageAgents,
    },
    removeUnchanged: async () => {
      const now = await deps.runs.get(job.run.id);
      const ids = now.isOk() && now.value ? now.value.threadIds : job.run.threadIds;
      return (await deps.cleanupUnchanged?.(userId, ids)) ?? [];
    },
    role,
    steps: deps.steps?.(userId) ?? null,
    proof: proof
      ? {
          startProof: (threadId, body) => proof(userId, threadId).startProof(threadId, body),
          pollProof: (threadId, proofId) => proof(userId, threadId).pollProof(threadId, proofId),
          cancelProof: async (threadId, proofId) =>
            proof(userId, threadId).cancelProof?.(threadId, proofId),
          pollMs: deps.proofPollMs,
          offlineGraceMs: deps.proofOfflineGraceMs,
        }
      : null,
    preparation: continuation && deps.setupStatus ? worktreePreparationOf(ctx, attempt) : null,
  };
}

/**
 * A preparing run's held thread and slot (openspec worktree-setup-queue, D9):
 * the thread's stored status, where its setup stands on the enabler's runner,
 * and the run's compare-and-sets on `preparing`.
 */
function worktreePreparationOf(ctx: FlowRunsContext, attempt: RunAttempt): WorktreePreparation {
  const { deps } = ctx;
  const { job, scope } = attempt;
  const runId = job.run.id;
  const warn = (what: string, error: string) =>
    log.warn(`Issue factory could not ${what} for a preparing run`, {
      namespace: 'factory',
      runId,
      error,
    });
  return {
    look: async (threadId) => {
      const status = await readThreadStatus(threadId);
      switch (status) {
        case null:
          return { kind: 'missing' };
        case 'setting_up':
          return {
            kind: 'setting-up',
            setup: (await deps.setupStatus?.(scope.userId, threadId)) ?? null,
          };
        case 'idle':
          return { kind: 'ready' };
        case 'failed':
          return { kind: 'failed', reason: await threadFailureReason(threadId) };
        default:
          return { kind: 'started' };
      }
    },
    note: async (reason) => {
      const noted = await deps.runs.writePreparingReason(runId, reason);
      if (noted.isErr()) warn('record why it waits', noted.error.message);
    },
    takeSlot: async () => {
      const taken = await deps.runs.takeSlotFromPreparing(job.factory.id, runId);
      if (taken.isErr()) {
        warn('take a slot', taken.error.message);
        return 'busy';
      }
      if (taken.value === NO_FREE_SLOT) return 'busy';
      return taken.value ? 'taken' : 'gone';
    },
    adoptStarted: async () => {
      const moved = await deps.runs.adoptStartedFromPreparing(runId);
      if (moved.isErr()) warn('move to working', moved.error.message);
    },
    pause: (signal) => sleep(PREPARE_POLL_MS, signal),
  };
}

/** The factory's risk and merge settings, as the run was admitted with them. */
function runGatesOf(ctx: FlowRunsContext, attempt: RunAttempt): RunGates {
  const { factory, run } = attempt.job;
  return {
    policy: {
      sensitivePaths: factory.sensitivePaths,
      maxLowRiskLines: factory.sizeGateEnabled ? factory.maxLowRiskLines : null,
      sizeIgnoredPaths: factory.sizeIgnoredPaths,
      autoMerge: factory.autoMerge,
      approvalAdjustMaxLines: factory.approvalAdjustMaxLines,
    },
    // A member may mark the run while it waits: read from its row when a commit is classed.
    lintCleanup: async () => {
      const now = await ctx.deps.runs.get(run.id);
      return now.isOk() && now.value !== null && lintCleanupSource(now.value) !== null;
    },
    // A run that cannot be read is proved the strict way.
    changeKind: async () => {
      const now = await ctx.deps.runs.get(run.id);
      return now.isOk() && now.value ? runChangeKind(now.value).kind : 'behavior';
    },
    // Read when `merge` is entered: a comment may arrive while the checks run.
    unhandledComments: () => hasUnhandledComments(run.id),
  };
}
