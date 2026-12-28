/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * The factory action provider of one flow run (`factory-flow-runs.ts`): its
 * scope, and its step capabilities (openspec factory-step-capabilities),
 * built once per attempt from the host's ports and the stored run.
 */

import type { ConcurrencyGate } from '@funny/pipelines';
import { EMPTY_INTEGRATE_CONFIG } from '@funny/workflows';
import type { ActionProvider } from '@funny/workflows/compiler';

import type { WaitThread } from '../../thread-waits/thread-waits.js';
import type { FactoryFlow } from '../flow/index.js';
import { factoryRunBranch, type FactoryRunView, type UpdateRunInput } from '../runs/index.js';
import type { projectAgentDefaults } from '../settings/index.js';
import { createFactoryActionProvider, type FactoryRunScope } from './factory-action-provider.js';
import type { EarlyIntegration } from './factory-early-integration.js';
import type { RunSettlement } from './factory-flow-runs-settle.js';
import {
  flowOf,
  type FactoryFlowRunsDeps,
  type FactoryRunJob,
} from './factory-flow-runs-support.js';
import type { StageEnvironments } from './factory-stage-environment.js';
import { buildStepCapabilities } from './factory-step-capabilities/build.js';

/** What orders a run in the merge group: whether it blocks other runs, and its size. */
export interface MergeOrder {
  blocker: boolean;
  lines?: number;
}

/** What every run's provider of one `createFactoryFlowRuns` shares. */
export interface FlowRunsContext {
  deps: FactoryFlowRunsDeps;
  updateInFlight: RunSettlement['updateInFlight'];
  /** Each running flow's early integration (D8), by its run id. */
  earlyOf: Map<string, EarlyIntegration>;
  /** Each run's merge order, by its run id. */
  mergeOrder: Map<string, MergeOrder>;
  gate: ConcurrencyGate;
  waitThread: WaitThread;
  /** The triage and review threads' wait (`waitRoleThread` of the deps). */
  waitRoleThread: WaitThread;
}

/** What a run's steps are bound to; a run without an issue is titled by its trigger or flow. */
export const scopeOf = (job: FactoryRunJob): FactoryRunScope => ({
  runId: job.run.id,
  userId: job.factory.userId,
  projectId: job.factory.projectId,
  repo: job.repo,
  mode: job.mode,
  issueNumber: job.issue?.number ?? null,
  issueTitle: job.issue?.title ?? job.run.triggerName ?? flowOf(job),
  branch: factoryRunBranch(job.run),
  issueUrl: job.issue?.url,
  baseBranch: job.run.baseBranch,
});

/** Whether another queued run of the factory waits for this run's issue (it is a blocker). */
export async function blocksOthers(
  deps: FactoryFlowRunsDeps,
  job: FactoryRunJob,
): Promise<boolean> {
  // A run without an issue blocks nobody: blockers are issues.
  const issue = job.run.issueNumber;
  if (issue === null) return false;
  const queued = await deps.runs.queue(job.factory.id);
  if (queued.isErr()) return false;
  return queued.value.some((run) => run.waitReason?.blockers.includes(issue));
}

/** One run's flow attempt, as its provider sees it. */
export interface RunAttempt {
  job: FactoryRunJob;
  scope: FactoryRunScope;
  controller: AbortController;
  flow: FactoryFlow;
  /** What each stage allows its agent; null when the factory limits none. */
  stages: StageEnvironments;
  projectDefaults: Awaited<ReturnType<typeof projectAgentDefaults>>;
  /** What each agent step ran with, after the steps an earlier attempt recorded. */
  stepOptions: FactoryRunView['stepOptions'];
  /** The role threads the run started, after the ones an earlier attempt recorded. */
  roleThreads: FactoryRunView['roleThreads'];
  record: (input: UpdateRunInput) => Promise<void>;
  /** The run has no journal rows: it replays its recorded threads instead. */
  legacyReplay: boolean;
}

/** The factory action provider a run's flow executes with. */
export function createRunProvider(ctx: FlowRunsContext, attempt: RunAttempt): ActionProvider {
  const { flow, stages, controller } = attempt;
  return createFactoryActionProvider({
    ...buildStepCapabilities(ctx, attempt),
    flow: {
      integrate: flow.integrate ?? EMPTY_INTEGRATE_CONFIG,
      integrates: flow.workflow.nodes.some((node) => node.integrate),
      stages,
      changeKinds: flow.regressionProof?.changeKinds ?? [],
    },
    signal: controller.signal,
  });
}
