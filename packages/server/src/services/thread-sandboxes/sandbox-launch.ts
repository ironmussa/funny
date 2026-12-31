/**
 * Launch a thread's sandbox (change thread-sandboxes): the checks that must
 * pass before anything is created, then the provisioning itself. Shared by the
 * infra API (sandbox for an existing thread) and sandbox thread creation.
 */

import {
  resolveServerRunnerBuild,
  createRunnerTemplateManager,
  type RunnerTemplateManager,
  type RunnerBuild,
} from '@funny/sandbox';
import { ACTIVE_SANDBOX_STATES, type SandboxState } from '@funny/shared/sandbox-machine';
import type { SandboxVariant } from '@funny/shared/sandbox-variant';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { err, ok, type Result } from 'neverthrow';

import { db } from '../../db/index.js';
import { threadSandboxes, threads } from '../../db/schema.js';
import { audit } from '../../lib/audit.js';
import { deriveServerKey } from '../../lib/auth.js';
import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import { revokeThreadSandboxRunners } from '../runner-manager.js';
import type { RunnerPresencePort, RunnerRequestPort } from '../runner-ports.js';
import { issueThreadProvisionToken } from '../runner-provision-tokens.js';
import { sandboxRunnerIdForThread } from '../runner-scope.js';
import type { InfraConnectionService } from './infra-connections.js';
import { allowsPublicBackup } from './project-sandbox-settings.js';
import { withProvisionTracking } from './provision-registry.js';
import { resolvePublicServerUrl } from './public-server-url.js';
import { chooseRunnerLink, type RunnerLink } from './runner-link.js';
import { sandboxGate } from './sandbox-gate-instance.js';
import {
  sandboxQueueStore,
  type SandboxQueueEntry,
  type SandboxQueuePayload,
} from './sandbox-queue.js';
import { createSandboxRunnerCalls } from './sandbox-runner-calls.js';
import { sqlTemplateLedger } from './template-ledger.js';
import { createThreadSandboxService, type ProvisionError } from './thread-sandbox-service.js';
import { sqlThreadSandboxStore, type ThreadSandboxRow } from './thread-sandbox-store.js';

const defaultReverseLinkKey = () => deriveServerKey('reverse-link');

/** One template manager per server build, shared by every launch. */
const templateManagers = new Map<string, RunnerTemplateManager>();

function templatesOf(build: RunnerBuild): RunnerTemplateManager {
  const existing = templateManagers.get(build.version);
  if (existing) return existing;
  const templates = createRunnerTemplateManager(build, sqlTemplateLedger, { log, metric });
  templateManagers.set(build.version, templates);
  return templates;
}

/** The templates of this server's build, or null when sandboxes cannot install it. */
export async function serverRunnerTemplates(): Promise<RunnerTemplateManager | null> {
  const build = await resolveServerRunnerBuild();
  return build.isOk() ? templatesOf(build.value) : null;
}

export interface SandboxLaunchRequest {
  userId: string;
  threadId: string;
  projectId: string;
  projectPath: string;
  connectionId: string;
  sizeId?: string;
  /** Absent: `base`. */
  variant?: SandboxVariant;
  /** Repository to clone; defaults to the project's origin, then the last one used. */
  repoUrl?: string;
  /** Branch to check out; the remote's default branch when absent or missing. */
  branch?: string;
  /** The sandbox replaces a lost one: put the copy of the thread's work back. */
  restoreBackup?: boolean;
}

export interface SandboxLaunchPorts {
  connections: Pick<InfraConnectionService, 'providerFor'>;
  requests?: RunnerRequestPort;
  presence?: RunnerPresencePort;
  /** Key of the reverse link's secrets; defaults to one derived from the auth secret. */
  reverseLinkKey?: () => Buffer;
}

/** Why a launch was refused before anything was created (HTTP 409). */
export interface SandboxLaunchRefusal {
  code: string;
  message: string;
}

export interface PreparedSandboxLaunch {
  repoUrl: string;
  /**
   * Put the sandbox in line for a machine, with the messages its agent gets
   * then. `fromPerson`: a person waits for it, so it goes first.
   */
  enqueue(
    messages: Omit<SandboxQueuePayload, 'launch'>,
    options?: { fromPerson?: boolean },
  ): Promise<Result<void, ProvisionError>>;
}

/** The repository the user's last sandbox of this project cloned. */
export async function lastRepoUrlForProject(
  userId: string,
  projectId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ repoUrl: threadSandboxes.repoUrl })
    .from(threadSandboxes)
    .innerJoin(threads, eq(threads.id, threadSandboxes.threadId))
    .where(
      and(
        eq(threadSandboxes.userId, userId),
        eq(threads.projectId, projectId),
        isNotNull(threadSandboxes.repoUrl),
      ),
    )
    .orderBy(desc(threadSandboxes.updatedAt))
    .limit(1);
  return row?.repoUrl ?? null;
}

/** Direct when the server is public; otherwise the provider must let the server dial in. */
async function resolveRunnerLink(
  req: SandboxLaunchRequest,
  ports: SandboxLaunchPorts,
): Promise<Result<RunnerLink, SandboxLaunchRefusal>> {
  const publicUrl = resolvePublicServerUrl();
  if (publicUrl.isOk()) return ok({ kind: 'direct', serverUrl: publicUrl.value });
  const provider = await ports.connections.providerFor(req.userId, req.connectionId);
  if (provider.isErr()) return err({ code: 'connection', message: provider.error.message });
  return chooseRunnerLink(
    publicUrl,
    provider.value.provider,
    ports.reverseLinkKey ?? defaultReverseLinkKey,
  );
}

