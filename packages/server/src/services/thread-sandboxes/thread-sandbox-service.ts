/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: application-service
 * @domain layer: application
 *
 * Provisions the sandbox a thread runs in (change thread-sandboxes). Provider
 * neutral: it only uses the contract, a provider connection and the template
 * manager.
 *
 *   queued → provisioning → (installing) → connecting → (bootstrapping) → running
 *
 * `enqueue` checks the request and leaves the sandbox `queued`; `start` prepares
 * the machine once the queue gave it a place (`sandbox-queue.ts`). A provider
 * that has no room after all puts it back in line.
 *
 * States move only through events of the shared sandbox machine
 * (`@funny/shared/sandbox-machine`), applied atomically by the store.
 *
 * A request can be replaced while its attempt runs (a retry on another server,
 * #681). Every write of an attempt names the generation it was given at its
 * start, so a replaced one fails at its next write, destroys the machine it
 * made and leaves the newer request's row and runners alone.
 *
 * The preparation is an Effect program. Steps are lazy and run strictly in
 * order; the machine is a scoped resource destroyed on any failure *or*
 * interruption (the thread deleted mid-setup aborts `input.signal`). A ready
 * runner template is used when there is one; otherwise the runner is installed
 * on the fly while the template is built in the background for the next
 * thread. The runner enrolls itself with a single-use provisioning token and
 * becomes the `sandbox` runner of the thread.
 */

import {
  resolveSandboxSize,
  type SandboxError,
  type SandboxHandle,
  type SandboxProvider,
  type SandboxSize,
  type TemplateRef,
  pollUntil,
  type RunnerBuild,
  type RunnerCommands,
  runnerCommandsFor,
  runnerInstallCommand,
  scriptCommand,
  runnerEnvFile,
  variantSupport,
  type RunnerTemplateManager,
} from '@funny/sandbox';
import { ACTIVE_SANDBOX_STATES } from '@funny/shared/sandbox-machine';
import {
  SANDBOX_PUBLIC_BACKUP_ENV,
  SANDBOX_VARIANT_ENV,
  sandboxVariantOf,
  type SandboxVariant,
} from '@funny/shared/sandbox-variant';
import { Effect, Exit } from 'effect';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import { serverActivities, type ServerActivities } from '../activities/server-activities.js';
import { mintLlmProxyToken } from '../llm-proxy/llm-proxy-tokens.js';
import type { ProvisionTokenError } from '../runner-provision-tokens.js';
import { fromResult, runToResult } from './effect-bridge.js';
import { runnerLinkEnv, type RunnerLink } from './runner-link.js';
import { providerForConnection } from './sandbox-store-ops.js';
import {
  createThreadSandboxControl,
  DEFAULT_POLL_MS,
  DEFAULT_SANDBOX_LIFETIME_MS,
  exitFailure,
  freeDeadMachine,
  providerCall,
  revokeRunners,
  sandboxError,
  sandboxOps,
  type ThreadSandboxControlDeps,
  waitForSandboxRunner,
} from './thread-sandbox-control.js';
import type { ThreadSandboxRow, ThreadSandboxState } from './thread-sandbox-store.js';

export type ProvisionError =
  /** The thread was deleted while its sandbox was being prepared. */
  | { kind: 'cancelled'; message: string }
  /** The sandbox's state changed underneath the operation (e.g. it was deleted). */
  | { kind: 'conflict'; message: string }
  | { kind: 'already-provisioned'; message: string }
  | { kind: 'connection'; message: string }
  | { kind: 'invalid-size'; message: string }
  | { kind: 'invalid-variant'; message: string }
  | { kind: 'token'; message: string }
  | { kind: 'checkout'; message: string }
  | { kind: 'sandbox'; message: string; cause: SandboxError['kind'] }
  /** The provider would not start a machine now: it is full, or asked to slow down. */
  | {
      kind: 'refused';
      message: string;
      cause: 'full' | 'rate-limited';
      retryAfterMs?: number;
    }
  /** The sandbox has to wait for a place in its connection. */
  | { kind: 'waiting'; message: string }
  | { kind: 'storage'; message: string };

export interface ThreadSandboxDeps extends ThreadSandboxControlDeps {
  templates: RunnerTemplateManager;
  build: RunnerBuild;
  /** How the sandbox runner reaches this server (`runner-link.ts`). */
  runnerLink: RunnerLink;
  issueToken(input: {
    userId: string;
    threadId: string;
  }): ResultAsync<{ token: string }, ProvisionTokenError>;
  /** Clone the project on the thread's sandbox runner (via runner-access). */
  requestCheckout?(input: {
    userId: string;
    threadId: string;
    path: string;
    repoUrl: string;
    branch?: string;
    restoreBackup?: boolean;
  }): ResultAsync<void, string>;
  /** Whether the thread's work may be copied to a public repository (default: no). */
  allowsPublicBackup?(threadId: string): Promise<boolean>;
  readyTimeoutMs?: number;
  /** Records the provisioning as a `sandbox.provision` activity (default: the server's). */
  activities?: Pick<ServerActivities, 'trackServerActivity'>;
}

export interface ProvisionInput {
  userId: string;
  threadId: string;
  connectionId: string;
  sizeId?: string;
  /** The kind of machine (openspec sandbox-variants); absent: `base`. */
  variant?: SandboxVariant;
  /** The project to materialize at its canonical path once the runner is up. */
  checkout?: { path: string; repoUrl: string; branch?: string; restoreBackup?: boolean };
  /** Aborting it (the thread was deleted) interrupts the preparation. */
  signal?: AbortSignal;
}

/** Absolute path made only of characters that need no shell quoting beyond '…'. */
const SAFE_PATH = /^\/[A-Za-z0-9._/@+-]+$/;

/** Run a setup command on the machine; a non-zero exit fails provisioning. */
const exec = (provider: SandboxProvider, handle: SandboxHandle, command: string, what: string) =>
  Effect.flatMap(
    providerCall(() => provider.exec(handle, command, { timeoutMs: 600_000 })),
    (result) =>
      result.exitCode === 0
        ? Effect.void
        : Effect.fail<ProvisionError>({
            kind: 'sandbox',
            message: `${what} failed (exit ${result.exitCode}): ${result.stderr.slice(-500)}`,
            cause: 'provider',
          }),
  );

/** Poll the provider until the machine is running. */
const waitSandboxRunning = (
  deps: Pick<ThreadSandboxDeps, 'readyTimeoutMs' | 'sleep'>,
  pollMs: number,
  provider: SandboxProvider,
  handle: SandboxHandle,
) =>
  fromResult((signal) =>
    pollUntil(
      () =>
        provider.status(handle).andThen((s) => {
          if (s.state === 'running') return okAsync<true | null, SandboxError>(true);
          if (s.state === 'failed' || s.state === 'lost') {
            return errAsync<true | null, SandboxError>({
              kind: 'provider',
              message: `sandbox ${s.state}: ${s.detail ?? s.providerState}`,
            });
          }
          return okAsync<true | null, SandboxError>(null);
        }),
      {
        what: 'sandbox start',
        timeoutMs: deps.readyTimeoutMs ?? 5 * 60_000,
        intervalMs: pollMs,
        signal,
        sleep: deps.sleep,
      },
    ).mapErr(sandboxError),
  );

/**
 * A setup that fails revokes what its machine was given before the machine is
 * destroyed. Runners are the thread's, not an attempt's: once a newer request
 * replaced this one (and revoked them itself), they are the newer one's.
 */
const endingAccessOnFailure = <A, R>(
  deps: Pick<ThreadSandboxDeps, 'revokeRunners'>,
  ops: ReturnType<typeof sandboxOps>,
  { threadId, generation }: ThreadSandboxRow,
  effect: Effect.Effect<A, ProvisionError, R>,
) => {
  const endAccess = Effect.gen(function* () {
    // Unreadable: revoke, since a copy of the credentials may be out there.
    const stored = yield* Effect.catch(ops.get(threadId), () => Effect.succeed(null));
    if (stored && stored.generation !== generation) return;
    yield* revokeRunners(deps, threadId);
  });
  return Effect.onExit(effect, (exit) =>
    Exit.isSuccess(exit) ? Effect.void : Effect.ignore(endAccess),
  );
};

/** Destroy the machine a setup that failed made, and forget it. Never fails. */
const destroyFailedMachine = (
  ops: ReturnType<typeof sandboxOps>,
  row: ThreadSandboxRow,
  provider: SandboxProvider,
  handle: SandboxHandle,
) =>
  Effect.gen(function* () {
    yield* Effect.tapError(
      ops.call(() => provider.destroy(handle)),
      (error) =>
        // The row of a replaced attempt does not name this machine: only this log does.
        Effect.sync(() =>
          log.warn('Could not destroy the machine of a failed sandbox setup', {
            namespace: 'thread-sandboxes',
            threadId: row.threadId,
            provider: provider.id,
            sandboxId: handle.sandboxId,
            error: error.message,
          }),
        ),
    );
    // Gone: the reconciler has nothing left to release.
    yield* ops.attempt(row).update({ sandboxId: null });
  }).pipe(Effect.ignore);

/** The variant and size to create, refused when the provider does not declare them. */
const machineFor = (
  provider: SandboxProvider,
  { variant = 'base', sizeId }: Pick<ProvisionInput, 'variant' | 'sizeId'>,
): Effect.Effect<{ size: SandboxSize; variant: SandboxVariant }, ProvisionError> => {
  const caps = provider.capabilities();
  if (!variantSupport(caps, variant)) {
    return Effect.fail({
      kind: 'invalid-variant',
      message: `${provider.id} has no ${variant} sandboxes`,
    });
  }
  const size = resolveSandboxSize(caps, sizeId, variant);
  return size
    ? Effect.succeed({ size, variant })
    : Effect.fail({
        kind: 'invalid-size',
        message: `${provider.id} has no size ${sizeId} for ${variant} sandboxes`,
      });
};

/** How a request for a sandbox is checked and recorded. */
function createEnqueue(deps: ThreadSandboxDeps, ops: ReturnType<typeof sandboxOps>) {
  /** Refuse a thread with an active sandbox; otherwise yield the row to replace, if any. */
  const replaceableRow = (threadId: string) =>
    Effect.gen(function* () {
      const existing = yield* ops.get(threadId);
      // SAFETY: thread_sandboxes.state is written only by the store's put ('queued') and transition (a machine rule's target).
      if (existing && ACTIVE_SANDBOX_STATES.has(existing.state as ThreadSandboxState)) {
        return yield* Effect.fail<ProvisionError>({
          kind: 'already-provisioned',
          message: `thread already has a ${existing.state} sandbox`,
        });
      }
      return existing;
    });

  /**
   * Replace the row that was read with the new request, unless another request
   * did it first. What ends the old sandbox is ordered around that write:
   * before it, only its machine, which no other request can use (`failed` is
   * final for a generation); after it, the thread's runners and tokens, which
   * may be the winner's when this request lost.
   */
  const record = (row: ThreadSandboxRow, replaced: ThreadSandboxRow | null) =>
    Effect.gen(function* () {
      // A failed setup whose cleanup did not finish: once replaced, nothing would
      // track its machine. Best effort: the provider lifetime cap still bounds it.
      if (replaced?.sandboxId && replaced.state === 'failed') {
        yield* Effect.ignore(freeDeadMachine(deps, ops, replaced, replaced.sandboxId));
      }
      const recorded = yield* fromResult(() =>
        deps.store
          .put(row, replaced?.generation ?? null)
          .mapErr((message): ProvisionError => ({ kind: 'storage', message })),
      );
      if (!recorded) {
        return yield* Effect.fail<ProvisionError>({
          kind: 'already-provisioned',
          message: 'another request already started a sandbox for this thread',
        });
      }
      // Every sandbox enrolls its own runner: end the earlier ones' access, also
      // when their machine is already gone, or nothing would track them. Nothing
      // starts this sandbox yet: it joins the line once it is recorded.
      yield* Effect.tapError(revokeRunners(deps, row.threadId), (error) =>
        ops.attempt(row).settle('FAIL', { error: error.message }),
      );
    });

  /** Check the request and record the sandbox as waiting for a place. */
  return (input: ProvisionInput) =>
    Effect.gen(function* () {
      const replaced = yield* replaceableRow(input.threadId);
      const { provider } = yield* fromResult(() =>
        providerForConnection(deps.connections, input.userId, input.connectionId),
      );
      const { size, variant } = yield* machineFor(provider, input);

      const now = new Date().toISOString();
      const row: ThreadSandboxRow = {
        threadId: input.threadId,
        userId: input.userId,
        connectionId: input.connectionId,
        provider: provider.id,
        sandboxId: null,
        runnerId: null,
        sizeId: size.id,
        variant,
        repoUrl: input.checkout?.repoUrl ?? null,
        // Made when the machine is, so no grant exists for one that only waits.
        llmTokenHash: null,
        runnerLink: deps.runnerLink.kind,
        state: 'queued',
        error: null,
        generation: (replaced?.generation ?? -1) + 1,
        createdAt: now,
        updatedAt: now,
      };
      yield* record(row, replaced);
      return row;
    });
}

export function createThreadSandboxService(deps: ThreadSandboxDeps) {
  const control = createThreadSandboxControl(deps);
  const ops = sandboxOps(deps);
  const enqueue = createEnqueue(deps, ops);
  const pollMs = deps.pollMs ?? DEFAULT_POLL_MS;

  const waitRunning = (provider: SandboxProvider, handle: SandboxHandle) =>
    waitSandboxRunning(deps, pollMs, provider, handle);

  /**
   * Prepare the project's parent directory (no secrets, via the provider) and
   * let the sandbox runner clone it with the owner's per-operation credential.
   */
  const checkoutProject = (
    input: ProvisionInput,
    row: ThreadSandboxRow,
    provider: SandboxProvider,
    handle: SandboxHandle,
    commands: RunnerCommands,
  ) =>
    Effect.gen(function* () {
      const checkout = input.checkout;
      if (!checkout) return;
      const requestCheckout = deps.requestCheckout;
      if (!requestCheckout) {
        return yield* Effect.fail<ProvisionError>({
          kind: 'checkout',
          message: 'repository checkout is not wired',
        });
      }
      if (!SAFE_PATH.test(checkout.path) || checkout.path.includes('..')) {
        return yield* Effect.fail<ProvisionError>({
          kind: 'checkout',
          message: `unsupported project path ${checkout.path}`,
        });
      }
      const parent = checkout.path.replace(/\/[^/]+\/?$/, '') || '/';
      yield* ops.attempt(row).transition('BOOTSTRAP');
      yield* exec(provider, handle, commands.projectParent(parent), 'project directory setup');
      yield* fromResult(() =>
        requestCheckout({
          userId: input.userId,
          threadId: input.threadId,
          path: checkout.path,
          repoUrl: checkout.repoUrl,
          branch: checkout.branch,
          restoreBackup: checkout.restoreBackup,
        }).mapErr((message): ProvisionError => ({ kind: 'checkout', message })),
      );
    });

  /**
   * The machine as a scoped resource: created on acquire and destroyed on
   * release unless the scope succeeded — so any failure *or* interruption
   * (thread deleted mid-setup) after the machine exists tears it down.
   */
  const acquireMachine = (
    input: ProvisionInput,
    row: ThreadSandboxRow,
    provider: SandboxProvider,
    template: TemplateRef | null,
  ) =>
    Effect.acquireRelease(
      // Safe to retry: the idempotency key returns the machine an earlier attempt made.
      ops.startCall(() =>
        provider.create({
          ownerKey: input.threadId,
          sizeId: row.sizeId,
          variant: sandboxVariantOf(row.variant),
          template: template ?? undefined,
          env: {},
          lifetimeMs: deps.lifetimeMs ?? DEFAULT_SANDBOX_LIFETIME_MS,
          idempotencyKey: `${input.threadId}:${row.generation}`,
        }),
      ),
      (handle, exit) =>
        Exit.isSuccess(exit) ? Effect.void : destroyFailedMachine(ops, row, provider, handle),
    );

  /** Bring the sandbox up: machine, runner, connection, checkout. Yields the runner id. */
  const bringUp = (
    input: ProvisionInput,
    row: ThreadSandboxRow,
    provider: SandboxProvider,
    template: TemplateRef | null,
    provisionToken: string,
    llmToken: string,
    step: (label: string) => void,
  ) =>
    Effect.scoped(
      endingAccessOnFailure(
        deps,
        ops,
        row,
        Effect.gen(function* () {
          const publicBackup = yield* Effect.promise(
            async () => (await deps.allowsPublicBackup?.(input.threadId)) ?? false,
          );
          const envFile = runnerEnvFile({
            ...runnerLinkEnv(deps.runnerLink, row),
            RUNNER_PROVISION_TOKEN: provisionToken,
            // Model calls go through the server's LLM proxy with this token (llm-proxy).
            FUNNY_LLM_PROXY_TOKEN: llmToken,
            // Which tools of its own machine the runner may offer (`canUseDevice`).
            [SANDBOX_VARIANT_ENV]: row.variant,
            [SANDBOX_PUBLIC_BACKUP_ENV]: publicBackup ? '1' : '0',
          });
          if (envFile.isErr()) {
            return yield* Effect.fail<ProvisionError>({
              kind: 'connection',
              message: envFile.error,
            });
          }

          const attempt = ops.attempt(row);
          const commands = runnerCommandsFor(sandboxVariantOf(row.variant));
          step('Creating the machine');
          const handle = yield* acquireMachine(input, row, provider, template);
          // Refused once a newer request replaced this one: the scope then destroys the machine.
          yield* attempt.update({ sandboxId: handle.sandboxId });
          yield* waitRunning(provider, handle);

          // No template: install the runner on the fly.
          if (!template) {
            step('Installing the runner');
            yield* attempt.transition('INSTALL');
            if (commands.variantScript) {
              const install = scriptCommand(commands.variantScript, {});
              yield* exec(provider, handle, install, `${row.variant} setup`);
            }
            const install = runnerInstallCommand(deps.build, commands.installScript);
            yield* exec(provider, handle, install, 'runner install');
          }
          const start = yield* providerCall(() => commands.start(provider, handle, envFile.value));
          yield* exec(provider, handle, start, 'runner start');
          if (provider.keepAwake) yield* providerCall(() => provider.keepAwake!(handle));
          // The connect timeout starts here, once the runner is started.
          step('Connecting the runner');
          yield* attempt.transition('CONNECT');
          const runnerId = yield* waitForSandboxRunner(
            deps,
            input.threadId,
            'sandbox runner connection',
          );

          step('Checking out the project');
          yield* checkoutProject(input, row, provider, handle, commands);
          yield* attempt.transition('READY', { runnerId, error: null });
          return runnerId;
        }),
      ),
    );

  /** The sandbox the queue gave a place to. */
  const placedRow = (threadId: string) =>
    Effect.flatMap(ops.get(threadId), (row) =>
      row?.state === 'provisioning'
        ? Effect.succeed(row)
        : Effect.fail<ProvisionError>({
            kind: 'conflict',
            message: `sandbox is ${row?.state ?? 'gone'}, not provisioning`,
          }),
    );

  /**
   * How a start that did not finish leaves the row: in line again when the
   * provider had no room (as a new generation: a provider answers a repeated
   * idempotency key with the same refusal), failed otherwise.
   */
  const settleStart = (row: ThreadSandboxRow, error: ProvisionError) => {
    if (error.kind === 'refused') {
      return ops.attempt(row).settle('REQUEUE', {
        generation: row.generation + 1,
        llmTokenHash: null,
        error: null,
      });
    }
    log.warn('Thread sandbox provisioning failed', {
      namespace: 'thread-sandboxes',
      threadId: row.threadId,
      provider: row.provider,
      kind: error.kind,
      error: error.message,
    });
    return ops.attempt(row).settle('FAIL', { error: error.message });
  };

  /** Prepare the machine of a sandbox that has a place (`provisioning`). */
  const start = (input: ProvisionInput, step: (label: string) => void) =>
    Effect.gen(function* () {
      const startedAt = Date.now();
      const placed = yield* placedRow(input.threadId);
      return yield* Effect.onExit(
        Effect.gen(function* () {
          const provider = yield* ops.providerFor(placed);
          const variant = sandboxVariantOf(placed.variant);
          const llm = mintLlmProxyToken();
          const access = { llmTokenHash: llm.hash, runnerLink: deps.runnerLink.kind };
          yield* ops.attempt(placed).update(access);
          const row = { ...placed, ...access };
          const [template, { token }] = yield* Effect.all(
            [
              fromResult(() =>
                deps.templates
                  .current(provider, variant)
                  .orElse(() => okAsync<TemplateRef | null, never>(null)),
              ),
              fromResult(() =>
                deps
                  .issueToken({ userId: input.userId, threadId: input.threadId })
                  .mapErr((e): ProvisionError => ({ kind: 'token', message: e.kind })),
              ),
            ],
            { concurrency: 'unbounded' },
          );
          yield* bringUp(input, row, provider, template, token, llm.token, step);
          // No template yet: this thread installed on the fly, the next one starts from it.
          // Only now, so the build's machine never takes the thread's place in the plan's limit.
          if (!template) void deps.templates.ensure(placed.connectionId, provider, variant);
          metric('thread_sandboxes.provision_ms', Date.now() - startedAt, {
            type: 'gauge',
            unit: 'ms',
            attributes: { provider: provider.id, variant },
          });
          return (yield* ops.get(input.threadId)) ?? row;
        }),
        (exit) => (Exit.isSuccess(exit) ? Effect.void : settleStart(placed, exitFailure(exit))),
      );
    });

  const activities = deps.activities ?? serverActivities;

  /** A start and its outcome: the ready sandbox, or a refusal, which is no failure to record. */
  type StartOutcome = { row: ThreadSandboxRow } | { refused: ProvisionError };

  const startOutcome = (
    input: ProvisionInput,
    step: (label: string) => void,
  ): ResultAsync<StartOutcome, ProvisionError> =>
    runToResult<ThreadSandboxRow, ProvisionError>(start(input, step), {
      signal: input.signal,
      onInterrupt: () => ({ kind: 'cancelled', message: 'sandbox preparation cancelled' }),
    })
      .map((row): StartOutcome => ({ row }))
      .orElse((error) => {
        if (error.kind !== 'refused') return errAsync<StartOutcome, ProvisionError>(error);
        step('Waiting for a free machine');
        return okAsync<StartOutcome, ProvisionError>({ refused: error });
      });

  return {
    /** Check a request for a sandbox and record it as `queued`; `start` prepares it. */
    enqueue(input: ProvisionInput): ResultAsync<ThreadSandboxRow, ProvisionError> {
      return runToResult(enqueue(input), {
        onInterrupt: () => ({ kind: 'cancelled', message: 'sandbox request cancelled' }),
      });
    },

    /**
     * Prepares the machine of a sandbox that got a place, recorded as a
     * `sandbox.provision` activity for the thread's owner with a step per phase
     * (track-funny-actions). Fails with `refused` when the provider had no room:
     * the sandbox is `queued` again.
     */
    start(input: ProvisionInput): ResultAsync<ThreadSandboxRow, ProvisionError> {
      return new ResultAsync(
        activities.trackServerActivity(
          {
            kind: 'sandbox.provision',
            userId: input.userId,
            threadId: input.threadId,
            title: 'Prepare the sandbox',
            input: { connectionId: input.connectionId },
            origin: 'user',
          },
          (activity) => startOutcome(input, (label) => activity.step(label)),
        ),
      ).andThen((outcome) =>
        'refused' in outcome ? errAsync(outcome.refused) : okAsync(outcome.row),
      );
    },
    ...control,
  };
}
