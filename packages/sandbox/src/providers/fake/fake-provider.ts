/**
 * In-memory sandbox provider for tests and for the shared contract suite.
 * Configurable to behave like a disk-preserving provider (Boat-like) or an
 * ephemeral one, and to inject provider failures.
 */

import { SANDBOX_VARIANTS, type SandboxVariant } from '@funny/shared/sandbox-variant';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import { z } from 'zod';

import type {
  CreateSandboxRequest,
  ExecResult,
  SandboxCapabilities,
  SandboxError,
  SandboxHandle,
  SandboxIngress,
  SandboxProvider,
  SandboxStatus,
  SandboxVariantSupport,
  TemplateBuildRequest,
  TemplateRef,
} from '../../contract.js';
import type { SandboxProviderEntry } from '../../registry.js';

const FAKE_PROVIDER_ID = 'fake';
const TEMPLATE_PREFIX = 'funny-runner-';

type FakeState = 'running' | 'stopped';

interface FakeSandbox {
  request: CreateSandboxRequest;
  state: FakeState;
  lifetimeMs?: number;
  /** Simulates the provider dropping a stopped disk after retention. */
  expired: boolean;
}

/** The plan of the fake account; tests may change it while it runs. */
export interface FakePlan {
  /** Machines running at once; absent: no limit. */
  maxRunning?: number;
  /** Creates and wakes in any 60 seconds; absent: no limit. */
  startsPerMinute?: number;
}

export interface FakeProviderOptions {
  plan?: FakePlan;
  /** The clock of `startsPerMinute`. */
  now?: () => number;
  stopPreservesDisk?: boolean;
  maxLifetimeMs?: number | null;
  validCredential?: string;
  /** Versions with a ready template; `android-<version>` for that variant's. */
  templates?: string[];
  /** Absent: only `base`. */
  variants?: SandboxVariantSupport[];
  /** Base URL `exposePort` publishes on (`<base>/<sandboxId>/<port>`); absent: no ingress. */
  ingressBaseUrl?: string;
  /**
   * Runs the commands of `exec` (on a running sandbox). Absent, every command
   * succeeds with no output: the provider only records it.
   */
  exec?: (sandboxId: string, command: string) => ExecResult | Promise<ExecResult>;
  /** Writes the files of `writeFile`. Absent, the provider has no `writeFile`. */
  writeFile?: (sandboxId: string, path: string, content: string) => void | Promise<void>;
}

function fakeCapabilities(opts: FakeProviderOptions = {}): SandboxCapabilities {
  const stopPreservesDisk = opts.stopPreservesDisk ?? true;
  return {
    stopPreservesDisk,
    stoppedRetentionMs: stopPreservesDisk ? 14 * 24 * 60 * 60 * 1000 : null,
    maxLifetimeMs: opts.maxLifetimeMs === undefined ? 30 * 24 * 60 * 60 * 1000 : opts.maxLifetimeMs,
    sizes: [
      { id: 'small', vcpu: 2, memoryGb: 4 },
      { id: 'default', vcpu: 4, memoryGb: 8, default: true },
    ],
    variants: opts.variants ?? [{ id: 'base' }, { id: 'desktop' }],
    env: { maxVars: 100, maxBytes: 64 * 1024 },
    preStopHook: 'none',
  };
}

/** The version part of a template's name, as `FakeProviderOptions.templates` lists it. */
const templateKey = (serverVersion: string, variant: SandboxVariant = 'base') =>
  variant === 'base' ? serverVersion : `${variant}-${serverVersion}`;

export interface FakeSandboxProvider extends SandboxProvider {
  /** Test controls. */
  readonly plan: FakePlan;
  /** When each accepted create and wake started, by the injected clock. */
  readonly starts: readonly number[];
  /** Refused starts, by kind. */
  readonly refusals: ReadonlyArray<SandboxError['kind']>;
  readonly sandboxes: ReadonlyMap<string, FakeSandbox>;
  readonly commands: ReadonlyArray<{ sandboxId: string; command: string }>;
  readonly templateBuilds: ReadonlyArray<TemplateBuildRequest>;
  readonly exposedPorts: ReadonlyArray<{ sandboxId: string; port: number }>;
  readonly writtenFiles: ReadonlyArray<{ sandboxId: string; path: string }>;
  failNext(error: SandboxError): void;
  expire(sandboxId: string): void;
}

