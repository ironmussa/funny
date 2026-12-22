/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * An agent starts a thread in ANOTHER project of its thread's owner
 * (`funny_spawn_thread` with `project`, data operation `data:spawn_thread`).
 * A spawn in the thread's own project stays on the runner
 * (`runtime/services/agent-watch-tool.ts`); this path is for the projects the
 * runner of the thread may not even serve.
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
 *   id, else by name), the owner needs `steer` on it, and the runner that asks
 *   must be in that project's scope (project-runner-binding: a dedicated
 *   runner does not start work in a project it does not serve);
 * - the thread is created through `startThreadOnRunner` (the same use case as
 *   `POST /api/threads`), on the owner's runner for that project, never
 *   another user's.
 */

import { and, eq, gte, inArray, isNotNull } from 'drizzle-orm';
import { err, ok, type Result } from 'neverthrow';

import { db } from '../db/index.js';
import { threads } from '../db/schema.js';
import { audit } from '../lib/audit.js';
import { log } from '../lib/logger.js';
import { projectRole } from '../lib/server-authorizer.js';
import { decideProjectAccess } from '../middleware/project-access.js';
import { listMemberProjects, listProjects } from './project-repository.js';
import { canRunnerAccessProject, sandboxThreadOfRunner } from './runner-scope.js';
import {
  startThreadOnRunner,
  type RunnerPorts,
  type StartThreadInput,
} from './runner-thread-launcher.js';
import {
  LINEAGE_UNKNOWN,
  lineHasSteerShare,
  threadLineage,
  type ThreadLineage,
} from './thread-lineage.js';

/** The parent thread fields the access decision reads. */
export interface SpawnParentThread {
  id: string;
  userId: string;
  projectId: string | null;
  readOnly: boolean;
  runtime: string;
  source: string;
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
  /** A project id or name, as the agent wrote it. */
  project: string;
  title: string;
  prompt: string;
  mode: string;
  model: string;
}

export interface SpawnedThread {
  threadId: string;
  projectId: string;
  projectName: string;
  mode: 'local' | 'worktree';
}

export interface SpawnThreadError {
  kind: 'refused' | 'not-found' | 'invalid' | 'runner';
  message: string;
}

/** Why a thread of this source may not start threads in other projects, or null. */
function sourceRefusal(source: string): string | null {
  switch (source) {
    case 'factory':
      return 'A thread the factory started cannot start threads in other projects.';
    case 'automation':
      return 'A thread started by an automation cannot start threads in other projects.';
    case 'agent-spawn':
      return 'A thread another agent started cannot start threads in other projects; ask your owner to.';
    default:
      return null;
  }
}

/**
 * Why the parent thread may not start a thread in another project, or null.
 * Pure: the facts come from the stored rows.
 */
