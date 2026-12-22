/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: application
 *
 * The coordination capability of a run's flow attempt (openspec
 * factory-step-capabilities, D7): the factory's other runs' paths, its review
 * slots, the merge queue (openspec factory-integration), stacking on a blocker
 * (D10), early integration (D8), the queue's order by size (D11) and the spec
 * stage.
 */

import { contractOf } from '@funny/shared/contracts/factory';

import { log } from '../../../../lib/logger.js';
import { dependenciesOf } from '../../admission/index.js';
import { createFactoryBatchesRepository, type QueueMember } from '../../landing/index.js';
import { busyPathsOf, startSpecWriter } from '../../roles/index.js';
import { hasUnhandledComments, threadsOf, type FactoryRunView } from '../../runs/index.js';
import { getWatchedFactory, readWorkflowFiles } from '../../settings/index.js';
import type { FlowRunsContext, RunAttempt } from '../factory-flow-runs-provider.js';
import {
  DEFAULT_STAGE_LIMIT,
  GONE_STATES,
  pathChecks,
  stageGroup,
  type FactoryFlowRunsDeps,
} from '../factory-flow-runs-support.js';
import { createFactoryQueuePort, type FactoryQueuePort } from '../factory-queue-port.js';
import type { BlockerState } from '../factory-stacking.js';
import type { RunCoordination } from './coordination.js';

/** The run among the factory's other runs. */
export function runCoordinationOf(ctx: FlowRunsContext, attempt: RunAttempt): RunCoordination {
  const { deps } = ctx;
  const { job } = attempt;
  const { run, factory } = job;
  return {
    paths: {
      ignored: factory.overlapIgnoredPaths,
      busy: async () => {
        const others = await deps.runs.inFlight(factory.id);
        if (others.isErr()) return [];
        // A parked run holds no slot, so it is read apart: one waiting for a member's
        // approval (D6), or, for a run that stacks, any with its pull request open
        // (openspec factory-stack-on-path-overlap D2).
        const hold = factory.holdPathsAwaitingApproval ? { now: Date.now() } : null;
        const stacks = dependenciesOf(factory, run).dependencies === 'stack';
        const parked = hold || stacks ? await deps.runs.parkedWithPullRequest(factory.id) : null;
        return busyPathsOf(
          [...others.value, ...(parked?.isOk() ? parked.value : [])],
          run.id,
          run.stackedOn?.runId ?? null,
          hold,
          stacks,
        );
      },
      mergedSince: async (at) => {
        const runs = await deps.runs.list(factory.id);
        if (runs.isErr()) return [];
        return runs.value.flatMap((other) =>
          mergedInto(run, other, at) ? changedPathsOf(other) : [],
        );
      },
      hold: async (blockers, triage) => {
        const held = await deps.runs.holdForPaths(run.id, blockers, triage);
        return held.isOk() && held.value;
      },
      exclusive: (work) => pathChecks.run(factory.id, work),
    },
    otherPullRequests: async () => {
      const others = await deps.runs.inFlight(factory.id);
      if (others.isErr()) return [];
      return others.value.flatMap((other) =>
        other.id !== run.id && other.prUrl ? [other.prUrl] : [],
      );
    },
    reviewSlot: async (holder, signal) => {
      const grant = await ctx.gate.acquire({
        group: stageGroup('review', factory.id),
        limit: DEFAULT_STAGE_LIMIT,
        holder: `${run.id}/review/${holder}`,
        signal,
        onWait: () => {},
      });
      return grant.kind === 'slot' ? grant.release : () => {};
    },
    queue: queueFor(ctx, attempt.controller.signal) ?? null,
    stacking: {
      stackedOn: run.stackedOn,
      blockerState: () => blockerStateOf(deps, run.stackedOn),
    },
    registerEarly: (early) => ctx.earlyOf.set(run.id, early),
    onChangeSize: (lines) => {
      const order = ctx.mergeOrder.get(run.id) ?? { blocker: false };
      ctx.mergeOrder.set(run.id, { ...order, lines });
    },
    spec: {
      enabled: attempt.flow.hasSpecStep,
      start: async (agent) => {
        // Kept on the run: a writer started again outside the flow runs with it.
        const kept = await deps.runs.updateSpec(run.id, (current) => ({
          revision: current?.revision ?? 0,
          ...current,
          agent,
        }));
        if (kept.isErr()) {
          log.warn('Issue factory could not keep the agent of the spec writer', {
            namespace: 'factory',
            runId: run.id,
            error: kept.error.message,
          });
        }
        const now = (await deps.runs.get(run.id)).unwrapOr(null);
        if (!now) return;
        const started = await startSpecWriter(now);
        if (started.isErr()) {
          log.warn('Issue factory could not start a spec writer', {
            namespace: 'factory',
            runId: run.id,
            error: started.error,
          });
        }
      },
    },
  };
}

