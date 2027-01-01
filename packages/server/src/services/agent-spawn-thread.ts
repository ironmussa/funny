/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * An agent starts a thread in ANOTHER project of its thread's owner, or one
 * that runs in its own SANDBOX in any of them (`funny_spawn_thread` with
 * `project` or `mode: 'sandbox'`, data operation `data:spawn_thread`). Any
 * other spawn in the thread's own project stays on the runner
 * (`runtime/services/agent-watch-tool.ts`); this path is for the projects the
 * runner of the thread may not even serve, and for machines only the server
 * can provision.
 *
 * Every decision is the server's, from the stored rows:
 *
 * - the actor is the parent thread's OWNER as stored, never the model, and the
 *   runner that asks must be that owner's;
 * - the parent must be a thread whose input is its owner's: not a sandbox, not
 *   read-only, not started by the issue factory, an automation or another
 *   agent spawn (no fan-out chains), and not shared for steering (a steer
 *   sharee must not reach the owner's other projects through the agent);
 * - the target project is found among the owner's own and member projects (by
 *   id, else by name), and the owner needs `steer` on it;
 * - when the runner that asks is not in that project's scope
 *   (project-runner-binding), nothing starts until the owner approves the
 *   request on a card (`spawn-requests/`, openspec
 *   spawn-thread-on-another-runner), and then every check above runs again;
 * - the thread is created through `startThreadOnRunner` (the same use case as
 *   `POST /api/threads`), on the owner's runner for that project, never
 *   another user's;
 * - a sandbox thread goes through the sandbox launcher instead, on the machine
 *   the owner configured for the project (the agent names neither the
 *   connection nor the size), and few per hour: each one is a paid machine.
 */

import {
  chosenThreadModel,
  type AgentThreadModel,
  type OfferedThreadModel,
} from '@funny/shared/contracts/agent-thread-models';
import { DEFAULT_PROVIDER, getDefaultModel, spawnedPermissionMode } from '@funny/shared/models';
import { defaultSpawnMode, storedToolPolicyId, type ToolPolicyId } from '@funny/shared/tool-policy';
import { and, count, eq, gte, inArray, isNotNull } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { err, ok, type Result } from 'neverthrow';

import { db } from '../db/index.js';
import { threads } from '../db/schema.js';
import { audit } from '../lib/audit.js';
import { log } from '../lib/logger.js';
import { projectRole } from '../lib/server-authorizer.js';
import { decideProjectAccess } from '../middleware/project-access.js';
import type { CreationPayload } from '../modules/threads/index.js';
import { getAgentThreadModels } from './profile-service.js';
import { getProject, listMemberProjects, listProjects } from './project-repository.js';
import type { BrowserEvent } from './runner-ports.js';
import { canRunnerAccessProject, sandboxThreadOfRunner } from './runner-scope.js';
import {
  startThreadOnRunner,
  type RunnerPorts,
  type StartThreadInput,
} from './runner-thread-launcher.js';
import { spawnRequests, type SpawnAsk } from './spawn-requests/index.js';
import { noteCrewChild } from './thread-crews/index.js';
import {
  LINEAGE_UNKNOWN,
  lineHasSteerShare,
  threadLineage,
  type ThreadLineage,
} from './thread-lineage.js';
import { sandboxThreadLauncherFor } from './thread-sandboxes/sandbox-thread-wiring.js';

/** The parent thread fields the access decision reads. */
export interface SpawnParentThread {
  id: string;
  userId: string;
  projectId: string | null;
  readOnly: boolean;
  runtime: string;
  source: string;
  /** The policy of its agent's tools: an orchestrator's threads get a worktree unless one is named. */
  toolPolicy: ToolPolicyId;
  /** Its permission mode: a thread it starts never gets a looser one. */
  permissionMode: string | null;
  /** The threads its text came from: the strictest refusal of any of them applies. */
  lineage: ThreadLineage;
}

export interface SpawnProject {
  id: string;
  name: string;
}

export interface SpawnThreadRequest {
  runnerId: string;
  runnerOwnerId: string | null;
  threadId: string;
  /** A project id or name, as the agent wrote it; empty (sandbox only): the parent's project. */
  project: string;
  title: string;
  prompt: string;
  mode: string;
  /** The key of an entry of its owner's list (`agentThreadModelKey`); empty: the default. */
  model: string;
}

