/**
 * Railway Sandboxes provider (change thread-sandboxes).
 *
 * Adapter over Railway's public GraphQL API (create, status, destroy,
 * checkpoints) and its sandbox HTTP gateway (commands), with a project token.
 * Docs: https://docs.railway.com/sandboxes and /sandboxes/http-api. Three
 * things differ from the other providers:
 *
 *   - There is no stop call. A sandbox sleeps (VM off, disk kept) after some
 *     minutes without a running command; the runner's own process and traffic
 *     do not count (measured 2026-12-22, whatever the docs say of traffic). So
 *     `keepAwake` leaves a command open that lasts as long as the runner, and
 *     `stop` ends the runner and lets the sandbox fall asleep; `resume` runs a command,
 *     which wakes it, and starts the runner (nothing starts it at boot: the
 *     standard image has no systemd). Until it sleeps Railway still says RUNNING, so `status`
 *     reads the requested stop from the sandbox's own command sessions.
 *   - Create takes no idempotency key, but a sandbox name is unique among the
 *     live ones: the name is derived from the key, and a create that is refused
 *     looks for the sandbox an earlier attempt made.
 *   - A command keeps running after its request ends (at most 60 s of wait).
 *     Sending the same request again, session name included, waits on the same
 *     command, which also makes `exec` safe to retry.
 *
 * The network is ISOLATED, so no port is published: the server needs a public
 * URL. Use a project of its own: the token reaches everything in its environment.
 */

import { createHash, randomUUID } from 'node:crypto';

import { SANDBOX_VARIANTS, type SandboxVariant } from '@funny/shared/sandbox-variant';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import { z } from 'zod';

import {
  isRetryableSandboxError,
  type CreateSandboxRequest,
  type NormalizedSandboxState,
  type SandboxCapabilities,
  type SandboxError,
  type SandboxHandle,
  type SandboxProvider,
  type SandboxStatus,
  type TemplateBuildRequest,
  type TemplateRef,
} from '../../contract.js';
import type { SandboxProviderEntry } from '../../registry.js';
import {
  START_RUNNER_COMMAND,
  STOP_RUNNER_COMMAND,
  WAIT_FOR_RUNNER_END_COMMAND,
} from '../../runner-install-script.js';
import { ignoreNotFound, installRunner, withThrowawayMachine } from '../shared/json-api.js';
import {
  createRailwayApi,
  MAX_EXEC_SECONDS,
  type RailwayProviderOptions,
  type SandboxCreateInput,
  type SandboxSession,
} from './railway-api.js';

const RAILWAY_PROVIDER_ID = 'railway';
const TEMPLATE_PREFIX = 'funny-runner-';
/** Idle minutes before a stopped sandbox sleeps; also how long a runner may be cut off. */
const DEFAULT_SLEEP_MINUTES = 5;
/** A template machine left behind by a dead server destroys itself. */
const TEMPLATE_IDLE_DESTROY_MINUTES = 60;
const LIFECYCLE_TIMEOUT_MS = 2 * 60_000;
/** The longest Railway lets a command run; funny stops an unused sandbox long before. */
const KEEP_AWAKE_SECONDS = 7 * 24 * 60 * 60;
/**
 * Sizes are ceilings, not what is billed. Hobby allows up to 8 vCPU / 8 GB and
 * Pro 24 / 24: one above the plan is refused by Railway.
 */
const railwayCapabilities: SandboxCapabilities = {
  stopPreservesDisk: true,
  stoppedRetentionMs: null,
  maxLifetimeMs: null,
  sizes: [
    { id: 'small', vcpu: 2, memoryGb: 4 },
    { id: 'default', vcpu: 4, memoryGb: 8, default: true },
    { id: 'large', vcpu: 8, memoryGb: 16 },
    { id: 'xlarge', vcpu: 16, memoryGb: 24 },
  ],
  variants: [{ id: 'base' }, { id: 'desktop' }],
  // Railway documents no limit; the runner's bootstrap env is far below this.
  env: { maxVars: 64, maxBytes: 32 * 1024 },
  // `stop` ends the runner with SIGTERM first, so it can finish its work.
  preStopHook: 'native',
};

const railwayConfigSchema = z
  .object({
    /** Idle minutes before a stopped sandbox sleeps (and stops being billed). */
    sleepAfterIdleMinutes: z.number().int().min(1).max(43_200).optional(),
    /** Region of new sandboxes, e.g. `us-east4-eqdc4a`; a template's own region wins. */
    region: z.string().min(1).optional(),
  })
  .strict();