/**
 * Whether `other` merged into the base branch of `run` at `at` or later. `at`
 * is when a triage answered, from a checkout taken before: a merge of that
 * same instant is not in it.
 */
function mergedInto(run: FactoryRunView, other: FactoryRunView, at: string): boolean {
  if (other.id === run.id || other.state !== 'merged' || !other.completedAt) return false;
  if ((other.baseBranch ?? null) !== (run.baseBranch ?? null)) return false;
  return Date.parse(other.completedAt) >= Date.parse(at);
}

/** The paths a merged run changed: its pull request's files, else its contract's likely paths. */
const changedPathsOf = (run: FactoryRunView): string[] =>
  run.risk?.paths ?? contractOf(run)?.likelyPaths ?? [];

/** Where a stacked run's blocker stands (D10): merged, still worked on, or gone without merging. */
async function blockerStateOf(
  deps: FactoryFlowRunsDeps,
  stackedOn: FactoryRunView['stackedOn'],
): Promise<BlockerState> {
  if (!stackedOn) return 'merged';
  const blocker = (await deps.runs.get(stackedOn.runId)).unwrapOr(null);
  if (!blocker) return 'gone';
  if (blocker.state === 'merged') return 'merged';
  return GONE_STATES.has(blocker.state) ? 'gone' : 'in-flight';
}

/**
 * The merge queue for a run's `merge` step (openspec factory-integration
 * D2): absent where the GitHub side cannot build per-enabler providers.
 * A member that lands is recorded merged on its own run, and its threads'
 * worktrees are cleaned up as its own flow would.
 */
function queueFor(ctx: FlowRunsContext, signal: AbortSignal): FactoryQueuePort | undefined {
  const { deps } = ctx;
  const integrationFor = deps.github.pullRequests.integrationFor;
  if (!integrationFor) return undefined;
  const run = async (runId: string) => (await deps.runs.get(runId)).unwrapOr(null);
  /** The default branch's GitHub Actions workflows, read as the leader's enabler; null if unreadable. */
  const readWorkflows = (leader: QueueMember) =>
    readWorkflowFiles(deps.github, {
      repo: leader.repo,
      ownerId: leader.userId,
      projectId: leader.projectId,
    });
  return createFactoryQueuePort({
    batches: deps.batches ?? createFactoryBatchesRepository(),
    run,
    factory: getWatchedFactory,
    record: async (runId, input) => {
      const live = await ctx.updateInFlight(runId, input);
      if (!live.isOk() || !live.value || input.state !== 'merged') return;
      if (deps.closeSuperseded) void deps.closeSuperseded(runId);
      if (!deps.cleanupMerged) return;
      const merged = await run(runId);
      const factory = merged ? await getWatchedFactory(merged.factoryId) : null;
      if (merged && factory) await deps.cleanupMerged(factory.userId, threadsOf(merged));
    },
    integrationFor: (owner) => integrationFor(owner),
    unhandledComments: hasUnhandledComments,
    contains: async (member, sha) => {
      const distance = await deps.github.pullRequests.baseDistance(
        {
          userId: member.userId,
          projectId: member.projectId,
          repo: member.repo,
          number: member.prNumber,
        },
        sha,
        member.headSha,
      );
      return distance.isOk() && distance.value.behindBy === 0;
    },
    workflows: (leader) => readWorkflows(leader),
    signal,
  });
}
