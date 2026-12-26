/**
 * Process-wide sandbox lifecycle (change thread-sandboxes): the idle sweeper
 * that stops unused sandboxes, the reconciler that cleans up after crashed or
 * failed operations, and wake-on-demand that resumes a stopped one when its
 * thread is used again. Started once by the server entry point; the periodic
 * pass is an Effect fiber that shutdown interrupts.
 */

import { productionSandboxProviders } from '@funny/sandbox';
import { Effect, Fiber, Schedule } from 'effect';
import { errAsync, ResultAsync, type Result } from 'neverthrow';

import { repos } from '../../db/repos.js';
import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import { revokeThreadSandboxRunners } from '../runner-manager.js';
import type { BrowserEvent, RunnerPresencePort, RunnerRequestPort } from '../runner-ports.js';
import { sandboxRunnerIdForThread } from '../runner-scope.js';
import { createSandboxIdleSweeper, DEFAULT_SANDBOX_IDLE_MS } from './idle-sweeper.js';
import { createInfraConnectionService } from './infra-connections.js';
import { cancelAllProvisions, cancelProvision } from './provision-registry.js';
import { startReverseLinks, type ReverseLinks } from './reverse-link/wiring.js';
import { recordingSandboxControl, type SandboxDestroyReason } from './sandbox-activities.js';
import {
  createGithubCopyDeleter,
  createSandboxBackupCleanup,
  deletedSandboxThreads,
} from './sandbox-backup-cleanup.js';
import { postSandboxError, sandboxErrorEventData } from './sandbox-events.js';
import { sandboxGate, setSandboxGate } from './sandbox-gate-instance.js';
import { createSandboxGate, WAKE_TIMEOUT_MS, type SandboxGate } from './sandbox-gate.js';
import { serverRunnerTemplates, startQueuedSandbox } from './sandbox-launch.js';
import { sandboxQueueStore } from './sandbox-queue.js';
import { createSandboxReclaimer } from './sandbox-reclaimer.js';
import { createSandboxReconciler } from './sandbox-reconciler.js';
import { createSandboxRunnerCalls } from './sandbox-runner-calls.js';
import { sandboxThreadLauncherFor } from './sandbox-thread-wiring.js';
import type { SandboxMessageBody } from './sandbox-thread.js';
import { createTemplatePrewarmer } from './template-prewarm.js';
import { createThreadSandboxControl, type ThreadSandboxControl } from './thread-sandbox-control.js';
import type { ProvisionError } from './thread-sandbox-service.js';
import { sqlThreadSandboxStore, type ThreadSandboxStore } from './thread-sandbox-store.js';

const SWEEP_INTERVAL_MS = 60_000;

export interface WakeOptions {
  /** A person uses the thread now, so it goes before other work (default). */
  fromPerson: boolean;
}

export interface SandboxWaker {
  /**
   * Resume the thread's stopped sandbox on behalf of its owner. Concurrent
   * calls for one thread share the same resume. Fails with `waiting` when the
   * sandbox has to wait for a machine: leave the message with it then.
   */
  wake(
    threadId: string,
    ownerId: string,
    options?: WakeOptions,
  ): ResultAsync<string, ProvisionError>;
  /** Leave a server's message with a sandbox that waits; it is sent when it wakes. */
  leaveMessage(
    threadId: string,
    ownerId: string,
    body: SandboxMessageBody,
  ): Promise<Result<void, ProvisionError>>;
}

/** On its way up or down: a message waits for where it ends. */
const MOVING_STATES = new Set([
  'queued',
  'provisioning',
  'installing',
  'connecting',
  'bootstrapping',
  'stopping',
]);

export function createSandboxWaker(deps: {
  control: {
    resume(
      threadId: string,
      signal: AbortSignal,
      options: WakeOptions,
    ): ResultAsync<string, ProvisionError>;
  };
  leaveMessage: SandboxWaker['leaveMessage'];
  store: Pick<ThreadSandboxStore, 'get'>;
  timeoutMs?: number;
  /** Called once per failed resume (not per waiting request) to tell the user. */
  onWakeFailed?: (threadId: string, ownerId: string, error: ProvisionError) => void;
}): SandboxWaker {
  const inFlight = new Map<string, ResultAsync<string, ProvisionError>>();

  const resume = (threadId: string, ownerId: string, options: WakeOptions) =>
    deps.store
      .get(threadId)
      .mapErr((message): ProvisionError => ({ kind: 'storage', message }))
      .andThen((row) => {
        if (row && row.userId === ownerId && MOVING_STATES.has(row.state)) {
          return errAsync<string, ProvisionError>({
            kind: 'waiting',
            message: `The sandbox is ${row.state}.`,
          });
        }
        // Only the owner's own sandbox, and only a stopped one (never lost/failed).
        if (!row || row.userId !== ownerId || row.state !== 'stopped') {
          return errAsync<string, ProvisionError>({
            kind: 'sandbox',
            message: 'no stopped sandbox to wake',
            cause: 'not-found',
          });
        }
        return deps.control
          .resume(threadId, AbortSignal.timeout(deps.timeoutMs ?? WAKE_TIMEOUT_MS), options)
          .mapErr((error) => {
            if (error.kind !== 'waiting') deps.onWakeFailed?.(threadId, ownerId, error);
            return error;
          });
      })
      .map((runnerId) => {
        metric('thread_sandboxes.woken', 1, { unit: '1' });
        return runnerId;
      });

  return {
    leaveMessage: deps.leaveMessage,
    wake(threadId, ownerId, options = { fromPerson: true }) {
      const pending = inFlight.get(threadId);
      if (pending) return pending;
      const shared = new ResultAsync(
        (async () => {
          try {
            return await resume(threadId, ownerId, options);
          } finally {
            inFlight.delete(threadId);
          }
        })(),
      );
      inFlight.set(threadId, shared);
      return shared;
    },
  };
}

