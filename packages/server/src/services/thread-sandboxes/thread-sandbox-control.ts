/**
 * Stop, resume and destroy of a thread's sandbox (change thread-sandboxes).
 * Separate from provisioning so the idle stopper and wake-on-demand need only
 * a provider connection, the store and runner presence.
 *
 * Each operation is an Effect program: state moves are events of the shared
 * sandbox machine applied atomically by the store, and `onExit` handles typed
 * failures and interruptions alike (a wake cut by its timeout cannot leave the
 * row stuck in `connecting`). The public API stays `ResultAsync`.
 */

import {
  isRetryableSandboxError,
  type SandboxError,
  type SandboxHandle,
  type SandboxStatus,
  pollUntil,
  type SandboxProvider,
} from '@funny/sandbox';
import type { SandboxEventType } from '@funny/shared/sandbox-machine';
import { Cause, Effect, Exit, Option } from 'effect';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { fromResult, runToResult } from './effect-bridge.js';
import type { InfraConnectionService } from './infra-connections.js';
import { providerForConnection } from './sandbox-store-ops.js';
import type { ProvisionError } from './thread-sandbox-service.js';
import type {
  ThreadSandboxPatch,
  ThreadSandboxRow,
  ThreadSandboxState,
  ThreadSandboxStore,
  TransitionGuard,
} from './thread-sandbox-store.js';

export interface ThreadSandboxControlDeps {
  connections: Pick<InfraConnectionService, 'providerFor'>;
  sandboxRunnerIdForThread(threadId: string): Promise<string | null>;
  presence: { isAvailable(runnerId: string): Promise<boolean> } | undefined;
  store: ThreadSandboxStore;
  sleep?: (ms: number) => PromiseLike<void>;
  pollMs?: number;
  connectTimeoutMs?: number;
  /** Provider-side safety cap; the idle stopper normally stops the sandbox first. */
  lifetimeMs?: number;
  /**
   * Ends every way into funny the thread's sandboxes were given: the
   * registration of each runner bound to the thread (a sandbox enrolls its own)
   * and any provisioning token not used yet.
   */
  revokeRunners(threadId: string): Promise<void>;
  /**
   * Ends the thread's running jobs once its machine is gone. No other runner
   * may settle them (`data-scope.ts`), so they would show as running for ever.
   */
  endThreadJobs?: (threadId: string) => Promise<void>;
  /** Retry of transient provider errors (defaults: DEFAULT_TRANSIENT_RETRY, `sleep`). */
  retry?: Partial<TransientRetryPolicy>;
}

/** Between checks of a machine or a runner coming up: short, a start from a template takes seconds. */
export const DEFAULT_POLL_MS = 750;

/**
 * Provider-side lifetime of a sandbox per create/resume. Two hours fits the
 * strictest plan we know (Boat's trial refuses longer auto-stops); idle
 * sandboxes are stopped long before, and each resume grants a fresh window.
 */
export const DEFAULT_SANDBOX_LIFETIME_MS = 2 * 60 * 60_000;

/** Dead sandboxes: nothing will use their machine again. */
const RELEASABLE_STATES: ReadonlySet<ThreadSandboxState> = new Set(['failed', 'lost']);

export const sandboxError = (error: SandboxError): ProvisionError => ({
  kind: 'sandbox',
  message: error.message,
  cause: error.kind,
});

/**
 * A create or a wake the provider refused for lack of room or for too many
 * starts: nothing started, and the sandbox waits for a place again.
 */
const startError = (error: SandboxError): ProvisionError =>
  error.kind === 'full' || error.kind === 'rate-limited'
    ? {
        kind: 'refused',
        message: error.message,
        cause: error.kind,
        retryAfterMs: 'retryAfterMs' in error ? error.retryAfterMs : undefined,
      }
    : sandboxError(error);

const storageError = (message: string): ProvisionError => ({ kind: 'storage', message });