type SpawnMode = 'local' | 'worktree' | 'sandbox';

export interface SpawnedThread {
  threadId: string;
  projectId: string;
  projectName: string;
  mode: SpawnMode;
}

/** The project settings a sandbox thread starts with. */
export interface SpawnProjectDefaults {
  name: string;
  provider: string | null;
  model: string | null;
  permissionMode: string | null;
}

/** A sandbox thread to start, for the parent's owner. */
export interface SandboxSpawnInput {
  userId: string;
  parentThreadId: string;
  body: {
    projectId: string;
    title?: string;
    prompt: string;
    provider: string;
    model: string;
    effort?: string;
    permissionMode: string;
  };
}

export interface SpawnThreadError {
  /** `needs-approval`: nothing started; the owner has a card to approve it on. */
  kind: 'refused' | 'not-found' | 'invalid' | 'runner' | 'needs-approval';
  message: string;
}

/** What to start: an agent's request, or one the owner approved (then no runner asks). */
type SpawnOrder = Pick<SpawnThreadRequest, 'project' | 'title' | 'prompt' | 'model'> & {
  askingRunnerId: string | null;
};

const OTHER_PROJECTS = 'start threads in other projects';
const SANDBOXES = 'start sandbox threads';
type SpawnAction = typeof OTHER_PROJECTS | typeof SANDBOXES;

/** Why a thread of this source may not do `action`, or null. */
function sourceRefusal(source: string, action: SpawnAction): string | null {
  switch (source) {
    case 'factory':
      return `A thread the factory started cannot ${action}.`;
    case 'automation':
      return `A thread started by an automation cannot ${action}.`;
    case 'agent-spawn':
      return `A thread another agent started cannot ${action}; ask your owner to.`;
    default:
      return null;
  }
}

/**
 * Why the parent thread may not start a thread in another project (or a sandbox
 * thread, `action`), or null.
 * Pure: the facts come from the stored rows.
 */
export function spawnThreadAccess(
  thread: SpawnParentThread | null,
  facts: { runnerOwnerId: string | null; sandboxRunner: boolean; steerShared: boolean },
  action: SpawnAction = OTHER_PROJECTS,
): string | null {
  if (!thread || !facts.runnerOwnerId || thread.userId !== facts.runnerOwnerId) {
    return 'Thread not found.';
  }
  if (facts.sandboxRunner || thread.runtime === 'sandbox') {
    return `A sandbox thread cannot ${action}.`;
  }
  if (thread.readOnly) return 'A read-only thread cannot start threads.';
  for (const source of [thread.source, ...thread.lineage.sources]) {
    const bySource = sourceRefusal(source, action);
    if (bySource) return bySource;
  }
  if (!thread.lineage.complete) {
    return `This thread cannot ${action}: ${LINEAGE_UNKNOWN}.`;
  }
  if (facts.steerShared) {
    return `This thread is shared for steering, so its agent cannot ${action}.`;
  }
  return null;
}

/**
 * The project `ref` names among `projects`: the one with that id, else the one
 * with that name (case-insensitive). Several with the name is an error that
 * lists their ids; none lists what the owner has.
 */
export function resolveSpawnProject(
  ref: string,
  projects: readonly SpawnProject[],
): Result<SpawnProject, SpawnThreadError> {
  const wanted = ref.trim();
  if (!wanted) return err({ kind: 'invalid', message: 'Name the project to start the thread in.' });
  const byId = projects.find((p) => p.id === wanted);
  if (byId) return ok(byId);
  const lower = wanted.toLowerCase();
  const byName = projects.filter((p) => p.name.trim().toLowerCase() === lower);
  if (byName.length === 1) return ok(byName[0]);
  const list = (items: readonly SpawnProject[]) =>
    items.map((p) => `"${p.name}" (${p.id})`).join(', ');
  if (byName.length > 1) {
    return err({
      kind: 'invalid',
      message: `Several projects are named "${wanted}": ${list(byName)}. Pass the project id.`,
    });
  }
  return err({
    kind: 'not-found',
    message: projects.length
      ? `No project "${wanted}". Your projects: ${list(projects)}.`
      : `No project "${wanted}".`,
  });
}