/**
 * Why no sandbox of this server can install its runner right now (the server's
 * commit is not pushed, or no build commit is configured), or null when they
 * can. Every launch would be refused with this message, so a caller that
 * launches on its own (the issue factory) checks it first instead of trying.
 */
export async function sandboxRunnerBuildUnavailable(): Promise<string | null> {
  const build = await resolveServerRunnerBuild();
  return build.isErr() ? build.error.message : null;
}

/** The provisioning service for this request, on this server's build and address. */
async function serviceFor(
  req: SandboxLaunchRequest,
  ports: SandboxLaunchPorts,
): Promise<Result<ReturnType<typeof createThreadSandboxService>, SandboxLaunchRefusal>> {
  const build = await resolveServerRunnerBuild();
  if (build.isErr()) return err({ code: build.error.kind, message: build.error.message });
  const runnerLink = await resolveRunnerLink(req, ports);
  if (runnerLink.isErr()) return err(runnerLink.error);
  const calls = createSandboxRunnerCalls({ requests: ports.requests, presence: ports.presence });
  return ok(
    createThreadSandboxService({
      connections: ports.connections,
      templates: templatesOf(build.value),
      build: build.value,
      runnerLink: runnerLink.value,
      issueToken: issueThreadProvisionToken,
      sandboxRunnerIdForThread,
      requestCheckout: calls.checkout,
      allowsPublicBackup,
      presence: ports.presence,
      revokeRunners: revokeThreadSandboxRunners,
      store: sqlThreadSandboxStore,
    }),
  );
}

/** What the service provisions for a request. */
const provisionInput = (req: SandboxLaunchRequest) => ({
  userId: req.userId,
  threadId: req.threadId,
  connectionId: req.connectionId,
  sizeId: req.sizeId,
  variant: req.variant,
  checkout: req.repoUrl
    ? {
        path: req.projectPath,
        repoUrl: req.repoUrl,
        branch: req.branch,
        restoreBackup: req.restoreBackup,
      }
    : undefined,
});

/** Prepare the machine of a sandbox the queue gave a place to, on any server. */
export async function startQueuedSandbox(
  { threadId, payload }: SandboxQueueEntry,
  ports: SandboxLaunchPorts,
): Promise<Result<ThreadSandboxRow, ProvisionError>> {
  const placed = await sqlThreadSandboxStore.get(threadId);
  if (placed.isErr()) return err({ kind: 'storage', message: placed.error });
  const generation = placed.value?.generation;
  const fail = async (message: string): Promise<Result<ThreadSandboxRow, ProvisionError>> => {
    await sqlThreadSandboxStore.transition(threadId, 'FAIL', { error: message }, { generation });
    return err({ kind: 'connection', message });
  };
  const { launch } = payload;
  if (!launch) return fail('The sandbox request was lost.');
  const service = await serviceFor(launch, ports);
  if (service.isErr()) return fail(service.error.message);
  // Tracked so deleting the thread cancels the preparation (provision-registry).
  const started = await withProvisionTracking(threadId, async (signal) =>
    service.value.start({ ...provisionInput(launch), signal }),
  );
  if (started.isOk()) {
    const { runnerId, provider } = started.value;
    audit({
      action: 'infra.sandbox_provisioned',
      actorId: launch.userId,
      detail: `Sandbox provisioned for thread ${threadId}`,
      meta: { threadId, runnerId, provider },
    });
  }
  return started;
}

export async function prepareSandboxLaunch(
  req: SandboxLaunchRequest,
  ports: SandboxLaunchPorts,
): Promise<Result<PreparedSandboxLaunch, SandboxLaunchRefusal>> {
  const service = await serviceFor(req, ports);
  if (service.isErr()) return err(service.error);
  const existing = await sqlThreadSandboxStore.get(req.threadId);
  if (
    existing.isOk() &&
    existing.value &&
    // SAFETY: thread_sandboxes.state is written only by the store's put ('queued') and transition (a machine rule's target).
    ACTIVE_SANDBOX_STATES.has(existing.value.state as SandboxState)
  ) {
    return err({
      code: 'already-provisioned',
      message: `Thread already has a ${existing.value.state} sandbox`,
    });
  }

  const calls = createSandboxRunnerCalls({ requests: ports.requests, presence: ports.presence });
  let repoUrl = req.repoUrl ?? null;
  if (!repoUrl) {
    const remote = await calls.projectRemoteUrl({ userId: req.userId, projectId: req.projectId });
    repoUrl = remote.isOk() ? remote.value : null;
  }
  repoUrl ??= await lastRepoUrlForProject(req.userId, req.projectId);
  if (!repoUrl) {
    return err({
      code: 'repo-url-unknown',
      message:
        "Could not determine the project's repository URL; pass repoUrl or connect the project's runner.",
    });
  }

  const launch: SandboxLaunchRequest = { ...req, repoUrl };
  return ok({
    repoUrl,
    enqueue: async (messages, options) => {
      const { threadId, userId, connectionId } = req;
      const recorded = await service.value.enqueue(provisionInput(launch));
      if (recorded.isErr()) return err(recorded.error);
      const queued = await sandboxQueueStore.enqueue({
        threadId,
        userId,
        connectionId,
        kind: 'create',
        payload: { ...messages, launch },
        fromPerson: options?.fromPerson,
      });
      if (queued.isErr()) {
        const { generation } = recorded.value;
        await sqlThreadSandboxStore.transition(
          threadId,
          'FAIL',
          { error: queued.error },
          { generation },
        );
        return err({ kind: 'storage', message: queued.error });
      }
      sandboxGate()?.poke(connectionId);
      return ok(undefined);
    },
  });
}