export function spawnThreadAccess(
  thread: SpawnParentThread | null,
  facts: { runnerOwnerId: string | null; sandboxRunner: boolean; steerShared: boolean },
): string | null {
  if (!thread || !facts.runnerOwnerId || thread.userId !== facts.runnerOwnerId) {
    return 'Thread not found.';
  }
  if (facts.sandboxRunner || thread.runtime === 'sandbox') {
    return 'A sandbox thread cannot start threads in other projects.';
  }
  if (thread.readOnly) return 'A read-only thread cannot start threads.';
  for (const source of [thread.source, ...thread.lineage.sources]) {
    const bySource = sourceRefusal(source);
    if (bySource) return bySource;
  }
  if (!thread.lineage.complete) {
    return `This thread cannot start threads in other projects: ${LINEAGE_UNKNOWN}.`;
  }
  if (facts.steerShared) {
    return 'This thread is shared for steering, so its agent cannot start threads in other projects.';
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
  launch(input: StartThreadInput): ReturnType<typeof startThreadOnRunner>;
}

/** Threads an owner's agents may start in other projects per hour. */
export const SPAWN_THREAD_MAX_PER_HOUR = 20;
const HOUR_MS = 60 * 60 * 1000;

function normalizeMode(mode: string): Result<'local' | 'worktree', SpawnThreadError> {
  const value = mode.trim() || 'local';
  if (value === 'local' || value === 'worktree') return ok(value);
  return err({ kind: 'invalid', message: 'mode must be "local" or "worktree".' });
}

export function createAgentSpawnThread(deps: AgentSpawnThreadDeps) {
  return async function spawnThreadInProject(
    request: SpawnThreadRequest,
  ): Promise<Result<SpawnedThread, SpawnThreadError>> {
    const parent = await deps.loadParent(request.threadId);
    const [boundThread, steerShared] = await Promise.all([
      deps.sandboxThreadOfRunner(request.runnerId),
      parent ? deps.isSteerShared(parent.id) : Promise.resolve(false),
    ]);
    const denied = spawnThreadAccess(parent, {
      runnerOwnerId: request.runnerOwnerId,
      sandboxRunner: boundThread !== null,
      steerShared,
    });
    if (denied || !parent) return err({ kind: 'refused', message: denied ?? 'Thread not found.' });
    const ownerId = parent.userId;

    if (!request.prompt.trim()) {
      return err({ kind: 'invalid', message: 'The new thread needs a prompt.' });
    }
    const mode = normalizeMode(request.mode);
    if (mode.isErr()) return err(mode.error);

    const since = new Date(deps.now().getTime() - HOUR_MS).toISOString();
    if ((await deps.crossProjectSpawnsSince(ownerId, since)) >= SPAWN_THREAD_MAX_PER_HOUR) {
      return err({
        kind: 'refused',
        message:
          `Your agents started ${SPAWN_THREAD_MAX_PER_HOUR} threads in other projects in ` +
          'the last hour; wait or ask your owner to start this one.',
      });
    }

    const resolved = resolveSpawnProject(request.project, await deps.ownerProjects(ownerId));
    if (resolved.isErr()) return err(resolved.error);
    const project = resolved.value;

    const refused = await deps.projectRefusal(ownerId, project.id);
    if (refused) return err({ kind: 'refused', message: refused });
    if (!(await deps.canRunnerAccessProject(request.runnerId, project.id))) {
      return err({
        kind: 'refused',
        message:
          `Project "${project.name}" is served by another of your runners, so this ` +
          "thread cannot start work there. Start the thread from that project's runner.",
      });
    }

    const started = await deps.launch({
      userId: ownerId,
      body: {
        projectId: project.id,
        title: request.title.trim() || undefined,
        prompt: request.prompt,
        mode: mode.value,
        model: request.model.trim() || undefined,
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

    audit({
      action: 'agent.thread_spawned',
      actorId: ownerId,
      detail: 'An agent started a thread in another project',
      meta: {
        parentThreadId: parent.id,
        fromProjectId: parent.projectId,
        threadId: childId,
        projectId: project.id,
        runnerId: started.value.runnerId,
      },
    });
    log.info('agent started a thread in another project', {
      namespace: 'agent-spawn-thread',
      parentThreadId: parent.id,
      threadId: childId,
      projectId: project.id,
    });
    return ok({
      threadId: childId,
      projectId: project.id,
      projectName: project.name,
      mode: mode.value,
    });
  };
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

let ports: RunnerPorts | null = null;

/** Give the spawn its runner transport, at server start. Until then it is refused. */
export function configureAgentSpawnThread(deps: { ports: RunnerPorts }): void {
  ports = deps.ports;
}

/** The production service. */
export const spawnThreadInProject = createAgentSpawnThread({
  loadParent,
  isSteerShared: lineHasSteerShare,
  recordParent,
  sandboxThreadOfRunner,
  ownerProjects,
  projectRefusal,
  canRunnerAccessProject,
  crossProjectSpawnsSince,
  now: () => new Date(),
  launch: async (input) => {
    if (!ports) {
      return err({
        kind: 'runner-unavailable',
        status: 502,
        message: 'No runner connection is available yet.',
      });
    }
    return startThreadOnRunner(input, ports);
  },
});