export function createFakeSandboxProvider(
  credential: string,
  opts: FakeProviderOptions = {},
): FakeSandboxProvider {
  const caps = fakeCapabilities(opts);
  const validCredential = opts.validCredential ?? 'fake-valid';
  const templates = new Set(opts.templates ?? ['0.0.0-test']);
  const sandboxes = new Map<string, FakeSandbox>();
  const commands: Array<{ sandboxId: string; command: string }> = [];
  const templateBuilds: TemplateBuildRequest[] = [];
  const byIdempotencyKey = new Map<string, string>();
  const exposedPorts: Array<{ sandboxId: string; port: number }> = [];
  const writtenFiles: Array<{ sandboxId: string; path: string }> = [];
  const plan: FakePlan = opts.plan ?? {};
  const now = opts.now ?? Date.now;
  const starts: number[] = [];
  const refusals: Array<SandboxError['kind']> = [];
  let pendingFailure: SandboxError | null = null;
  let counter = 0;

  const guard = <T>(run: () => ResultAsync<T, SandboxError>): ResultAsync<T, SandboxError> => {
    if (credential !== validCredential) {
      return errAsync({ kind: 'auth', message: 'invalid credential' });
    }
    if (pendingFailure) {
      const failure = pendingFailure;
      pendingFailure = null;
      return errAsync(failure);
    }
    return run();
  };

  /** Refuses a start as a real plan does (nothing is created), or counts it. */
  const start = (): SandboxError | null => {
    const refuse = (error: SandboxError) => {
      refusals.push(error.kind);
      return error;
    };
    const running = [...sandboxes.values()].filter((s) => s.state === 'running').length;
    if (plan.maxRunning !== undefined && running >= plan.maxRunning) {
      return refuse({ kind: 'full', message: `the plan runs ${plan.maxRunning} machines at once` });
    }
    const minuteAgo = now() - 60_000;
    const recent = starts.filter((at) => at > minuteAgo);
    if (plan.startsPerMinute !== undefined && recent.length >= plan.startsPerMinute) {
      return refuse({
        kind: 'rate-limited',
        message: `the plan starts ${plan.startsPerMinute} machines a minute`,
        retryAfterMs: recent[recent.length - plan.startsPerMinute] - minuteAgo,
      });
    }
    starts.push(now());
    return null;
  };

  const find = (handle: SandboxHandle): ResultAsync<FakeSandbox, SandboxError> => {
    const sandbox = sandboxes.get(handle.sandboxId);
    if (!sandbox) return errAsync({ kind: 'not-found', message: handle.sandboxId });
    return okAsync(sandbox);
  };

  return {
    id: FAKE_PROVIDER_ID,
    plan,
    starts,
    refusals,
    sandboxes,
    commands,
    templateBuilds,
    exposedPorts,
    writtenFiles,
    failNext: (error) => {
      pendingFailure = error;
    },
    expire: (sandboxId) => {
      const sandbox = sandboxes.get(sandboxId);
      if (sandbox) sandbox.expired = true;
    },
    capabilities: () => caps,

    validate: () => guard(() => okAsync({ accountLabel: 'fake-account' })),

    resolveTemplate: (serverVersion, variant) =>
      guard((): ResultAsync<TemplateRef, SandboxError> => {
        const key = templateKey(serverVersion, variant);
        return templates.has(key)
          ? okAsync({ providerId: FAKE_PROVIDER_ID, ref: `${TEMPLATE_PREFIX}${key}` })
          : errAsync({ kind: 'template-missing', message: `no template for ${key}` });
      }),

    create: (req) =>
      guard(() => {
        if (!caps.sizes.some((s) => s.id === req.sizeId)) {
          return errAsync({ kind: 'provider', message: `unknown size ${req.sizeId}` });
        }
        const existing = byIdempotencyKey.get(req.idempotencyKey);
        if (existing) return okAsync({ providerId: FAKE_PROVIDER_ID, sandboxId: existing });
        const refused = start();
        if (refused) return errAsync(refused);
        const sandboxId = `fake-${++counter}`;
        sandboxes.set(sandboxId, {
          request: req,
          state: 'running',
          lifetimeMs: req.lifetimeMs,
          expired: false,
        });
        byIdempotencyKey.set(req.idempotencyKey, sandboxId);
        return okAsync({ providerId: FAKE_PROVIDER_ID, sandboxId });
      }),

    status: (handle) =>
      guard(() =>
        find(handle).map((s): SandboxStatus => ({
          state: s.expired ? 'lost' : s.state,
          providerState: s.expired ? 'expired' : s.state,
        })),
      ),

    stop: (handle) =>
      guard(() => {
        if (!caps.stopPreservesDisk) {
          return errAsync({ kind: 'unsupported', message: 'ephemeral provider: destroy instead' });
        }
        return find(handle).map((s) => {
          s.state = 'stopped';
        });
      }),

    resume: (handle, resumeOpts) =>
      guard(() => {
        if (!caps.stopPreservesDisk) {
          return errAsync({ kind: 'unsupported', message: 'ephemeral provider: recreate instead' });
        }
        return find(handle).andThen((s) => {
          if (s.expired) return errAsync({ kind: 'expired' as const, message: 'disk expired' });
          const refused = s.state === 'running' ? null : start();
          if (refused) return errAsync(refused);
          s.state = 'running';
          if (resumeOpts?.lifetimeMs !== undefined) s.lifetimeMs = resumeOpts.lifetimeMs;
          return okAsync(undefined);
        });
      }),

    extendLifetime: (handle, lifetimeMs) =>
      guard(() => {
        if (caps.maxLifetimeMs === null) {
          return errAsync({ kind: 'unsupported', message: 'no provider lifetime cap' });
        }
        return find(handle).map((s) => {
          s.lifetimeMs = Math.min(lifetimeMs, caps.maxLifetimeMs!);
        });
      }),

    destroy: (handle) =>
      guard(() => {
        sandboxes.delete(handle.sandboxId);
        return okAsync(undefined);
      }),

    exec: (handle, command) =>
      guard(() =>
        find(handle).andThen((s) => {
          if (s.state !== 'running') {
            return errAsync({ kind: 'unavailable' as const, message: 'sandbox is not running' });
          }
          commands.push({ sandboxId: handle.sandboxId, command });
          if (!opts.exec) return okAsync({ exitCode: 0, stdout: '', stderr: '' });
          const run = opts.exec;
          return ResultAsync.fromPromise(
            Promise.resolve(run(handle.sandboxId, command)),
            (error): SandboxError => ({ kind: 'provider', message: String(error) }),
          );
        }),
      ),

    writeFile: opts.writeFile
      ? (handle: SandboxHandle, path: string, content: string) =>
          guard(() =>
            find(handle).andThen((s) => {
              if (s.state !== 'running') {
                return errAsync({
                  kind: 'unavailable' as const,
                  message: 'sandbox is not running',
                });
              }
              writtenFiles.push({ sandboxId: handle.sandboxId, path });
              const write = opts.writeFile!;
              return ResultAsync.fromPromise(
                Promise.resolve(write(handle.sandboxId, path, content)),
                (error): SandboxError => ({ kind: 'provider', message: String(error) }),
              );
            }),
          )
      : undefined,

    exposePort: opts.ingressBaseUrl
      ? (handle: SandboxHandle, port: number) =>
          guard(() =>
            find(handle).map((): SandboxIngress => {
              exposedPorts.push({ sandboxId: handle.sandboxId, port });
              return {
                url: `${opts.ingressBaseUrl}/${handle.sandboxId}/${port}`,
                headers: { 'x-fake-ingress': 'token' },
              };
            }),
          )
      : undefined,

    listStaleTemplates: (serverVersion) =>
      guard(() => {
        const current = new Set(SANDBOX_VARIANTS.map((v) => templateKey(serverVersion, v)));
        return okAsync(
          [...templates].flatMap((key) =>
            current.has(key)
              ? []
              : [{ providerId: FAKE_PROVIDER_ID, ref: `${TEMPLATE_PREFIX}${key}` }],
          ),
        );
      }),

    deleteTemplate: (template) =>
      guard(() => {
        templates.delete(template.ref.slice(TEMPLATE_PREFIX.length));
        return okAsync(undefined);
      }),

    buildTemplate: (req) =>
      guard(() => {
        templateBuilds.push(req);
        const key = templateKey(req.serverVersion, req.variant);
        templates.add(key);
        return okAsync({ providerId: FAKE_PROVIDER_ID, ref: `${TEMPLATE_PREFIX}${key}` });
      }),
  };
}

/** Registry entry for tests; never registered in production. */
export function fakeSandboxProviderEntry(
  opts: FakeProviderOptions = {},
): SandboxProviderEntry<Record<string, never>> {
  return {
    id: FAKE_PROVIDER_ID,
    displayName: 'Fake (tests)',
    configSchema: z.object({}).strict(),
    capabilities: fakeCapabilities(opts),
    create: ({ credential }) => createFakeSandboxProvider(credential, opts),
  };
}
