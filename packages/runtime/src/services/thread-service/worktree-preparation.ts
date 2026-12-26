/**
 * @domain subdomain: Thread Management
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: Worktree, WorktreeSetup, Telemetry
 *
 * Prepares a thread's worktree (checkout, then ports / .env / postCreate
 * commands) and measures it. Every flow that gives a thread a new worktree
 * goes through here: a new worktree thread, an idle worktree thread that
 * starts, and a local thread converted to a worktree.
 *
 * Telemetry (Abbacchio, channel funny-runtime), one trace per preparation:
 * - span `worktree.prepare` (attrs: flow, outcome, `worktree.root_configured`,
 *   `create.ms`, `post_create.ms`, `post_create.errors`)
 *   - span `worktree.create` / `worktree.post_create` (the two phases)
 *   - span `worktree.setup.step` per progress step (attrs: step, label,
 *     status), e.g. `worktree:create`, `ports`, `cmd:bun install`
 * - histograms `worktree.prepare.duration` (flow, outcome) and
 *   `worktree.setup.step.duration` (step, flow, status), in ms.
 */

import { configuredWorktreeRoot, createWorktree } from '@funny/core/git';
import { setupWorktree, worktreeSparseExclude, type SetupProgressFn } from '@funny/core/ports';
import type { DomainError } from '@funny/shared/errors';
import { err, ok, type Result } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { recordHistogram, startSpan, type SpanHandle } from '../../lib/telemetry.js';
import { trackActivity } from '../activity-tracker.js';
import { createSetupProgressEmitter } from './helpers.js';
import { preparationStatus } from './preparation-status.js';

export type WorktreeFlow = 'create' | 'idle-start' | 'convert' | 'restore';

export interface PrepareWorktreeParams {
  projectPath: string;
  branchName: string;
  baseBranch?: string;
  /** Start from `origin/<baseBranch>`, fetched first (see `createWorktree`). */
  baseFromRemote?: boolean;
  /** Check the whole tree out, whatever the project's `worktree.exclude` says. */
  fullCheckout?: boolean;
  /** Check out `branchName` when it exists already (see `createWorktree`). */
  reuseExistingBranch?: boolean;
  /** Create the worktree at this folder (see `createWorktree`): a restore keeps the thread's path. */
  worktreePath?: string;
  userId: string;
  threadId: string;
  flow: WorktreeFlow;
  /** The thread's project, recorded on its activity. */
  projectId?: string;
  /** Also told every progress step (the caller keeps a record of them). */
  observe?: SetupProgressFn;
  /**
   * A worktree of `branchName` that already exists (left by an earlier
   * preparation that did not finish): it is reused instead of created, and
   * only its setup runs.
   */
  existingWorktreePath?: string;
  /**
   * Called once the checkout exists, before the setup commands run. A caller
   * that must not wait for the setup (`bun install` can take minutes) moves
   * the thread here; a throw fails the preparation.
   */
  onCreated?: (worktreePath: string) => Promise<void>;
  /**
   * Asked when a setup command gets its queue place: true (the thread was
   * deleted meanwhile) stops the setup before the command runs.
   */
  isCancelled?: () => Promise<boolean>;
}

/** A prepared worktree and how its setup went. */
export interface PreparedWorktree {
  path: string;
  /** The postCreate commands that still failed after their retries. */
  setupErrors: string[];
  /** The setup stopped because `isCancelled` said so. */
  cancelled: boolean;
}

type SetupResult = Awaited<ReturnType<typeof setupWorktree>>;

/** Longest error text kept on a span (stderr of a failed command can be huge). */
const MAX_ERROR_CHARS = 500;

/**
 * Create the worktree and run its setup. Resolves to the worktree path, or the
 * checkout error. Setup problems (ports, postCreate commands) are logged and
 * never block the thread, as before. An unexpected throw propagates so the
 * caller marks the thread failed.
 */
export async function prepareWorktree(
  params: PrepareWorktreeParams,
): Promise<Result<string, DomainError>> {
  return (await prepareWorktreeWithSetup(params)).map((prepared) => prepared.path);
}

/**
 * `prepareWorktree`, with how the setup went: a caller that must not start an
 * agent without its setup (`requireSetup`) reads `setupErrors`.
 */