/** The connection whose line may move because of what happens to the thread's sandbox. */
async function connectionOf(threadId: string): Promise<string | null> {
  const row = await sqlThreadSandboxStore.get(threadId);
  return row.isOk() ? (row.value?.connectionId ?? null) : null;
}

/** `control`, telling the gate each time a machine may have been freed. */
function freeingControl(inner: ThreadSandboxControl, gate: () => SandboxGate | null) {
  const freeing =
    <A extends [string, ...unknown[]], T>(op: (...args: A) => ResultAsync<T, ProvisionError>) =>
    (...args: A): ResultAsync<T, ProvisionError> =>
      new ResultAsync(
        (async () => {
          const connectionId = await connectionOf(args[0]);
          const result = await op(...args);
          if (result.isOk() && connectionId) await gate()?.machineFreed(connectionId);
          return result;
        })(),
      );
  return {
    ...inner,
    stop: freeing(inner.stop),
    destroy: freeing(inner.destroy),
    release: freeing(inner.release),
    retire: freeing(inner.retire),
    recover: freeing(inner.recover),
    abandon: freeing(inner.abandon),
  } satisfies ThreadSandboxControl;
}

let waker: SandboxWaker | null = null;
let control: ThreadSandboxControl | null = null;
let lifecycleFiber: Fiber.Fiber<unknown, unknown> | null = null;
let reverseLinks: ReverseLinks | null = null;

/**
 * Destroy a deleted thread's sandbox, if it has one. Never throws; failures
 * are logged and leave the sandbox row in state `failed`.
 */
export async function destroyThreadSandbox(threadId: string): Promise<void> {
  // A preparation still running stops at its next step and destroys the machine
  // it created; the destroy below covers a machine that already exists.
  await sandboxQueueStore.take(threadId);
  cancelProvision(threadId);
  if (!control) return;
  const result = await recordingSandboxControl(control, {
    destroyReason: 'thread-deleted',
    origin: 'implicit',
    store: sqlThreadSandboxStore,
  }).destroy(threadId);
  if (result.isErr()) {
    log.error('Failed to destroy the sandbox of a deleted thread', {
      namespace: 'thread-sandboxes',
      threadId,
      kind: result.error.kind,
      error: result.error.message,
    });
  }
}

/**
 * Destroy the machine of an automation's ended run and keep its thread: a later
 * message of its owner opens a new one. Whether nothing is left to destroy.
 */
export async function retireThreadSandbox(threadId: string): Promise<boolean> {
  if (!control) return false;
  const result = await recordingSandboxControl(control, {
    destroyReason: 'automation-ended',
    origin: 'implicit',
    store: sqlThreadSandboxStore,
  }).retire(threadId);
  if (result.isErr()) {
    log.warn("The sandbox of an automation's run could not be destroyed", {
      namespace: 'thread-sandboxes',
      threadId,
      kind: result.error.kind,
      error: result.error.message,
    });
  }
  return result.isOk();
}

/**
 * Whether the thread's sandbox is gone for good, so its next message needs a
 * new one. A row that says `running` is checked with the provider: ask only
 * after its runner did not answer.
 */
export async function sandboxIsLost(threadId: string): Promise<boolean> {
  const row = await sqlThreadSandboxStore.get(threadId);
  if (row.isErr() || !row.value) return false;
  if (row.value.state === 'lost' || row.value.state === 'failed') return true;
  if (row.value.state !== 'running' || !control) return false;
  const lost = await control.noticeLoss(threadId);
  return lost.isOk() && lost.value;
}

/** The running waker, or null when the lifecycle was not started. */
export function sandboxWaker(): SandboxWaker | null {
  return waker;
}