export interface AgentSpawnThreadDeps {
  loadParent(threadId: string): Promise<SpawnParentThread | null>;
  isSteerShared(threadId: string): Promise<boolean>;
  sandboxThreadOfRunner(runnerId: string): Promise<string | null>;
  /** The projects the owner owns or is a member of. */
  ownerProjects(userId: string): Promise<SpawnProject[]>;
  /** Why the owner may not start a thread in the project, or null. */
  projectRefusal(userId: string, projectId: string): Promise<string | null>;
  canRunnerAccessProject(runnerId: string, projectId: string): Promise<boolean>;
  /**
   * How many threads agents of `userId` started in another project than their
   * parent's since `sinceIso`.
   */
  crossProjectSpawnsSince(userId: string, sinceIso: string): Promise<number>;
  now(): Date;
  /** Store which thread started a child this service launched. */
  recordParent(childId: string, parentThreadId: string): Promise<void>;
  /** Tell an orchestrator's crew of its new thread. */
  noteChild(parentThreadId: string, childId: string): Promise<void>;
  /** The models the owner lets agents choose (`getAgentThreadModels`); null: the default list. */
  threadModels(userId: string): Promise<AgentThreadModel[] | null>;
  launch(input: StartThreadInput): ReturnType<typeof startThreadOnRunner>;
  /** The project's name and agent defaults, or null when it does not exist. */
  projectDefaults(projectId: string): Promise<SpawnProjectDefaults | null>;
  /** Ask the owner to approve the start; the request's id, or why it cannot be asked. */
  requestApproval(ask: SpawnAsk): Promise<Result<string, string>>;
  /** How many sandbox threads agents of `userId` started since `sinceIso`. */
  sandboxSpawnsSince(userId: string, sinceIso: string): Promise<number>;
  /** Create the thread and start its sandbox; the new thread's id. */
  launchSandbox(input: SandboxSpawnInput): Promise<Result<string, string>>;
}

/** Threads an owner's agents may start in other projects per hour. */
export const SPAWN_THREAD_MAX_PER_HOUR = 20;
/** Sandbox threads an owner's agents may start per hour: each one is a paid machine. */
export const SPAWN_SANDBOX_MAX_PER_HOUR = 10;
const HOUR_MS = 60 * 60 * 1000;

/** The mode asked for; none named is the default of a thread with the parent's policy. */
function spawnMode(mode: string, parentPolicy: ToolPolicyId): Result<SpawnMode, SpawnThreadError> {
  const value = mode.trim() || defaultSpawnMode(parentPolicy);
  if (value === 'local' || value === 'worktree' || value === 'sandbox') return ok(value);
  return err({ kind: 'invalid', message: 'mode must be "local", "worktree" or "sandbox".' });
}

/**
 * Why a sandbox thread cannot start with this prompt, or null. Its first
 * message reaches the runner as the owner's, where `!cmd` is a shell command:
 * a prompt nobody typed never reaches a shell (openspec agent-tool-policy).
 */
function sandboxPromptProblem(prompt: string): string | null {
  return prompt.trimStart().startsWith('!')
    ? 'The prompt of a sandbox thread cannot start with "!". Write it as an instruction.'
    : null;
}

/**
 * The agent settings of a sandbox thread. Sandboxes run Claude only, so the
 * project's model counts only when the project uses Claude.
 */
function sandboxAgentSettings(
  choice: OfferedThreadModel | null,
  defaults: SpawnProjectDefaults,
  parentMode: string | null,
): Result<Omit<SandboxSpawnInput['body'], 'projectId' | 'title' | 'prompt'>, SpawnThreadError> {
  if (choice && choice.provider !== 'claude') {
    return err({ kind: 'invalid', message: `Sandboxes run only Claude, not "${choice.key}".` });
  }
  const projectModel = (defaults.provider || DEFAULT_PROVIDER) === 'claude' ? defaults.model : null;
  return ok({
    provider: 'claude',
    model: choice?.model || projectModel || getDefaultModel('claude'),
    effort: choice?.effort,
    permissionMode: spawnedPermissionMode(defaults.permissionMode, parentMode),
  });
}