export async function prepareWorktreeWithSetup(
  params: PrepareWorktreeParams,
): Promise<Result<PreparedWorktree, DomainError>> {
  // Tracked as an activity (track-background-activities): a failed postCreate
  // command fails the activity, though the thread still gets its worktree.
  let setupErrors: string[] = [];
  return trackActivity(
    {
      kind: 'worktree.setup',
      userId: params.userId,
      projectId: params.projectId,
      threadId: params.threadId,
      title: activityTitle(params.flow, params.branchName),
      input: { branch: params.branchName, baseBranch: params.baseBranch },
    },
    (activity) =>
      runPreparation(
        params,
        (label) => activity.step(label),
        (errors) => (setupErrors = errors),
      ),
    {
      failureOf: () =>
        setupErrors.length > 0 ? `Setup failed: ${setupErrors.join('; ').slice(0, 2000)}` : null,
    },
  );
}

/** A conversion is its own action in the activity panel, not a plain setup. */
function activityTitle(flow: WorktreeFlow, branchName: string): string {
  if (flow === 'convert') return `Convert thread to worktree ${branchName}`;
  if (flow === 'restore') return `Restore worktree ${branchName}`;
  return `Set up worktree ${branchName}`;
}

async function runPreparation(
  params: PrepareWorktreeParams,
  onStep: (label: string) => void,
  onSetupErrors: (errors: string[]) => void,
): Promise<Result<PreparedWorktree, DomainError>> {
  const { projectPath, branchName, baseBranch, reuseExistingBranch, userId, threadId, flow } =
    params;
  const root = startSpan('worktree.prepare', {
    attributes: {
      'thread.id': threadId,
      flow,
      'worktree.root_configured': configuredWorktreeRoot() !== null,
    },
  });
  const steps = createStepRecorder(root, flow);
  const emitToUser = createSetupProgressEmitter(userId, threadId);
  const onProgress: SetupProgressFn = (step, label, status, error) => {
    preparationStatus.observe(threadId, step, status);
    steps.record(step, label, status, error);
    emitToUser(step, label, status, error);
    params.observe?.(step, label, status, error);
    if (status === 'running') onStep(label);
  };

  let outcome: 'ok' | 'create_failed' | 'error' = 'error';
  preparationStatus.begin(threadId);
  try {
    const created = params.existingWorktreePath
      ? reuseWorktree(params.existingWorktreePath, onProgress)
      : await runPhase(root, 'create', () =>
          createWorktree(projectPath, branchName, baseBranch, onProgress, {
            reuseExistingBranch,
            fromRemote: params.baseFromRemote,
            worktreePath: params.worktreePath,
            sparseExclude: params.fullCheckout ? undefined : worktreeSparseExclude(projectPath),
          }),
        );
    if (created.isErr()) {
      outcome = 'create_failed';
      return err(created.error);
    }
    const worktreePath = created.value;
    await params.onCreated?.(worktreePath);
    const prepared = await runSetupPhase(params, root, worktreePath, onProgress);
    onSetupErrors(prepared.setupErrors);
    outcome = 'ok';
    return ok(prepared);
  } finally {
    finishPreparation(root, steps, threadId, flow, outcome);
  }
}

/** The setup commands of a created worktree, measured, and how they went. */
async function runSetupPhase(
  params: PrepareWorktreeParams,
  root: SpanHandle,
  worktreePath: string,
  onProgress: SetupProgressFn,
): Promise<PreparedWorktree> {
  const { projectPath, threadId, flow } = params;
  const setup = await runPhase(root, 'post_create', () =>
    setupWorktree(projectPath, worktreePath, onProgress, {
      isCancelled: params.isCancelled,
      onQueuePosition: (queue, position) => preparationStatus.queued(threadId, queue, position),
      onQueueWait: (wait) => recordQueueWait(root, wait),
    }),
  );
  logSetupProblems(threadId, flow, setup);
  if (setup.isErr()) {
    root.attributes['post_create.errors'] = 0;
    preparationStatus.end(threadId, 'failed');
    return { path: worktreePath, setupErrors: [setup.error.message], cancelled: false };
  }
  const { postCreateErrors, attempts, cancelled } = setup.value;
  root.attributes['post_create.errors'] = postCreateErrors.length;
  root.attributes['post_create.attempts'] = attempts;
  preparationStatus.end(threadId, postCreateErrors.length ? 'failed' : 'done');
  return { path: worktreePath, setupErrors: postCreateErrors.map(String), cancelled };
}