function idleWindowMs(): number {
  const raw = Number(process.env.FUNNY_SANDBOX_IDLE_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_SANDBOX_IDLE_MS;
}

export function startSandboxLifecycle(deps: {
  presence: RunnerPresencePort | undefined;
  /** Reaches a sandbox's runner to copy its work before it stops. */
  requests?: RunnerRequestPort;
  browserEvents?: { toUser(userId: string, event: BrowserEvent): void };
  /** The server's reverse-link listener; absent: no reverse links are dialed. */
  reverseLinkTarget?: { hostname: string; port: number };
}): void {
  if (lifecycleFiber) return;
  const registry = productionSandboxProviders();
  if (registry.isErr()) {
    log.error('Sandbox lifecycle disabled: provider registry invalid', {
      namespace: 'thread-sandboxes',
      error: registry.error.kind,
    });
    return;
  }
  const connections = createInfraConnectionService(registry.value);
  if (deps.reverseLinkTarget) {
    reverseLinks = startReverseLinks({ connections, target: deps.reverseLinkTarget });
  }
  const machines = createThreadSandboxControl({
    connections,
    sandboxRunnerIdForThread,
    presence: deps.presence,
    store: sqlThreadSandboxStore,
    revokeRunners: revokeThreadSandboxRunners,
    endThreadJobs: (threadId) => repos.jobs().killRunningByThread(threadId),
  });
  control = freeingControl(machines, sandboxGate);
  // Each caller records what it does to a sandbox, with its own reason.
  const recordFor = (destroyReason: SandboxDestroyReason, origin: 'implicit' | 'system') =>
    recordingSandboxControl(control!, { destroyReason, origin, store: sqlThreadSandboxStore });
  const ports = { requests: deps.requests, presence: deps.presence };
  const backup = createSandboxRunnerCalls(ports).backup;
  const gate = createSandboxGate({
    queue: sandboxQueueStore,
    store: sqlThreadSandboxStore,
    control: recordFor('reconciled', 'implicit'),
    startCreate: (entry) => startQueuedSandbox(entry, { connections, ...ports }),
    starter: sandboxThreadLauncherFor({
      runnerRequests: deps.requests,
      runnerPresence: deps.presence,
      browserEvents: deps.browserEvents,
    }).starter,
    reclaim: createSandboxReclaimer({ control: recordFor('idle', 'system'), backup }).reclaim,
  });
  setSandboxGate(gate);
  waker = createSandboxWaker({
    control: {
      resume: (threadId, signal, { fromPerson }) =>
        new ResultAsync(gate.wake(threadId, { fromPerson, signal })),
    },
    leaveMessage: (threadId, ownerId, body) =>
      gate.leaveMessage(threadId, ownerId, { others: [body] }, { fromPerson: false }),
    store: sqlThreadSandboxStore,
    onWakeFailed: (threadId, ownerId, error) =>
      void postSandboxError(
        { threadId, userId: ownerId, data: sandboxErrorEventData('wake', error) },
        deps.browserEvents,
      ),
  });
  const sweeper = createSandboxIdleSweeper({
    control: recordFor('idle', 'system'),
    idleMs: idleWindowMs(),
    backup,
  });
  const reconciler = createSandboxReconciler({
    control: recordFor('reconciled', 'system'),
    bootedAtMs: Date.now(),
  });
  const prewarmer = createTemplatePrewarmer({ connections, templates: serverRunnerTemplates });
  const backupCleanup = createSandboxBackupCleanup({
    deletedBetween: deletedSandboxThreads,
    deleteCopy: createGithubCopyDeleter(),
  });
  // Not on the first pass: a server that restarts again at once (a dev watcher)
  // would leave a template machine behind each time.
  let firstPass = true;

  // Reconcile first (sandboxes a previous process left mid-operation), then
  // every interval; passes never overlap. A failing pass is logged and the
  // loop goes on.
  const pass = Effect.promise(async () => {
    const report = await reconciler.reconcile();
    const acted = Object.values(report.done).some((n) => n > 0) || report.failed > 0;
    if (acted) log.info('Sandbox reconcile pass', { namespace: 'thread-sandboxes', ...report });
    await sweeper.sweep();
    await gate.pass();
    if (!firstPass) await prewarmer.pass();
    await backupCleanup.pass();
    firstPass = false;
  });
  lifecycleFiber = Effect.runFork(
    Effect.repeat(
      Effect.catchCause(pass, (cause) =>
        Effect.sync(() =>
          log.error('Sandbox lifecycle pass failed', {
            namespace: 'thread-sandboxes',
            error: String(cause),
          }),
        ),
      ),
      Schedule.spaced(SWEEP_INTERVAL_MS),
    ),
  );
}

/** Bound on how long shutdown waits for cancelled setups to destroy their machines. */
const SHUTDOWN_GRACE_MS = 3_000;

/**
 * Stop the periodic pass and cancel every sandbox setup in flight, so each
 * destroys the machine it created before the process exits. What does not
 * finish within the grace period is cleaned up by the next start's reconcile.
 */
export async function stopSandboxLifecycle(): Promise<void> {
  const fiber = lifecycleFiber;
  lifecycleFiber = null;
  await reverseLinks?.stop();
  reverseLinks = null;
  waker = null;
  control = null;
  // Before the setups are cancelled, so the places they leave start nothing.
  sandboxGate()?.stop();
  setSandboxGate(null);
  const cancelled = await cancelAllProvisions(SHUTDOWN_GRACE_MS);
  if (cancelled > 0) {
    log.info('Cancelled sandbox setups on shutdown', {
      namespace: 'thread-sandboxes',
      cancelled,
    });
  }
  if (fiber) await Effect.runPromise(Fiber.interrupt(fiber));
}