type RailwayConfig = z.infer<typeof railwayConfigSchema>;

/** Checkpoint name of the funny runner template for a server version and variant. */
export function railwayTemplateName(
  serverVersion: string,
  variant: SandboxVariant = 'base',
): string {
  const kind = variant === 'base' ? '' : `${variant}-`;
  return `${TEMPLATE_PREFIX}${kind}${serverVersion.replace(/[^A-Za-z0-9.-]/g, '-')}`.slice(0, 63);
}

/** A sandbox name unique to `req`: readable owner, plus a hash of the whole key. */
export function railwaySandboxName(req: Pick<CreateSandboxRequest, 'ownerKey' | 'idempotencyKey'>) {
  const owner = req.ownerKey.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 32);
  const hash = createHash('sha256').update(req.idempotencyKey).digest('hex').slice(0, 16);
  return `funny-${owner}-${hash}`;
}

/** A provider's state name → its normalized state. */
interface ProviderStates {
  readonly [providerState: string]: NormalizedSandboxState;
}

/** Railway statuses → normalized states; a RUNNING one may also be stopping (see `status`). */
const STATE_MAP: ProviderStates = {
  CREATING: 'provisioning',
  RUNNING: 'running',
  SLEEPING: 'stopped',
  FAILED: 'failed',
};
/** Railway still answers for a destroyed sandbox; for funny it no longer exists. */
const GONE = new Set(['DESTROYING', 'DESTROYED']);

/** `funny-stop-<ms>-<random>` / `funny-start-…`: the sessions that stop and wake a sandbox. */
const LIFECYCLE_SESSION = /^funny-(stop|start)-(\d+)-/;

/** The state of a RUNNING sandbox, from the last stop or start funny asked of it. */
function requestedState(sessions: SandboxSession[]): NormalizedSandboxState {
  const [last] = sessions
    .flatMap((session) => {
      const match = LIFECYCLE_SESSION.exec(session.name);
      return match ? [{ action: match[1], at: Number(match[2]), run: session.runState }] : [];
    })
    .sort((a, b) => b.at - a.at);
  if (last?.action !== 'stop') return 'running';
  if (last.run.running) return 'stopping';
  return last.run.exitCode === 0 ? 'stopped' : 'running';
}