/** End the preparation's span, steps and status, and record how long it took. */
function finishPreparation(
  root: SpanHandle,
  steps: ReturnType<typeof createStepRecorder>,
  threadId: string,
  flow: WorktreeFlow,
  outcome: 'ok' | 'create_failed' | 'error',
): void {
  if (outcome !== 'ok') preparationStatus.end(threadId, 'failed');
  steps.endUnfinished();
  root.attributes.outcome = outcome;
  root.end(outcome === 'ok' ? 'ok' : 'error');
  recordHistogram('worktree.prepare.duration', root.durationMs, {
    unit: 'ms',
    attributes: { flow, outcome },
  });
  log.info('Worktree preparation finished', {
    namespace: 'worktree',
    threadId,
    flow,
    outcome,
    durationMs: root.durationMs,
    createMs: root.attributes['create.ms'],
    postCreateMs: root.attributes['post_create.ms'],
  });
}

/** The checkout step of a worktree that exists already. */
function reuseWorktree(
  worktreePath: string,
  onProgress: SetupProgressFn,
): Result<string, DomainError> {
  onProgress('worktree:create', `Reusing worktree ${worktreePath}`, 'running');
  onProgress('worktree:create', `Reusing worktree ${worktreePath}`, 'completed');
  return ok(worktreePath);
}

/** Run one phase as a child span of `root` and record its duration on `root`. */
async function runPhase<T, E>(
  root: SpanHandle,
  phase: 'create' | 'post_create',
  run: () => PromiseLike<Result<T, E>>,
): Promise<Result<T, E>> {
  const span = startSpan(`worktree.${phase}`, {
    traceId: root.traceId,
    parentSpanId: root.spanId,
    attributes: { 'thread.id': root.attributes['thread.id'] },
  });
  try {
    const result = await run();
    span.end(result.isOk() ? 'ok' : 'error');
    return result;
  } catch (error) {
    span.end('error', truncate(String(error)));
    throw error;
  } finally {
    root.attributes[`${phase}.ms`] = span.durationMs;
  }
}

/** One child span per progress step, opened on `running`, closed on completed / failed. */
function createStepRecorder(root: SpanHandle, flow: WorktreeFlow) {
  const open = new Map<string, SpanHandle>();

  const finish = (step: string, status: 'completed' | 'failed' | 'unfinished', error?: string) => {
    const span = open.get(step);
    if (!span) return;
    open.delete(step);
    span.attributes.status = status;
    span.end(status === 'completed' ? 'ok' : 'error', error ? truncate(error) : undefined);
    recordHistogram('worktree.setup.step.duration', span.durationMs, {
      unit: 'ms',
      attributes: { step, flow, status },
    });
  };

  return {
    record(step: string, label: string, status: string, error?: string) {
      if (status === 'running') {
        // A repeated `running` for the same step restarts its measurement.
        finish(step, 'unfinished');
        open.set(
          step,
          startSpan('worktree.setup.step', {
            traceId: root.traceId,
            parentSpanId: root.spanId,
            attributes: { 'thread.id': root.attributes['thread.id'], flow, step, label },
          }),
        );
        return;
      }
      if (status === 'completed' || status === 'failed') finish(step, status, error);
    },
    /** Steps still running when the preparation ends (a throw, or a step with no end event). */
    endUnfinished() {
      for (const step of [...open.keys()]) finish(step, 'unfinished');
    },
  };
}

/**
 * One command's wait for its queue place, as a histogram. The wait itself is
 * also a `worktree.setup.step` span: its `queue:<cmd>` step.
 */
function recordQueueWait(
  root: SpanHandle,
  wait: { queue: string; ms: number; position: number; limit: number },
): void {
  root.attributes['queue.wait.ms'] = Number(root.attributes['queue.wait.ms'] ?? 0) + wait.ms;
  recordHistogram('command.queue.wait.duration', wait.ms, {
    unit: 'ms',
    attributes: { queue: wait.queue, source: 'setup', position: wait.position, limit: wait.limit },
  });
}

function logSetupProblems(threadId: string, flow: WorktreeFlow, setup: SetupResult): void {
  if (setup.isErr()) {
    log.warn('Failed to setup worktree', {
      namespace: 'worktree',
      threadId,
      flow,
      error: setup.error.message,
    });
    return;
  }
  const { postCreateErrors } = setup.value;
  if (postCreateErrors.length) {
    log.warn('Worktree postCreate errors', {
      namespace: 'worktree',
      threadId,
      flow,
      errors: postCreateErrors,
    });
  }
}

function truncate(text: string): string {
  return text.length > MAX_ERROR_CHARS ? `${text.slice(0, MAX_ERROR_CHARS)}…` : text;
}
