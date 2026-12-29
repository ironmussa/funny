/**
 * @domain subdomain: Workflow Runs
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * Drives stored workflow runs (openspec durable-workflow-runs, D4). One server
 * drives a run at a time, by a lease it renews; a sweep takes the runs whose
 * driver stopped. What a run does is compiled from the bundle stored with it,
 * and the engine replays the steps its journal holds.
 *
 * A driver lets go of a run in two ways. When the server stops, or another one
 * took the run, the steps' agents and commands go on for the next driver. When
 * the run ended under it (its owner cancelled it), they are stopped.
 */
import { runPipeline, type ConcurrencyGate, type PipelineDefinition } from '@funny/pipelines';
import type { AgentDefinition } from '@funny/shared';
import { scheduleRepeating } from '@funny/shared/async';
import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import {
  openWorkflowBundle,
  workflowBundleSchema,
  type OpenedBundle,
  type WorkflowBundle,
} from '@funny/workflows';
import { compileYamlPipeline, type YamlPipelineContext } from '@funny/workflows/compiler';
import { err, ok, type Result } from 'neverthrow';
import { z } from 'zod';

import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import type { WaitThread } from '../thread-waits/thread-waits.js';
import { createAnswerBell } from './approval-step.js';
import { closeApprovalsOf } from './approval-store.js';
import { runChanged, runEnded, stepReporter, type ToBrowser } from './run-events.js';
import { createRunJournal, engineExecutionOf, executionRepository } from './run-journal.js';
import { createRunProvider, type ThreadLifecycle } from './run-provider.js';
import {
  abandonedRuns,
  endRun,
  getRun,
  holdsRun,
  insertRun,
  releaseRun,
  reopenRun,
  takeRun,
  updateHeldRun,
  type NewWorkflowRun,
  type WorkflowRunRow,
} from './run-store.js';
import type { RunnerGateway } from './runner-gateway.js';
import type { StepHost } from './step-host.js';
import { unfinishedWork } from './step-work.js';

const NAMESPACE = 'workflow-runs';
const RENEW_MS = 30_000;
const LEASE_MS = 2 * 60_000;
/** Under the server's own five seconds to stop. */
const STOP_GRACE_MS = 3_000;

export const NO_ACCESS =
  'The run stopped: its owner may no longer work in this project, or their account is not active.';

export interface RunDriverDeps {
  /** Names this server process in the leases it takes. */
  owner: string;
  runner: RunnerGateway;
  lifecycle: ThreadLifecycle;
  waitThread: WaitThread;
  gate: ConcurrencyGate;
  toBrowser: ToBrowser;
  mayStartWork(userId: string, projectId: string): Promise<boolean>;
  now?: () => number;
  renewMs?: number;
  leaseMs?: number;
  /** How often a step asks the runner again (tests shorten it). */
  retryMs?: number;
}

/** A run this server drives. */
interface Drive {
  controller: AbortController;
  /** The run goes on elsewhere: leave its agents and commands working. */
  letGo: boolean;
  done: Promise<void>;
}

const storedInputs = z.record(z.string(), z.json());

export type RunDriver = ReturnType<typeof createRunDriver>;