/** The typed failure of an exit, or a description of its interruption / defect. */
export function exitFailure(exit: Exit.Exit<unknown, ProvisionError>): ProvisionError {
  if (Exit.isSuccess(exit)) return { kind: 'storage', message: 'not a failure' };
  const failure = Cause.findErrorOption(exit.cause);
  if (Option.isSome(failure)) return failure.value;
  if (Cause.hasInterrupts(exit.cause)) {
    return { kind: 'cancelled', message: 'the operation was interrupted' };
  }
  return { kind: 'storage', message: String(Cause.squash(exit.cause)) };
}

/** The provider no longer has the machine, or its disk. */
const isGone = (error: ProvisionError): boolean =>
  error.kind === 'sandbox' && (error.cause === 'expired' || error.cause === 'not-found');

/** Sandbox store and provider access shared by every lifecycle program. */
export function sandboxOps(
  deps: Pick<ThreadSandboxControlDeps, 'store' | 'connections' | 'sleep' | 'retry'>,
) {
  const retryPolicy: TransientRetryPolicy = {
    ...DEFAULT_TRANSIENT_RETRY,
    sleep: deps.sleep,
    ...deps.retry,
  };
  /** A repeatable provider call, retried on transient errors (see `idempotentProviderCall`). */
  const call = <A>(c: () => ResultAsync<A, SandboxError>) => idempotentProviderCall(c, retryPolicy);
  /** A create or a wake: a start the provider has no room for is `refused`, never retried here. */
  const startCall = <A>(c: () => ResultAsync<A, SandboxError>) =>
    idempotentProviderCall(c, retryPolicy, {
      retries: (error) => error.kind === 'unavailable',
      failure: startError,
    });

  const get = (threadId: string) => fromResult(() => deps.store.get(threadId).mapErr(storageError));

  /** Yields whether a row matched (`ThreadSandboxStore.update`). */
  const update = (threadId: string, patch: ThreadSandboxPatch, generation?: number) =>
    fromResult(() => deps.store.update(threadId, patch, generation).mapErr(storageError));

  /** Apply a machine event; refuse (fail) when the row's state does not accept it. */
  const transition = (
    threadId: string,
    event: SandboxEventType,
    patch?: ThreadSandboxPatch,
    guard?: TransitionGuard,
  ) =>
    Effect.flatMap(
      fromResult(() => deps.store.transition(threadId, event, patch, guard).mapErr(storageError)),
      (outcome) =>
        outcome.applied
          ? Effect.succeed(outcome.state)
          : Effect.fail<ProvisionError>({
              kind: 'conflict',
              message: `sandbox is ${outcome.current ?? 'gone'}, cannot ${event}`,
            }),
    );

  /** Best-effort event on the way out of a failed operation: never fails. */
  const settle = (
    threadId: string,
    event: SandboxEventType,
    patch?: ThreadSandboxPatch,
    guard?: TransitionGuard,
  ) => Effect.ignore(transition(threadId, event, patch, guard));

  /**
   * The writes of one provisioning attempt: they touch the thread's row only
   * while it is of the attempt's generation, and `update` and `transition` fail
   * once a newer request replaced it.
   */
  const attempt = ({
    threadId,
    generation,
  }: Pick<ThreadSandboxRow, 'threadId' | 'generation'>) => ({
    update: (patch: ThreadSandboxPatch) =>
      Effect.flatMap(update(threadId, patch, generation), (applied) =>
        applied
          ? Effect.void
          : Effect.fail<ProvisionError>({
              kind: 'conflict',
              message: 'the sandbox was removed or replaced by a newer request',
            }),
      ),
    transition: (event: SandboxEventType, patch?: ThreadSandboxPatch) =>
      transition(threadId, event, patch, { generation }),
    settle: (event: SandboxEventType, patch?: ThreadSandboxPatch) =>
      settle(threadId, event, patch, { generation }),
  });

  const providerFor = (row: ThreadSandboxRow) =>
    Effect.map(
      fromResult(() => providerForConnection(deps.connections, row.userId, row.connectionId)),
      ({ provider }) => provider,
    );

  /** The thread's sandbox in one of `states`, with its provider and machine handle. */
  const loadMachine = (threadId: string, states: readonly ThreadSandboxState[]) =>
    Effect.gen(function* () {
      const row = yield* get(threadId);
      // SAFETY: thread_sandboxes.state is written only by the store's put ('queued') and transition (a machine rule's target).
      if (!row || !row.sandboxId || !states.includes(row.state as ThreadSandboxState)) {
        return yield* Effect.fail<ProvisionError>({
          kind: 'sandbox',
          message: `thread has no ${states.join('/')} sandbox`,
          cause: 'not-found',
        });
      }
      const provider = yield* providerFor(row);
      const handle: SandboxHandle = { providerId: provider.id, sandboxId: row.sandboxId };
      return { row, provider, handle };
    });

  /** Destroy a machine; one the provider no longer knows counts as destroyed. */
  const destroyMachine = (row: ThreadSandboxRow, sandboxId: string) =>
    Effect.gen(function* () {
      const provider = yield* providerFor(row);
      yield* call(() =>
        provider
          .destroy({ providerId: provider.id, sandboxId })
          .orElse((e) =>
            e.kind === 'not-found' || e.kind === 'expired'
              ? okAsync<void, SandboxError>(undefined)
              : errAsync<void, SandboxError>(e),
          ),
      );
    });

  return {
    get,
    update,
    transition,
    settle,
    attempt,
    providerFor,
    loadMachine,
    destroyMachine,
    call,
    startCall,
  };
}