export function createAgentSpawnThread(deps: AgentSpawnThreadDeps) {
  /** Sandbox spawns being decided or started, per owner: they are not stored yet. */
  const sandboxesStarting = new Map<string, number>();

  /** Run `start` unless the owner's agents reached the hourly sandbox limit. */
  async function withinSandboxLimit(
    ownerId: string,
    start: () => Promise<Result<SpawnedThread, SpawnThreadError>>,
  ): Promise<Result<SpawnedThread, SpawnThreadError>> {
    // Counted before the first await, so calls made together see each other.
    const add = (delta: number) => {
      const next = (sandboxesStarting.get(ownerId) ?? 0) + delta;
      if (next > 0) sandboxesStarting.set(ownerId, next);
      else sandboxesStarting.delete(ownerId);
      return next;
    };
    const starting = add(1);
    try {
      const since = new Date(deps.now().getTime() - HOUR_MS).toISOString();
      if ((await deps.sandboxSpawnsSince(ownerId, since)) + starting > SPAWN_SANDBOX_MAX_PER_HOUR) {
        return err({
          kind: 'refused',
          message:
            `Your agents may start ${SPAWN_SANDBOX_MAX_PER_HOUR} sandbox threads per hour; ` +
            'wait or ask your owner to start this one.',
        });
      }
      return await start();
    } finally {
      add(-1);
    }
  }

  /** The project to start in: the one named, else (sandbox only) the parent's. */
  async function targetProject(
    parent: SpawnParentThread,
    request: SpawnOrder,
  ): Promise<Result<SpawnProject, SpawnThreadError>> {
    if (request.project.trim()) {
      return resolveSpawnProject(request.project, await deps.ownerProjects(parent.userId));
    }
    const own = parent.projectId ? await deps.projectDefaults(parent.projectId) : null;
    if (parent.projectId && own) return ok({ id: parent.projectId, name: own.name });
    return err({
      kind: 'invalid',
      message: 'This thread has no project; name the project to start the sandbox thread in.',
    });
  }

  /**
   * Null when the order may start now. The runner that asks does not serve the
   * project: the owner is asked to approve it, and nothing starts.
   */
  async function approvalNeeded(
    parent: SpawnParentThread,
    order: SpawnOrder,
    project: SpawnProject,
    mode: SpawnMode,
  ): Promise<SpawnThreadError | null> {
    if (order.askingRunnerId === null) return null;
    if (await deps.canRunnerAccessProject(order.askingRunnerId, project.id)) return null;
    const asked = await deps.requestApproval({
      threadId: parent.id,
      ownerId: parent.userId,
      projectId: project.id,
      title: order.title.trim(),
      prompt: order.prompt,
      mode,
      model: order.model.trim(),
    });
    if (asked.isErr()) return { kind: 'refused', message: asked.error };
    // The card reads the id from its own line, also on a runner that does not
    // know this answer and prints it as an error.
    return {
      kind: 'needs-approval',
      message:
        `Project "${project.name}" is on another of the user's runners, so the user was asked ` +
        'to approve this thread on a card here. Nothing has started yet.\n' +
        `thread_request: ${asked.value}\n` +
        'End your turn if you cannot go on without it: you get a message when the user ' +
        'answers. Do not ask again, and do not give the user the prompt to paste.',
    };
  }

  async function spawnSandbox(
    parent: SpawnParentThread,
    request: SpawnOrder,
    choice: OfferedThreadModel | null,
  ): Promise<Result<SpawnedThread, SpawnThreadError>> {
    const problem = sandboxPromptProblem(request.prompt);
    if (problem) return err({ kind: 'invalid', message: problem });
    const target = await targetProject(parent, request);
    if (target.isErr()) return err(target.error);
    const project = target.value;
    const refused = await deps.projectRefusal(parent.userId, project.id);
    if (refused) return err({ kind: 'refused', message: refused });
    const defaults = await deps.projectDefaults(project.id);
    if (!defaults) return err({ kind: 'not-found', message: 'Project not found.' });
    const settings = sandboxAgentSettings(choice, defaults, parent.permissionMode);
    if (settings.isErr()) return err(settings.error);
    const waits = await approvalNeeded(parent, request, project, 'sandbox');
    if (waits) return err(waits);

    const started = await deps.launchSandbox({
      userId: parent.userId,
      parentThreadId: parent.id,
      body: {
        projectId: project.id,
        title: request.title.trim().slice(0, 200) || undefined,
        prompt: request.prompt,
        ...settings.value,
      },
    });
    if (started.isErr()) return err({ kind: 'runner', message: started.error });
    const threadId = started.value;
    recordSpawn('An agent started a sandbox thread', {
      parentThreadId: parent.id,
      fromProjectId: parent.projectId,
      threadId,
      projectId: project.id,
      runnerId: 'sandbox',
      ownerId: parent.userId,
    });
    return ok({
      threadId,
      projectId: project.id,
      projectName: project.name,
      mode: 'sandbox',
    });
  }

  /** The refusal of an owner whose agents reached the hourly limit, or null. */
  async function crossProjectLimit(ownerId: string): Promise<SpawnThreadError | null> {
    const since = new Date(deps.now().getTime() - HOUR_MS).toISOString();
    if ((await deps.crossProjectSpawnsSince(ownerId, since)) < SPAWN_THREAD_MAX_PER_HOUR) {
      return null;
    }
    return {
      kind: 'refused',
      message:
        `Your agents started ${SPAWN_THREAD_MAX_PER_HOUR} threads in other projects in ` +
        'the last hour; wait or ask your owner to start this one.',
    };
  }

  async function spawnOnRunner(
    parent: SpawnParentThread,
    request: SpawnOrder,
    mode: 'local' | 'worktree',
    choice: OfferedThreadModel | null,
  ): Promise<Result<SpawnedThread, SpawnThreadError>> {
    const ownerId = parent.userId;
    const limited = await crossProjectLimit(ownerId);
    if (limited) return err(limited);

    const resolved = resolveSpawnProject(request.project, await deps.ownerProjects(ownerId));
    if (resolved.isErr()) return err(resolved.error);
    const project = resolved.value;

    const refused = await deps.projectRefusal(ownerId, project.id);
    if (refused) return err({ kind: 'refused', message: refused });

    const defaults = await deps.projectDefaults(project.id);
    if (!defaults) return err({ kind: 'not-found', message: 'Project not found.' });
    const waits = await approvalNeeded(parent, request, project, mode);
    if (waits) return err(waits);

    const started = await deps.launch({
      userId: ownerId,
      body: {
        projectId: project.id,
        title: request.title.trim() || undefined,
        prompt: request.prompt,
        mode,
        provider: choice?.provider,
        model: choice?.model,
        effort: choice?.effort,
        permissionMode: spawnedPermissionMode(defaults.permissionMode, parent.permissionMode),
        source: 'agent-spawn',
        parentThreadId: parent.id,
      },
    });
    if (started.isErr()) {
      return err({ kind: 'runner', message: started.error.message });
    }
    const childId = started.value.threadId;
    if (!childId) return err({ kind: 'runner', message: 'The runner did not return the thread.' });
    await deps.recordParent(childId, parent.id);

    recordSpawn('An agent started a thread in another project', {
      parentThreadId: parent.id,
      fromProjectId: parent.projectId,
      threadId: childId,
      projectId: project.id,
      runnerId: started.value.runnerId,
      ownerId,
    });
    return ok({
      threadId: childId,
      projectId: project.id,
      projectName: project.name,
      mode,
    });
  }

  /** The parent thread, when it may start what the request asks for. */
  async function allowedParent(
    request: SpawnThreadRequest,
    action: SpawnAction,
  ): Promise<Result<SpawnParentThread, SpawnThreadError>> {
    const parent = await deps.loadParent(request.threadId);
    const [boundThread, steerShared] = await Promise.all([
      deps.sandboxThreadOfRunner(request.runnerId),
      parent ? deps.isSteerShared(parent.id) : Promise.resolve(false),
    ]);
    const denied = spawnThreadAccess(
      parent,
      { runnerOwnerId: request.runnerOwnerId, sandboxRunner: boundThread !== null, steerShared },
      action,
    );
    if (denied || !parent) return err({ kind: 'refused', message: denied ?? 'Thread not found.' });
    return ok(parent);
  }

  async function start(parent: SpawnParentThread, order: SpawnOrder, mode: SpawnMode) {
    const models = await deps.threadModels(parent.userId);
    const choice = chosenThreadModel(order.model.trim(), models);
    if (choice.isErr())
      return err<never, SpawnThreadError>({ kind: 'invalid', message: choice.error });
    const started =
      mode === 'sandbox'
        ? await withinSandboxLimit(parent.userId, () => spawnSandbox(parent, order, choice.value))
        : await spawnOnRunner(parent, order, mode, choice.value);
    if (started.isOk()) await deps.noteChild(parent.id, started.value.threadId);
    return started;
  }

  /**
   * Start what the owner approved on the request's card. What the asking
   * thread, the owner and the limits allow is decided again, from the rows as
   * they are now; only the asking runner's scope is not.
   */
  async function startApproved(ask: SpawnAsk): Promise<Result<string, string>> {
    const parent = await deps.loadParent(ask.threadId);
    const steerShared = parent ? await deps.isSteerShared(parent.id) : false;
    const denied = spawnThreadAccess(
      parent,
      { runnerOwnerId: ask.ownerId, sandboxRunner: false, steerShared },
      ask.mode === 'sandbox' ? SANDBOXES : OTHER_PROJECTS,
    );
    if (denied || !parent) return err(denied ?? 'Thread not found.');
    const order = { ...ask, project: ask.projectId, askingRunnerId: null };
    return (await start(parent, order, ask.mode))
      .map((spawned) => spawned.threadId)
      .mapErr((error) => error.message);
  }

  async function spawn(
    request: SpawnThreadRequest,
  ): Promise<Result<SpawnedThread, SpawnThreadError>> {
    const sandbox = request.mode.trim() === 'sandbox';
    const allowed = await allowedParent(request, sandbox ? SANDBOXES : OTHER_PROJECTS);
    if (allowed.isErr()) return err(allowed.error);
    const parent = allowed.value;
    if (!request.prompt.trim()) {
      return err({ kind: 'invalid', message: 'The new thread needs a prompt.' });
    }
    const mode = spawnMode(request.mode, parent.toolPolicy);
    if (mode.isErr()) return err(mode.error);
    return start(parent, { ...request, askingRunnerId: request.runnerId }, mode.value);
  }

  return { spawn, startApproved };
}