export function createRailwayProvider(
  projectToken: string,
  config: RailwayConfig = {},
  options: RailwayProviderOptions = {},
): SandboxProvider {
  const api = createRailwayApi(projectToken, options);
  const { graphql, inEnvironment, tokenScope, listSessions, run, poll } = api;

  const fetchSandbox = (handle: SandboxHandle) =>
    inEnvironment(
      `query($environmentId: String!, $id: String!) {
        sandbox(environmentId: $environmentId, id: $id) { id status failureReason }
      }`,
      { id: handle.sandboxId },
    ).andThen(({ sandbox }) =>
      sandbox && !GONE.has(sandbox.status)
        ? okAsync<any, SandboxError>(sandbox)
        : errAsync<any, SandboxError>({
            kind: 'not-found',
            message: `Railway sandbox ${handle.sandboxId} not found`,
          }),
    );

  let lastLifecycleAt = 0;
  /** Stop or start the runner under a session name `status` can read back. */
  const lifecycle = (handle: SandboxHandle, action: 'stop' | 'start', command: string) => {
    lastLifecycleAt = Math.max(Date.now(), lastLifecycleAt + 1);
    const session = `funny-${action}-${lastLifecycleAt}-${randomUUID().slice(0, 8)}`;
    return run(handle, command, session, LIFECYCLE_TIMEOUT_MS).andThen((result) =>
      result.exitCode === 0
        ? okAsync<void, SandboxError>(undefined)
        : errAsync<void, SandboxError>({
            kind: 'provider',
            message: `runner ${action} failed (exit ${result.exitCode}): ${result.stderr.slice(-500)}`,
          }),
    );
  };

  const keepAwake = (handle: SandboxHandle) =>
    api.startCommand(
      handle,
      WAIT_FOR_RUNNER_END_COMMAND,
      `funny-awake-${randomUUID()}`,
      KEEP_AWAKE_SECONDS,
    );

  const createSandbox = (input: Omit<SandboxCreateInput, 'environmentId' | 'networkIsolation'>) =>
    tokenScope()
      .andThen(({ environmentId }) =>
        graphql('mutation($input: SandboxCreateInput!) { sandboxCreate(input: $input) { id } }', {
          input: { environmentId, networkIsolation: 'ISOLATED', ...input },
        }),
      )
      .map(({ sandboxCreate }): SandboxHandle => ({
        providerId: RAILWAY_PROVIDER_ID,
        sandboxId: String(sandboxCreate.id),
      }));

  const findByName = (name: string) =>
    inEnvironment(
      `query($environmentId: String!) {
        sandboxes(environmentId: $environmentId) { edges { node { id name status } } }
      }`,
    ).map(({ sandboxes }): SandboxHandle | null => {
      const nodes: any[] = sandboxes.edges.map((edge: any) => edge.node);
      const found = nodes.find((node) => node.name === name && !GONE.has(node.status));
      return found ? { providerId: RAILWAY_PROVIDER_ID, sandboxId: String(found.id) } : null;
    });

  const resourcesOf = (sizeId?: string) => {
    const size = railwayCapabilities.sizes.find((s) => (sizeId ? s.id === sizeId : s.default));
    return size ? { cpu: size.vcpu, memoryGB: size.memoryGb } : undefined;
  };

  const listCheckpoints = () =>
    inEnvironment(
      `query($environmentId: String!) {
        sandboxCheckpoints(environmentId: $environmentId) { id key }
      }`,
    ).map(({ sandboxCheckpoints }): Array<{ id: string; key: string }> => sandboxCheckpoints);

  const templateRef = (name: string): TemplateRef => ({
    providerId: RAILWAY_PROVIDER_ID,
    ref: name,
  });

  /**
   * Capture the machine's disk. The call answers once the checkpoint can boot,
   * which may outlast an HTTP request: a cut one is awaited in the list.
   */
  const saveCheckpoint = (handle: SandboxHandle, name: string, signal?: AbortSignal) =>
    inEnvironment(
      `mutation($environmentId: String!, $name: String!, $sandboxId: String!) {
        sandboxCheckpointCreate(environmentId: $environmentId, name: $name, sandboxId: $sandboxId) { id }
      }`,
      { name, sandboxId: handle.sandboxId },
      5 * 60_000,
    )
      .map(() => undefined)
      .orElse((error) =>
        isRetryableSandboxError(error)
          ? okAsync<undefined, SandboxError>(undefined)
          : errAsync<undefined, SandboxError>(error),
      )
      .andThen(() =>
        poll(
          'template checkpoint save',
          options.checkpointTimeoutMs ?? 15 * 60_000,
          () => listCheckpoints().map((all) => (all.some((c) => c.key === name) ? true : null)),
          signal,
        ),
      )
      .map(() => templateRef(name));

  const buildOn = (handle: SandboxHandle, req: TemplateBuildRequest) =>
    installRunner(provider, handle, req, {
      poll,
      readyTimeoutMs: options.readyTimeoutMs,
      execTimeoutMs: MAX_EXEC_SECONDS * 1000,
    })
      // The capture is of a live disk: flush what the install just wrote.
      .andThen(() => provider.exec(handle, 'sync', { timeoutMs: LIFECYCLE_TIMEOUT_MS }))
      .andThen(() =>
        saveCheckpoint(handle, railwayTemplateName(req.serverVersion, req.variant), req.signal),
      );

  const provider: SandboxProvider = {
    id: RAILWAY_PROVIDER_ID,
    capabilities: () => railwayCapabilities,

    validate: () =>
      tokenScope().map(({ projectId, environmentId }) => ({
        accountLabel: `railway (project ${projectId.slice(0, 8)}, environment ${environmentId.slice(0, 8)})`,
      })),

    resolveTemplate: (serverVersion, variant) => {
      const name = railwayTemplateName(serverVersion, variant);
      return listCheckpoints().andThen((checkpoints) =>
        checkpoints.some((c) => c.key === name)
          ? okAsync<TemplateRef, SandboxError>(templateRef(name))
          : errAsync<TemplateRef, SandboxError>({
              kind: 'template-missing',
              message: `Railway checkpoint ${name} not found`,
            }),
      );
    },

    create: (req) => {
      const name = railwaySandboxName(req);
      return createSandbox({
        name,
        template: req.template ? { name: req.template.ref } : undefined,
        // A checkpoint boots where it was captured: another region is refused.
        region: req.template ? undefined : config.region,
        resources: resourcesOf(req.sizeId),
        variables: Object.keys(req.env).length ? req.env : undefined,
        // Never destroyed for being idle: the thread's disk is only kept here.
        destroyAfterIdleMinutes: 0,
        sleepAfterIdleMinutes: config.sleepAfterIdleMinutes ?? DEFAULT_SLEEP_MINUTES,
      }).orElse((error) =>
        isRetryableSandboxError(error) || error.kind === 'auth'
          ? errAsync(error)
          : // Refused: perhaps because an earlier attempt already made it.
            findByName(name).andThen((existing) =>
              existing ? okAsync<SandboxHandle, SandboxError>(existing) : errAsync(error),
            ),
      );
    },

    status: (handle) =>
      fetchSandbox(handle).andThen((sandbox): ResultAsync<SandboxStatus, SandboxError> => {
        const providerState = String(sandbox.status);
        const state = STATE_MAP[providerState] ?? 'failed';
        if (state !== 'running') {
          return okAsync({ state, providerState, detail: sandbox.failureReason ?? undefined });
        }
        return listSessions(handle).map((sessions) => ({
          state: requestedState(sessions),
          providerState,
        }));
      }),

    // A command would wake a sandbox that already sleeps.
    stop: (handle) =>
      fetchSandbox(handle).andThen((sandbox) =>
        sandbox.status === 'SLEEPING'
          ? okAsync<void, SandboxError>(undefined)
          : lifecycle(handle, 'stop', STOP_RUNNER_COMMAND),
      ),

    // Asked first, so a destroyed sandbox is `not-found` and never a failed command.
    resume: (handle) =>
      fetchSandbox(handle)
        .andThen(() => lifecycle(handle, 'start', START_RUNNER_COMMAND))
        .andThen(() => keepAwake(handle)),

    extendLifetime: () =>
      errAsync({ kind: 'unsupported', message: 'Railway has no extendable lifetime cap' }),

    destroy: (handle) =>
      ignoreNotFound(
        fetchSandbox(handle).andThen(() =>
          inEnvironment(
            `mutation($environmentId: String!, $id: String!) {
              sandboxDestroy(environmentId: $environmentId, id: $id) { id }
            }`,
            { id: handle.sandboxId },
          ),
        ),
      ),

    exec: (handle, command, opts) =>
      run(handle, command, `funny-exec-${randomUUID()}`, opts?.timeoutMs),

    writeFile: api.writeFile,

    keepAwake,

    listStaleTemplates: (serverVersion) => {
      const current = new Set(SANDBOX_VARIANTS.map((v) => railwayTemplateName(serverVersion, v)));
      return listCheckpoints().map((checkpoints) =>
        checkpoints
          .filter((c) => c.key.startsWith(TEMPLATE_PREFIX) && !current.has(c.key))
          .map((c) => templateRef(c.key)),
      );
    },

    deleteTemplate: (template) =>
      listCheckpoints().andThen((checkpoints) => {
        const checkpoint = checkpoints.find((c) => c.key === template.ref);
        if (!checkpoint) return okAsync<void, SandboxError>(undefined);
        return ignoreNotFound(
          inEnvironment(
            `mutation($environmentId: String!, $id: ID!) {
              sandboxCheckpointDelete(environmentId: $environmentId, id: $id)
            }`,
            { id: checkpoint.id },
          ),
        );
      }),

    /** Throwaway sandbox → install script → checkpoint; the sandbox is always destroyed. */
    buildTemplate: (req) =>
      createSandbox({
        region: config.region,
        resources: resourcesOf(),
        destroyAfterIdleMinutes: TEMPLATE_IDLE_DESTROY_MINUTES,
      }).andThen((handle) => withThrowawayMachine(handle, buildOn(handle, req), provider.destroy)),
  };
  return provider;
}

/** Production registry entry (registered in `provider-catalog.ts`). */
export const railwayProviderEntry: SandboxProviderEntry<RailwayConfig> = {
  id: RAILWAY_PROVIDER_ID,
  displayName: 'Railway',
  configSchema: railwayConfigSchema,
  capabilities: railwayCapabilities,
  create: ({ credential, config }) => createRailwayProvider(credential, config),
};