/** A provider call as an Effect failing with a `ProvisionError`. */
export const providerCall = <A>(call: () => ResultAsync<A, SandboxError>) =>
  fromResult(() => call().mapErr(sandboxError));

export interface TransientRetryPolicy {
  /** Retries after the first attempt. */
  retries: number;
  /** First backoff when the provider gives no `retryAfterMs`; doubles per retry. */
  baseDelayMs: number;
  /** Cap on any single wait, including a provider's `retryAfterMs`. */
  maxDelayMs: number;
  /** Injected wait for deterministic tests; defaults to Effect's interruptible sleep. */
  sleep?: (ms: number) => PromiseLike<void>;
}

const DEFAULT_TRANSIENT_RETRY: TransientRetryPolicy = {
  retries: 3,
  baseDelayMs: 1_000,
  maxDelayMs: 30_000,
};

/** The wait before retry `retry` (1-based) of a transient error. */
function transientRetryDelayMs(
  error: SandboxError,
  retry: number,
  policy: Pick<TransientRetryPolicy, 'baseDelayMs' | 'maxDelayMs'>,
): number {
  const hinted = 'retryAfterMs' in error ? error.retryAfterMs : undefined;
  const ms = hinted ?? policy.baseDelayMs * 2 ** (retry - 1);
  return Math.min(Math.max(0, ms), policy.maxDelayMs);
}

/**
 * A provider call that is safe to repeat (status, stop, resume, destroy, and
 * create thanks to its idempotency key), retried on transient errors
 * (rate-limited / unavailable) honoring the provider's `retryAfterMs`. Never
 * use it for `exec`: a command may have run before the error surfaced.
 */
function idempotentProviderCall<A>(
  call: () => ResultAsync<A, SandboxError>,
  policy: TransientRetryPolicy = DEFAULT_TRANSIENT_RETRY,
  kind: {
    retries: (error: SandboxError) => boolean;
    failure: (error: SandboxError) => ProvisionError;
  } = { retries: isRetryableSandboxError, failure: sandboxError },
): Effect.Effect<A, ProvisionError> {
  const attempt = (retry: number): Effect.Effect<A, SandboxError> =>
    Effect.catch(
      fromResult(() => call()),
      (error) => {
        if (!kind.retries(error) || retry > policy.retries) return Effect.fail(error);
        const ms = transientRetryDelayMs(error, retry, policy);
        const wait = policy.sleep;
        return Effect.flatMap(wait ? Effect.promise(() => wait(ms)) : Effect.sleep(ms), () =>
          attempt(retry + 1),
        );
      },
    );
  return Effect.mapError(attempt(1), kind.failure);
}