/** The audit record and log line of a started thread. */
function recordSpawn(
  detail: string,
  {
    ownerId,
    ...meta
  }: {
    ownerId: string;
    parentThreadId: string;
    fromProjectId: string | null;
    threadId: string;
    projectId: string;
    runnerId: string;
  },
): void {
  audit({ action: 'agent.thread_spawned', actorId: ownerId, detail, meta });
  log.info(detail, { namespace: 'agent-spawn-thread', ...meta });
}

async function loadParent(threadId: string): Promise<SpawnParentThread | null> {
  const [row] = await db
    .select({
      id: threads.id,
      userId: threads.userId,
      projectId: threads.projectId,
      readOnly: threads.readOnly,
      runtime: threads.runtime,
      source: threads.source,
      toolPolicy: threads.toolPolicy,
      permissionMode: threads.permissionMode,
    })
    .from(threads)
    .where(eq(threads.id, threadId));
  if (!row) return null;
  return {
    id: row.id,
    userId: row.userId,
    projectId: row.projectId ?? null,
    readOnly: row.readOnly === 1,
    runtime: row.runtime,
    source: row.source,
    toolPolicy: storedToolPolicyId(row.toolPolicy),
    permissionMode: row.permissionMode ?? null,
    lineage: await threadLineage(row.id),
  };
}