export function createRunDriver(deps: RunDriverDeps) {
  const now = deps.now ?? Date.now;
  const leaseMs = deps.leaseMs ?? LEASE_MS;
  const drives = new Map<string, Drive>();
  const bell = createAnswerBell();
  let stopping = false;
  const leaseEnd = () => now() + leaseMs;

  function drive(run: WorkflowRunRow): void {
    const state: Drive = {
      controller: new AbortController(),
      letGo: stopping,
      done: Promise.resolve(),
    };
    drives.set(run.id, state);
    state.done = work(run, state)
      .catch((error) => {
        // Its lease expires, and a sweep takes the run again.
        log.error('Workflow run driver stopped', {
          namespace: NAMESPACE,
          runId: run.id,
          error: errorMessage(error),
        });
      })
      .finally(() => drives.delete(run.id));
  }

  /** End a run, for its driver (`owner`) or its user. False: it ended before. */
  async function finish(
    run: WorkflowRunRow,
    outcome: 'completed' | 'failed' | 'cancelled',
    error?: string,
    owner?: string,
  ): Promise<boolean> {
    if (!(await endRun({ runId: run.id, owner }, outcome, now(), error))) return false;
    await closeApprovalsOf(run.id, now());
    runEnded(deps.toBrowser, run, outcome, now(), error);
    return true;
  }

  /** Run what is left of `run`, and store its end. */
  async function work(run: WorkflowRunRow, state: Drive): Promise<void> {
    const lease = { runId: run.id, owner: deps.owner };
    const end = async (outcome: 'completed' | 'failed', error?: string) => {
      await finish(run, outcome, error, deps.owner);
    };
    const compiled = compileStored(run);
    if (compiled.isErr()) return end('failed', compiled.error);

    const { definition, context, gate, journal, reporter } = await engineOf(
      run,
      state,
      compiled.value,
    );
    const renewal = keepLease(run, state);
    const result = await runPipeline(definition, context, {
      runId: run.id,
      signal: state.controller.signal,
      journal,
      gate,
      onStateChange: ({ kind, nodeName }) => {
        if (kind === 'waiting_slot') reporter.showNode(nodeName, 'waiting_slot');
      },
      stopGraceMs: STOP_GRACE_MS,
    }).finally(() => renewal.stop());

    if (state.letGo && result.outcome !== 'completed') return releaseRun(lease);
    // Aborted without letting go: it ended already.
    if (result.outcome === 'cancelled') return;
    await end(result.outcome, result.error);
  }

  /** Renew the lease while the run works; stop driving once it is not ours. */
  function keepLease(run: WorkflowRunRow, state: Drive) {
    let renewedAt = now();
    const lost = async () => {
      // A run that is gone, or ended, takes its agents with it.
      const stored = await getRun(run.id).catch(() => run);
      state.letGo = stored?.status === 'running';
      state.controller.abort();
    };
    return scheduleRepeating(async () => {
      if (state.controller.signal.aborted) return;
      const held = await updateHeldRun(
        { runId: run.id, owner: deps.owner },
        { leaseExpiresAt: leaseEnd() },
      ).catch(() => undefined);
      if (held) renewedAt = now();
      // Without a database for a while the lease may still be ours.
      else if (held === false || now() - renewedAt >= leaseMs) await lost();
    }, deps.renewMs ?? RENEW_MS);
  }

  /** The engine's side of a run: its context, journal and concurrency gate. */
  async function engineOf(run: WorkflowRunRow, state: Drive, { definition, inputs }: CompiledRun) {
    const lease = { runId: run.id, owner: deps.owner };
    const reporter = stepReporter(deps.toBrowser, run);
    const waiting = new Set<string>();
    const showWait = async () => {
      const waitReason = waiting.size > 0 ? 'runner' : null;
      if (await updateHeldRun(lease, { waitReason })) runChanged(deps.toBrowser, run);
    };
    if (run.waitReason !== null) await showWait();
    const host: StepHost = {
      run,
      runner: deps.runner,
      waitThread: deps.waitThread,
      released: () => state.letGo,
      asks: (nodeId) => {
        reporter.showNode(nodeId, 'waiting_approval');
        runChanged(deps.toBrowser, run);
      },
      answerOf: bell.wait,
      now,
      retryMs: deps.retryMs,
      waitingForRunner: async (key, waits) => {
        const before = waiting.size;
        if (waits) waiting.add(key);
        else waiting.delete(key);
        if (before === 0 || waiting.size === 0) {
          if (before !== waiting.size) await showWait();
        }
      },
    };

    let currentStep = run.currentStep;
    const journal = createRunJournal({
      runId: run.id,
      live: () => context,
      held: () => holdsRun(lease),
      recorded: async (step) => {
        // A step this server lets go of is still at work for the next one.
        if (!state.letGo) reporter.recorded(step);
        if (step.status !== 'running' || step.nodeId === currentStep) return;
        currentStep = step.nodeId;
        await updateHeldRun(lease, { currentStep });
      },
    });
    // A group named in one user's YAML never holds a slot of another's, or of the factory's.
    const gate: ConcurrencyGate = {
      acquire: (request) =>
        deps.gate.acquire({
          ...request,
          group: `workflow-run:${run.projectId}:${run.userId}:${request.group}`,
        }),
    };
    const context: YamlPipelineContext = {
      provider: createRunProvider(host, deps.lifecycle),
      progress: { onStepProgress: () => {}, onPipelineEvent: () => {} },
      // The runner resolves it in the thread's checkout.
      cwd: '.',
      inputs,
      outputs: {},
      nested: { journal, gate },
    };
    return { definition, context, journal, gate, reporter };
  }

  /**
   * What a run nobody drives here left working on the runner, read now (its
   * rows may go with its thread), as a function that stops it in the background.
   */
  async function recordedWork(run: WorkflowRunRow): Promise<() => void> {
    const stored = await executionRepository.load(run.id);
    const unfinished = stored
      .unwrapOr([])
      // A server that stopped in order left its steps as cancelled, their agents working.
      .filter(({ status }) => status === 'running' || status === 'cancelled')
      .map((execution) =>
        unfinishedWork({ ...execution, ...engineExecutionOf(run.id, execution.nodeId) }),
      );
    const stop = async () => {
      for (const { threadIds, stepKeys } of unfinished) {
        for (const threadId of threadIds) await deps.runner.stopThread(run.userId, threadId);
        for (const key of stepKeys) await deps.runner.stopStep(run.userId, run.threadId, key);
      }
    };
    return () => {
      void stop().catch((error) =>
        log.warn('Could not stop what a workflow run started', {
          namespace: NAMESPACE,
          runId: run.id,
          error: errorMessage(error),
        }),
      );
    };
  }

  /** Take one run nobody drives, if its owner may still work there. */
  async function takeOver(runId: string): Promise<void> {
    const run = await takeRun({ runId, owner: deps.owner }, now(), leaseEnd());
    if (!run) return;
    if (await deps.mayStartWork(run.userId, run.projectId)) {
      log.info('Workflow run taken over', { namespace: NAMESPACE, runId, threadId: run.threadId });
      metric('workflow_run.taken_over', 1, { unit: '1' });
      drive(run);
      return;
    }
    if (await finish(run, 'failed', NO_ACCESS, deps.owner)) (await recordedWork(run))();
  }

  return {
    /** Store a new run and start driving it. False: the thread has a working run. */
    async start(run: NewWorkflowRun): Promise<boolean> {
      if (!(await insertRun(run, { owner: deps.owner, expiresAt: leaseEnd() }))) return false;
      metric('workflow_run.started', 1, { unit: '1', attributes: { source: run.source } });
      const stored = await getRun(run.id);
      if (stored) {
        runChanged(deps.toBrowser, stored);
        drive(stored);
      }
      return true;
    },

    /** Make a failed run work again. False: it is not failed. Throws as `reopenRun` does. */
    async resume(runId: string): Promise<boolean> {
      const run = await reopenRun({ runId, owner: deps.owner }, leaseEnd());
      if (!run) return false;
      metric('workflow_run.resumed', 1, { unit: '1' });
      runChanged(deps.toBrowser, run);
      drive(run);
      return true;
    },

    /** End a working run for its owner, and stop what it started. False: it ended before. */
    async cancel(run: WorkflowRunRow): Promise<boolean> {
      if (!(await finish(run, 'cancelled'))) return false;
      const local = drives.get(run.id);
      if (local) local.controller.abort();
      // Another server that drives it sees the end at its next renewal; do not wait for that.
      else (await recordedWork(run))();
      return true;
    },

    /** An approval has its answer: go on with the step that waits for it here. */
    answered: (approvalId: string): void => bell.ring(approvalId),

    /** Take every run whose driver stopped. */
    async sweep(): Promise<void> {
      for (const runId of await abandonedRuns(now())) {
        if (stopping) return;
        if (!drives.has(runId)) await takeOver(runId);
      }
    },

    /** Let go of every run: this server stops. Their agents and commands go on. */
    async stop(): Promise<void> {
      stopping = true;
      const open = [...drives.values()];
      for (const state of open) {
        state.letGo = true;
        state.controller.abort();
      }
      await Promise.all(open.map((state) => state.done));
    },

    /** When this server is done with the run (tests). */
    settled: (runId: string): Promise<void> => drives.get(runId)?.done ?? Promise.resolve(),
  };
}