/** Wait until the thread's sandbox runner has enrolled and is connected; yields its id. */
export const waitForSandboxRunner = (
  deps: Pick<
    ThreadSandboxControlDeps,
    'sandboxRunnerIdForThread' | 'presence' | 'connectTimeoutMs' | 'pollMs' | 'sleep'
  >,
  threadId: string,
  what: string,
) =>
  fromResult((signal) =>
    pollUntil(
      () =>
        ResultAsync.fromSafePromise(deps.sandboxRunnerIdForThread(threadId)).map(
          async (runnerId) =>
            runnerId && deps.presence && (await deps.presence.isAvailable(runnerId))
              ? runnerId
              : null,
        ),
      {
        what,
        timeoutMs: deps.connectTimeoutMs ?? 3 * 60_000,
        intervalMs: deps.pollMs ?? DEFAULT_POLL_MS,
        signal,
        sleep: deps.sleep,
      },
    ).mapErr(sandboxError),
  );

/** Revoke the thread's sandbox runners (`ThreadSandboxControlDeps.revokeRunners`). */
export const revokeRunners = (
  deps: Pick<ThreadSandboxControlDeps, 'revokeRunners'>,
  threadId: string,
) =>
  Effect.tryPromise({
    try: () => deps.revokeRunners(threadId),
    catch: (e): ProvisionError => ({ kind: 'storage', message: String(e) }),
  });

/** `value` instead of a failure that says the machine is gone. */
const unlessGone = <A, B>(effect: Effect.Effect<A, ProvisionError>, value: B) =>
  Effect.catch(effect, (error) =>
    isGone(error) ? Effect.succeed<A | B>(value) : Effect.fail(error),
  );

const LOST_STATUS = { state: 'lost', providerState: 'not found' } satisfies SandboxStatus;

const failedStatusMessage = (status: SandboxStatus) =>
  `sandbox ${status.detail ?? status.providerState}`;

/**
 * Destroy the machine of a dead row, end the jobs that ran on it, and forget it
 * — unless a newer request replaced the row meanwhile: its machine is another.
 */
export const freeDeadMachine = (
  deps: Pick<ThreadSandboxControlDeps, 'endThreadJobs'>,
  ops: ReturnType<typeof sandboxOps>,
  row: ThreadSandboxRow,
  sandboxId: string,
) =>
  Effect.gen(function* () {
    yield* ops.destroyMachine(row, sandboxId);
    const endJobs = deps.endThreadJobs;
    if (endJobs) {
      yield* Effect.tryPromise({
        try: () => endJobs(row.threadId),
        catch: (e): ProvisionError => ({ kind: 'storage', message: String(e) }),
      });
    }
    yield* ops.update(row.threadId, { sandboxId: null, runnerId: null }, row.generation);
  });