/**
 * Name the parent of a child this server launched. The runner that created the
 * row may not serve the parent's project, so what it says about the parent is
 * not stored (`data:create_thread`).
 */
async function recordParent(childId: string, parentThreadId: string): Promise<void> {
  await db
    .update(threads)
    .set({ parentThreadId, source: 'agent-spawn' })
    .where(eq(threads.id, childId));
}

async function crossProjectSpawnsSince(userId: string, sinceIso: string): Promise<number> {
  const children = await db
    .select({ projectId: threads.projectId, parentThreadId: threads.parentThreadId })
    .from(threads)
    .where(
      and(
        eq(threads.userId, userId),
        eq(threads.source, 'agent-spawn'),
        gte(threads.createdAt, sinceIso),
        isNotNull(threads.parentThreadId),
      ),
    );
  const parentIds = [
    ...new Set(children.flatMap((c) => (c.parentThreadId ? [c.parentThreadId] : []))),
  ];
  if (parentIds.length === 0) return 0;
  const parents = await db
    .select({ id: threads.id, projectId: threads.projectId })
    .from(threads)
    .where(inArray(threads.id, parentIds));
  const parentProject = new Map(parents.map((p) => [p.id, p.projectId ?? null]));
  return children.filter(
    (c) => c.parentThreadId && parentProject.get(c.parentThreadId) !== (c.projectId ?? null),
  ).length;
}