// ── The stored definition ───────────────────────────────────

interface CompiledRun {
  definition: PipelineDefinition<YamlPipelineContext>;
  inputs: YamlPipelineContext['inputs'];
}

function compileStored(run: WorkflowRunRow): Result<CompiledRun, string> {
  const bundle = parseStoredJson(workflowBundleSchema, run.definition, 'workflow definition');
  if (!bundle.ok) return err(bundle.error);
  const inputs = parseStoredJson(storedInputs, run.inputs, 'workflow inputs');
  if (!inputs.ok) return err(inputs.error);
  const opened = openWorkflowBundle(bundle.value);
  if (!opened.ok) return err(opened.error);
  return compileBundle(opened.opened).map((definition) => ({ definition, inputs: inputs.value }));
}

/** Compile the bundle's workflows, a called one before its callers; the last one is the run's. */
export function compileBundle({
  bundle,
  ordered,
}: OpenedBundle): Result<PipelineDefinition<YamlPipelineContext>, string> {
  const compiled: Record<string, PipelineDefinition<YamlPipelineContext>> = {};
  try {
    for (const workflow of ordered) {
      compiled[workflow.name] = compileYamlPipeline(workflow, {
        resolveAgent: (name) => agentOf(bundle, name),
        subPipelines: compiled,
      });
    }
  } catch (error) {
    return err(errorMessage(error));
  }
  return ok(compiled[bundle.name]!);
}

function agentOf(bundle: WorkflowBundle, name: string): AgentDefinition | undefined {
  const agent = bundle.agents[name];
  // SAFETY: the runner's registry wrote these fields; a provider, model or mode this server does
  // not know is refused by `stepAgentOptions` or by the runner when the thread is created.
  return agent && ({ ...agent, systemPrompt: '' } as AgentDefinition);
}