export function createThreadSandboxControl(deps: ThreadSandboxControlDeps) {
  const ops = sandboxOps(deps);

  /**
   * Stop an idle sandbox. Disk-preserving providers stop it (resume brings it
   * back); ephemeral ones destroy it and the next wake re-provisions. A stop the
   * provider refuses leaves the machine — and the row — running; a machine it
   * no longer has is `lost`, which ends its LLM grant. With
   * `idleSince` the stop happens only if the sandbox is still idle when it is
   * claimed (`TransitionGuard`).
   */
  const stop = (threadId: string, guard?: TransitionGuard) =>
    Effect.gen(function* () {
      const { provider, handle } = yield* ops.loadMachine(threadId, ['running']);
      const preserves = provider.capabilities().stopPreservesDisk;
      yield* ops.transition(threadId, 'STOP', undefined, guard);
      const kept = yield* Effect.onExit(
        unlessGone(
          Effect.as(
            ops.call(() => (preserves ? provider.stop(handle) : provider.destroy(handle))),
            preserves,
          ),
          false,
        ),
        (exit) =>
          Exit.isSuccess(exit)
            ? Effect.void
            : ops.settle(threadId, 'STOP_FAILED', { error: exitFailure(exit).message }),
      );
      return yield* ops.transition(threadId, kept ? 'STOPPED' : 'LOST');
    });

  /**
   * After a failed wake: back to sleep, disk kept, so the next use tries again.
   * Never `failed`: a failed sandbox is released, and its disk may hold work
   * that exists nowhere else. A machine that cannot be stopped is `running`
   * again, for the idle sweeper to stop.
   */
  const backToSleep = (
    threadId: string,
    provider: SandboxProvider,
    handle: SandboxHandle,
    error: string,
  ) =>
    Effect.gen(function* () {
      yield* ops.transition(threadId, 'STOP', { error });
      const stopped = yield* Effect.exit(ops.call(() => provider.stop(handle)));
      yield* ops.transition(threadId, Exit.isSuccess(stopped) ? 'STOPPED' : 'STOP_FAILED');
    }).pipe(Effect.ignore);

  /**
   * Compare a `running` row with its provider: a machine that vanished, failed
   * or slept on its own (its lifetime cap) while no operation was looking.
   * Yields the state it ends in.
   */
  const verify = (threadId: string) =>
    Effect.gen(function* () {
      const { provider, handle } = yield* ops.loadMachine(threadId, ['running']);
      const status = yield* unlessGone(
        ops.call(() => provider.status(handle)),
        LOST_STATUS,
      );
      switch (status.state) {
        case 'lost':
          return yield* ops.transition(threadId, 'LOST');
        case 'failed':
          return yield* ops.transition(threadId, 'FAIL', { error: failedStatusMessage(status) });
        case 'stopped':
          yield* ops.transition(threadId, 'STOP');
          return yield* ops.transition(threadId, 'STOPPED');
        default:
          return 'running' as const;
      }
    });

  /**
   * Wake a stopped sandbox and wait until its runner reconnects (the runner
   * service restarts on boot with the credentials kept on disk). An expired or
   * vanished machine is `lost` (the thread must be re-provisioned); one the
   * provider has no room for still sleeps; any other failure — including the
   * wake being cut short — puts it back to sleep. With `placed`, the queue
   * already gave it a place (it is `connecting`).
   */
  const resume = (threadId: string, placed: boolean) =>
    Effect.gen(function* () {
      const { provider, handle } = yield* ops
        .loadMachine(threadId, [placed ? 'connecting' : 'stopped'])
        .pipe(
          Effect.tapError(() =>
            // No provider to wake it with (its connection is gone): it did not start.
            placed ? ops.settle(threadId, 'REFUSED') : Effect.void,
          ),
        );
      if (!placed) yield* ops.transition(threadId, 'RESUME');
      return yield* Effect.onExit(
        Effect.gen(function* () {
          yield* ops.startCall(() =>
            provider.resume(handle, { lifetimeMs: deps.lifetimeMs ?? DEFAULT_SANDBOX_LIFETIME_MS }),
          );
          const runnerId = yield* waitForSandboxRunner(
            deps,
            threadId,
            'sandbox runner reconnection',
          );
          yield* ops.transition(threadId, 'READY', { runnerId, error: null });
          return runnerId;
        }),
        (exit) => {
          if (Exit.isSuccess(exit)) return Effect.void;
          const error = exitFailure(exit);
          if (error.kind === 'refused') return ops.settle(threadId, 'REFUSED');
          return isGone(error)
            ? ops.settle(threadId, 'LOST', { error: error.message })
            : backToSleep(threadId, provider, handle, error.message);
        },
      );
    });

  /**
   * Whether a sandbox that should be running is gone, asked when its runner
   * does not answer. A machine that vanished while in use is noticed nowhere
   * else, and its thread could not go on. Any other answer changes nothing.
   */
  const noticeLoss = (threadId: string) =>
    Effect.gen(function* () {
      const { provider, handle } = yield* ops.loadMachine(threadId, ['running']);
      const status = yield* Effect.exit(ops.call(() => provider.status(handle)));
      const gone = Exit.isSuccess(status)
        ? status.value.state === 'lost'
        : isGone(exitFailure(status));
      if (!gone) return false;
      yield* ops.transition(threadId, 'LOST', { error: 'The sandbox no longer exists' });
      return true;
    });

  /**
   * Tear down the thread's sandbox for good (thread deleted): revoke its
   * runners, destroy the machine and drop the row. The runners go first: the
   * machine may be out of reach (its connection was removed, the provider is
   * down), and a copy of its credentials works without it. Any failure keeps the row
   * (state `failed`) so the reconciler retries it; the provider lifetime cap
   * bounds the leak meanwhile.
   */
  const destroy = (threadId: string) =>
    Effect.gen(function* () {
      const row = yield* ops.get(threadId);
      if (!row) return;
      yield* Effect.onExit(
        Effect.gen(function* () {
          yield* revokeRunners(deps, threadId);
          if (row.sandboxId) yield* ops.destroyMachine(row, row.sandboxId);
          yield* fromResult(() => deps.store.remove(threadId).mapErr(storageError));
        }),
        (exit) =>
          Exit.isSuccess(exit)
            ? Effect.void
            : Effect.flatMap(
                ops.update(threadId, { error: `destroy failed: ${exitFailure(exit).message}` }),
                () => ops.settle(threadId, 'FAIL'),
              ).pipe(Effect.ignore),
      );
    });

  /**
   * Free the machine a dead sandbox (`failed` / `lost`) still holds, once its
   * runners are revoked: nothing
   * can use it again (a new sandbox is a new generation) but it keeps costing
   * until its lifetime cap. The row stays, so the thread still shows the
   * failure. A failure leaves `sandboxId` set for the next attempt.
   */
  const release = (threadId: string) =>
    Effect.gen(function* () {
      const row = yield* ops.get(threadId);
      // SAFETY: thread_sandboxes.state is written only by the store's put ('queued') and transition (a machine rule's target).
      if (!row || !RELEASABLE_STATES.has(row.state as ThreadSandboxState)) return false;
      yield* revokeRunners(deps, threadId);
      if (!row.sandboxId) {
        if (row.runnerId) yield* ops.update(threadId, { runnerId: null }, row.generation);
        return false;
      }
      yield* freeDeadMachine(deps, ops, row, row.sandboxId);
      return true;
    });

  /**
   * Destroy the machine of a thread that keeps its conversation and is done
   * with it (an automation's ended run). The sandbox is `lost`, so the owner's
   * next message opens a new one. A machine that could not be destroyed keeps
   * its id: the next call, or the reconciler, releases it.
   */
  const retire = (threadId: string) =>
    Effect.gen(function* () {
      yield* ops.settle(threadId, 'LOST');
      return yield* release(threadId);
    });

  /**
   * Fail a sandbox whose operation is gone (the server restarted mid-setup,
   * mid-stop or mid-wake) and free its machine. The FAIL event is atomic: a
   * sandbox that has meanwhile reached a final state is left as it is.
   */
  const abandon = (threadId: string, reason: string) =>
    Effect.gen(function* () {
      yield* ops.settle(threadId, 'FAIL', { error: reason });
      return yield* release(threadId);
    });

  /**
   * Finish a stop or a wake whose operation died with the server, keeping the
   * disk: a wake whose runner is back is `running`; otherwise the machine is
   * put (back) to sleep, as the provider reports it. A provider failure leaves
   * the row for the next pass.
   */
  const recover = (threadId: string) =>
    Effect.gen(function* () {
      const { row, provider, handle } = yield* ops.loadMachine(threadId, [
        'connecting',
        'stopping',
      ]);
      if (row.state === 'connecting') {
        const runnerId = yield* Effect.promise(() => deps.sandboxRunnerIdForThread(threadId));
        const reachable =
          runnerId && deps.presence
            ? yield* Effect.promise(() => deps.presence!.isAvailable(runnerId))
            : false;
        if (runnerId && reachable) {
          return yield* ops.transition(threadId, 'READY', { runnerId, error: null });
        }
        yield* ops.transition(threadId, 'STOP');
      }
      const status = yield* unlessGone(
        ops.call(() => provider.status(handle)),
        LOST_STATUS,
      );
      if (status.state === 'lost') return yield* ops.transition(threadId, 'LOST');
      if (status.state === 'failed') {
        return yield* ops.transition(threadId, 'FAIL', { error: failedStatusMessage(status) });
      }
      if (status.state === 'stopped') return yield* ops.transition(threadId, 'STOPPED');
      const preserves = provider.capabilities().stopPreservesDisk;
      yield* ops.call(() => (preserves ? provider.stop(handle) : provider.destroy(handle)));
      return yield* ops.transition(threadId, preserves ? 'STOPPED' : 'LOST');
    });

  const interrupted = (what: string) => (): ProvisionError => ({
    kind: 'sandbox',
    message: `sandbox ${what} was interrupted`,
    cause: 'unavailable',
  });

  return {
    stop(
      threadId: string,
      guard?: TransitionGuard,
    ): ResultAsync<ThreadSandboxState, ProvisionError> {
      return runToResult(stop(threadId, guard), { onInterrupt: interrupted('stop') });
    },

    resume(
      threadId: string,
      signal?: AbortSignal,
      options: { placed?: boolean } = {},
    ): ResultAsync<string, ProvisionError> {
      return runToResult(resume(threadId, options.placed ?? false), {
        signal,
        onInterrupt: interrupted('resume'),
      });
    },

    /** Mark a `running` sandbox the provider no longer has as lost. Yields whether it was. */
    noticeLoss(threadId: string): ResultAsync<boolean, ProvisionError> {
      return runToResult(noticeLoss(threadId), { onInterrupt: interrupted('check') });
    },

    destroy(threadId: string): ResultAsync<void, ProvisionError> {
      return runToResult(destroy(threadId), { onInterrupt: interrupted('destroy') });
    },

    /** Free the machine of a failed / lost sandbox. Yields whether there was one. */
    release(threadId: string): ResultAsync<boolean, ProvisionError> {
      return runToResult(release(threadId), { onInterrupt: interrupted('release') });
    },

    /** Destroy the machine and keep the thread's sandbox replaceable. Yields whether there was one. */
    retire(threadId: string): ResultAsync<boolean, ProvisionError> {
      return runToResult(retire(threadId), { onInterrupt: interrupted('removal') });
    },

    /** Settle an orphaned stop or wake, keeping the disk. Yields the state it ends in. */
    recover(threadId: string): ResultAsync<ThreadSandboxState, ProvisionError> {
      return runToResult(recover(threadId), { onInterrupt: interrupted('recovery') });
    },

    /** Compare a running sandbox with its provider. Yields the state it ends in. */
    verify(threadId: string): ResultAsync<ThreadSandboxState, ProvisionError> {
      return runToResult(verify(threadId), { onInterrupt: interrupted('check') });
    },

    /** Fail an orphaned in-flight sandbox and free its machine. */
    abandon(threadId: string, reason: string): ResultAsync<boolean, ProvisionError> {
      return runToResult(abandon(threadId, reason), { onInterrupt: interrupted('cleanup') });
    },
  };
}

export type ThreadSandboxControl = ReturnType<typeof createThreadSandboxControl>;