async function ownerProjects(userId: string): Promise<SpawnProject[]> {
  const [owned, member] = await Promise.all([listProjects(userId), listMemberProjects(userId)]);
  const seen = new Map<string, SpawnProject>();
  for (const p of [...owned, ...member]) {
    if (!seen.has(p.id)) seen.set(p.id, { id: p.id, name: p.name });
  }
  return [...seen.values()];
}

async function projectRefusal(userId: string, projectId: string): Promise<string | null> {
  const refused = await decideProjectAccess(
    projectRole,
    'steer',
    projectId,
    userId,
    'You cannot start threads in this project.',
  );
  return refused ? refused.message : null;
}

async function projectDefaults(projectId: string): Promise<SpawnProjectDefaults | null> {
  const project = await getProject(projectId);
  if (!project) return null;
  return {
    name: project.name,
    provider: project.defaultProvider ?? null,
    model: project.defaultModel ?? null,
    permissionMode: project.defaultPermissionMode ?? null,
  };
}

async function sandboxSpawnsSince(userId: string, sinceIso: string): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(threads)
    .where(
      and(
        eq(threads.userId, userId),
        eq(threads.source, 'agent-spawn'),
        eq(threads.runtime, 'sandbox'),
        gte(threads.createdAt, sinceIso),
      ),
    );
  return Number(row?.total ?? 0);
}

interface SpawnHost {
  ports: RunnerPorts;
  browserEvents: { toUser(userId: string, event: BrowserEvent): void };
}

let host: SpawnHost | null = null;

const NO_RUNNER_CONNECTION = 'No runner connection is available yet.';

/** Give the spawn its runner transport, at server start. Until then it is refused. */
export function configureAgentSpawnThread(deps: SpawnHost): void {
  host = deps;
}

/**
 * Start a sandbox thread through the launcher of `POST /api/threads`, and tell
 * the owner's browsers: no runner created the row, so none announces it.
 */
async function launchSandbox(input: SandboxSpawnInput): Promise<Result<string, string>> {
  if (!host) return err(NO_RUNNER_CONNECTION);
  const { ports, browserEvents } = host;
  const threadId = nanoid();
  const payload: CreationPayload = { ...input.body, id: threadId };
  const created = await sandboxThreadLauncherFor({
    runnerRequests: ports.requests,
    runnerPresence: ports.presence,
    browserEvents,
  }).create(input.userId, payload, { parentThreadId: input.parentThreadId });
  if (created.isErr()) return err(created.error.message);
  browserEvents.toUser(input.userId, {
    type: 'thread:created',
    threadId,
    data: {
      projectId: input.body.projectId,
      title: input.body.title ?? input.body.prompt.slice(0, 80),
      source: 'agent-spawn',
    },
  });
  return ok(threadId);
}

/** The production service. */
export const { spawn: spawnThreadInProject, startApproved: startApprovedSpawn } =
  createAgentSpawnThread({
    requestApproval: async (ask) =>
      (await spawnRequests.create(ask)).mapErr((error) => error.message),
    loadParent,
    isSteerShared: lineHasSteerShare,
    recordParent,
    noteChild: noteCrewChild,
    threadModels: getAgentThreadModels,
    sandboxThreadOfRunner,
    ownerProjects,
    projectRefusal,
    canRunnerAccessProject,
    crossProjectSpawnsSince,
    projectDefaults,
    sandboxSpawnsSince,
    launchSandbox,
    now: () => new Date(),
    launch: async (input) => {
      if (!host) {
        return err({
          kind: 'runner-unavailable',
          status: 502,
          message: NO_RUNNER_CONNECTION,
        });
      }
      return startThreadOnRunner(input, host.ports);
    },
  });
