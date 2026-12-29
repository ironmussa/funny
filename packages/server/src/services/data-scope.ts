/**
 * @domain subdomain: Team Collaboration
 * @domain subdomain-type: supporting
 * @domain type: policy
 * @domain layer: application
 *
 * Project scope for the runner→server data channel (project-runner-binding).
 *
 * `assertDataOwnership` (data-ownership.ts) answers "does this runner's USER own
 * the entity?". This module answers the second question: "may THIS RUNNER touch
 * the project the entity belongs to?" — a dedicated runner must never read or
 * write another project's threads/messages/queues, even when both belong to the
 * same user.
 *
 * Every `data:*` operation declares its scope rule, and whether a sandbox
 * runner may send it, in its entry of the runner data operation catalog
 * (`@funny/shared/runner-data-operations`): an operation without a rule does
 * not compile, and a type that is not an operation is refused (fail closed).
 * What needs the database stays here, keyed by the catalog's names: the
 * indirect thread references and the filters of the `list` operations.
 */

import {
  DATA_OPERATIONS,
  isDataOperationName,
  WATCHER_JOB_OPERATIONS,
  type DataOperationName,
  type DataScopeRule,
  type ListOperationName,
} from '@funny/shared/runner-data-operations';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '../db/index.js';
import * as schema from '../db/schema.js';
import { isString } from '../lib/value-guards.js';
import {
  canRunnerAccessProject,
  canRunnerServeProjectless,
  registeredRunner,
  sandboxRunnerIdForThread,
  sandboxThreadOfRunner,
} from './runner-scope.js';

export type { DataScopeRule };

/** The names of the operations a sandbox runner is `rule` for. */
function operationsWhereSandboxIs(rule: 'only' | 'never'): ReadonlySet<DataOperationName> {
  return new Set(
    DATA_OPERATIONS.filter((operation) => operation.sandbox === rule).map(
      (operation) => operation.name,
    ),
  );
}

/** Types only a sandbox runner may send, and only about its own thread (`refs`). */
const SANDBOX_ONLY_TYPES = operationsWhereSandboxIs('only');

/**
 * Types a sandbox runner may never send, even about its own thread: what runs
 * in a sandbox is readable and steerable by others, so it does not control the
 * owner's issue factory or automations (factory-agent-tools).
 */
const NEVER_FROM_SANDBOX_TYPES = operationsWhereSandboxIs('never');

/**
 * Operations on a thread's jobs and watchers. They drive the thread where it
 * runs (a job's process and files, an agent's wake), so a sandbox thread's are
 * its sandbox runner's alone, unlike its messages, which the owner's other
 * runners may read (`funny_read_thread`, thread search). Of any other thread,
 * each one belongs to the runner that launched or armed it (`runsOnRunner`): a
 * process exists on one machine, and any other would take it for a killed one.
 */
const BACKGROUND_WORK_TYPES: ReadonlySet<DataOperationName> = new Set(
  WATCHER_JOB_OPERATIONS.map((operation) => operation.name),
);

/** `data:*` operation → the scope rule its requests are checked against. */
type DataScopeRules = { readonly [Name in DataOperationName]: DataScopeRule };

// SAFETY: one entry per catalog operation, keyed by its name, so the record has
// exactly the operation names (which are unique: the catalog refuses a duplicate).
export const DATA_SCOPE_RULES = Object.fromEntries(
  DATA_OPERATIONS.map((operation) => [operation.name, operation.scope]),
) as DataScopeRules;

interface ThreadInfo {
  projectId: string | null;
  userId: string;
  runtime: string | null;
}

// thread → owner/project/runtime never changes after creation (a runner's write
// to them is dropped, `RUNNER_IMMUTABLE_THREAD_FIELDS`), so it is safe to memoize.
const THREAD_CACHE_MAX = 5_000;
const threadCache = new Map<string, ThreadInfo>();

async function threadInfo(threadId: string): Promise<ThreadInfo | undefined> {
  const cached = threadCache.get(threadId);
  if (cached) return cached;
  const [row] = await db
    .select({
      projectId: schema.threads.projectId,
      userId: schema.threads.userId,
      runtime: schema.threads.runtime,
    })
    .from(schema.threads)
    .where(eq(schema.threads.id, threadId));
  if (!row) return undefined;
  if (threadCache.size >= THREAD_CACHE_MAX) threadCache.clear();
  const info = { projectId: row.projectId ?? null, userId: row.userId, runtime: row.runtime };
  threadCache.set(threadId, info);
  return info;
}

async function threadExists(threadId: string): Promise<boolean> {
  const rows = await db
    .select({ id: schema.threads.id })
    .from(schema.threads)
    .where(eq(schema.threads.id, threadId));
  return rows.length > 0;
}

/** `undefined` = thread not found; `null` = projectless (scratch). */
async function projectOfThread(threadId: string): Promise<string | null | undefined> {
  const info = await threadInfo(threadId);
  return info === undefined ? undefined : info.projectId;
}

/** Whether the thread runs in a sandbox: marked so, or bound to a sandbox runner. */
export async function isSandboxThread(threadId: string): Promise<boolean> {
  if ((await threadInfo(threadId))?.runtime === 'sandbox') return true;
  return (await sandboxRunnerIdForThread(threadId)) !== null;
}

/**
 * May `runnerId` (owned by `runnerUserId`) emit events / act on `threadId`?
 * Owner must match AND the thread's project must be in the runner's scope.
 */
export async function canRunnerActOnThread(
  runnerId: string,
  runnerUserId: string | null | undefined,
  threadId: string,
): Promise<boolean> {
  if (!runnerUserId) return false;
  const info = await threadInfo(threadId);
  if (!info || info.userId !== runnerUserId) return false;
  const runner = await registeredRunner(runnerId);
  if (!runner) return false;
  if (runner.boundThread) return runner.boundThread === threadId;
  return info.projectId === null
    ? canRunnerServeProjectless(runnerId)
    : canRunnerAccessProject(runnerId, info.projectId);
}

/**
 * First row's thread id, normalized so a missing row, a null id, or an empty
 * id all mean "no reference".
 */
async function firstThreadId(
  query: Promise<Array<{ threadId: string | null }>>,
): Promise<string | undefined> {
  const [row] = await query;
  return row?.threadId || undefined;
}

/** Id of the first matching thread row; `undefined` when there is none. */
async function firstRowId(query: Promise<Array<{ id: string }>>): Promise<string | undefined> {
  const [row] = await query;
  return row ? row.id : undefined;
}

/** A non-empty string from a runner's message; any other value reads as absent. */
const nonEmptyString = z.string().min(1).optional().catch(undefined);
/** A row's thread id when it is a string; any other value reads as absent. */
const threadIdOf = z.string().optional().catch(undefined);
/** What a listed job or watcher says of where it belongs. */
const workRow = z.object({ threadId: z.string(), runnerId: z.string().nullish() });
type WorkRow = z.input<typeof workRow>;

/**
 * An indirect thread reference: `key` extracts the entity id from the request
 * (`undefined` = not referenced) and `thread` resolves it to its thread id.
 */
interface IndirectThreadRef {
  key: (data: any, payload: any) => string | undefined;
  thread: (id: string) => Promise<string | undefined>;
}

const threadByExternalRequestId: IndirectThreadRef = {
  key: (data) => nonEmptyString.parse(data.externalRequestId),
  thread: (id) =>
    firstRowId(
      db
        .select({ id: schema.threads.id })
        .from(schema.threads)
        .where(eq(schema.threads.externalRequestId, id)),
    ),
};

const threadBySessionId: IndirectThreadRef = {
  key: (data) => nonEmptyString.parse(data.sessionId),
  thread: (id) =>
    firstRowId(
      db
        .select({ id: schema.threads.id })
        .from(schema.threads)
        .where(eq(schema.threads.sessionId, id)),
    ),
};

const threadByMessageId: IndirectThreadRef = {
  key: (_data, payload) => nonEmptyString.parse(payload.messageId),
  thread: (id) =>
    firstThreadId(
      db
        .select({ threadId: schema.messages.threadId })
        .from(schema.messages)
        .where(eq(schema.messages.id, id)),
    ),
};

const threadOfToolCall = (id: string) =>
  firstThreadId(
    db
      .select({ threadId: schema.messages.threadId })
      .from(schema.toolCalls)
      .innerJoin(schema.messages, eq(schema.messages.id, schema.toolCalls.messageId))
      .where(eq(schema.toolCalls.id, id)),
  );

const threadByQueuedMessageId: IndirectThreadRef = {
  key: (data) => nonEmptyString.parse(data.messageId),
  thread: (id) =>
    firstThreadId(
      db
        .select({ threadId: schema.messageQueue.threadId })
        .from(schema.messageQueue)
        .where(eq(schema.messageQueue.id, id)),
    ),
};

const threadByWatcherId: IndirectThreadRef = {
  key: (_data, payload) => nonEmptyString.parse(payload.id),
  thread: (id) =>
    firstThreadId(
      db
        .select({ threadId: schema.watchers.threadId })
        .from(schema.watchers)
        .where(eq(schema.watchers.id, id)),
    ),
};

const threadByJobId: IndirectThreadRef = {
  key: (_data, payload) => nonEmptyString.parse(payload.id),
  thread: (id) =>
    firstThreadId(
      db.select({ threadId: schema.jobs.threadId }).from(schema.jobs).where(eq(schema.jobs.id, id)),
    ),
};

const threadByPermissionRequestId: IndirectThreadRef = {
  key: (_data, payload) => nonEmptyString.parse(payload.requestId),
  thread: (id) =>
    firstThreadId(
      db
        .select({ threadId: schema.pendingPermissionRequests.threadId })
        .from(schema.pendingPermissionRequests)
        .where(eq(schema.pendingPermissionRequests.requestId, id)),
    ),
};

/**
 * Data types whose thread is referenced indirectly (through another entity).
 * A Map, not an object literal, so prototype keys (`toString`, …) never match.
 * Keyed by catalog name: a misspelled operation does not compile.
 */
const INDIRECT_THREAD_REFS = new Map<DataOperationName, IndirectThreadRef>([
  ['data:get_thread_by_external_request_id', threadByExternalRequestId],
  ['data:get_thread_by_session_id', threadBySessionId],
  ['data:update_message', threadByMessageId],
  ['data:find_tool_call', threadByMessageId],
  ['data:insert_tool_call', threadByMessageId],
  [
    'data:get_tool_call',
    { key: (data) => nonEmptyString.parse(data.toolCallId), thread: threadOfToolCall },
  ],
  [
    'data:update_tool_call_output',
    { key: (_data, payload) => nonEmptyString.parse(payload.toolCallId), thread: threadOfToolCall },
  ],
  ['data:cancel_queued_message', threadByQueuedMessageId],
  ['data:update_queued_message', threadByQueuedMessageId],
  ['data:watcher_update', threadByWatcherId],
  ['data:watcher_get', threadByWatcherId],
  ['data:job_update', threadByJobId],
  ['data:job_get', threadByJobId],
  ['data:resolve_pending_permission_request', threadByPermissionRequestId],
  ['data:expire_pending_permission_request', threadByPermissionRequestId],
]);

/** Thread ids referenced (directly or indirectly) by a data request. */
async function referencedThreadIds(data: any): Promise<string[]> {
  const payload = data?.payload ?? {};
  const ids = [
    nonEmptyString.parse(data?.threadId),
    nonEmptyString.parse(payload.threadId),
    nonEmptyString.parse(payload.row?.threadId),
    // The thread a code tour belongs to, when it is not the asking one. (A copy of
    // messages checks its own `sourceThreadId` against the fork's owner and project.)
    nonEmptyString.parse(data?.targetThreadId),
    nonEmptyString.parse(payload.targetThreadId),
  ].filter((x): x is string => !!x);

  const indirect = INDIRECT_THREAD_REFS.get(data?.type);
  const key = indirect?.key(data, payload);
  if (indirect && key) {
    const threadId = await indirect.thread(key);
    if (threadId !== undefined) ids.push(threadId);
  }
  return [...new Set(ids)];
}

export type DataScopeDecision = { ok: true } | { ok: false; reason: string };

/**
 * Every project a request touches: explicit project ids first, then the
 * projects of referenced threads. `projectless` = it references a scratch
 * thread. Threads that do not exist are skipped (the ownership check handles
 * not-found).
 */
async function referencedProjects(
  data: any,
): Promise<{ projectIds: Set<string>; projectless: boolean }> {
  const payload = data?.payload ?? {};
  const projectIds = new Set(
    [nonEmptyString.parse(data?.projectId), nonEmptyString.parse(payload.projectId)].filter(
      (x): x is string => !!x,
    ),
  );
  let projectless = false;
  for (const threadId of await referencedThreadIds(data)) {
    const projectId = await projectOfThread(threadId);
    if (projectId === undefined) continue;
    if (projectId === null) projectless = true;
    else projectIds.add(projectId);
  }
  return { projectIds, projectless };
}

/**
 * Decide whether `runnerId` may perform `data` with respect to project scope.
 * Run AFTER the user-ownership check.
 */
export async function assertRunnerDataScope(
  runnerId: string,
  data: any,
): Promise<DataScopeDecision> {
  const type = data?.type;
  // Declared operations only: a prototype name like `toString` is not one.
  if (!isString(type) || !isDataOperationName(type)) {
    return { ok: false, reason: `no scope rule for ${String(type)}` };
  }
  const rule = DATA_SCOPE_RULES[type];
  // A deleted runner keeps a stream it opened before the deletion (on another
  // instance, or until its session ends): without its row it would pass for a
  // general runner, sandbox ones included, and reach the owner's secrets.
  const runner = await registeredRunner(runnerId);
  if (!runner) {
    return { ok: false, reason: 'runner is not registered' };
  }

  // Projectless work (a scratch thread, a clone) is served only by general runners.
  const effectiveRule = isProjectlessWork(type, data) ? 'projectless' : rule;
  const { boundThread } = runner;
  if (boundThread) {
    // Asked of the store, not of a cache: nothing of the owner's outlives the thread.
    if (!(await threadExists(boundThread))) {
      return { ok: false, reason: 'the thread of this sandbox runner is gone' };
    }
    return sandboxDataScope(boundThread, type, effectiveRule, data);
  }
  if (SANDBOX_ONLY_TYPES.has(type)) {
    return { ok: false, reason: `${type} is for sandbox runners only` };
  }
  if (effectiveRule === 'projectless') {
    return (await canRunnerServeProjectless(runnerId))
      ? { ok: true }
      : { ok: false, reason: `${type} is projectless work (general runners only)` };
  }
  const inScope = await refsScope(runnerId, data);
  if (!inScope.ok || !BACKGROUND_WORK_TYPES.has(type)) return inScope;
  const background = await backgroundWorkScope(data);
  return background.ok ? workOfRunnerScope(runnerId, type, data) : background;
}

/** A job or watcher as far as it says which runner it belongs to. */
interface BackgroundWorkRow {
  runnerId?: string | null;
  threadId: string;
}

/**
 * The runner a job or a watcher belongs to. A row from before runners were
 * recorded belongs to its thread's runner; with neither, to nobody.
 */
export async function runnerOfWork(work: BackgroundWorkRow): Promise<string | null> {
  if (work.runnerId) return work.runnerId;
  const [row] = await db
    .select({ runnerId: schema.threads.runnerId })
    .from(schema.threads)
    .where(eq(schema.threads.id, work.threadId));
  return row?.runnerId ?? null;
}

/** Whether a watcher's patch arms it again, which moves it to the runner that asks. */
export function rearmsWatcher(patch: { status?: unknown; nextWakeAt?: unknown }): boolean {
  return patch.status === 'pending' && patch.nextWakeAt !== undefined;
}

/** By-id operations that act on one job or watcher, and how to read its row. */
const WORK_BY_ID = new Map<DataOperationName, typeof schema.jobs | typeof schema.watchers>([
  ['data:job_get', schema.jobs],
  ['data:job_update', schema.jobs],
  ['data:watcher_update', schema.watchers],
]);

/** A job or watcher is read and changed only by the runner it belongs to. */
async function workOfRunnerScope(
  runnerId: string,
  type: DataOperationName,
  data: any,
): Promise<DataScopeDecision> {
  const table = WORK_BY_ID.get(type);
  const id = nonEmptyString.parse(data?.payload?.id);
  if (!table || !id) return { ok: true };
  if (type === 'data:watcher_update' && rearmsWatcher(data.payload.patch ?? {}))
    return { ok: true };
  const [row] = await db
    .select({ runnerId: table.runnerId, threadId: table.threadId })
    .from(table)
    .where(eq(table.id, id));
  if (!row || (await runnerOfWork(row)) === runnerId) return { ok: true };
  return { ok: false, reason: `${id} belongs to another runner` };
}

/** A runner of the owner's never handles the jobs and watchers of a sandbox thread. */
async function backgroundWorkScope(data: any): Promise<DataScopeDecision> {
  for (const threadId of await referencedThreadIds(data)) {
    if (await isSandboxThread(threadId)) {
      return { ok: false, reason: `thread ${threadId} runs in its own sandbox` };
    }
  }
  return { ok: true };
}

/** `refs` scope: every referenced project, and any referenced scratch thread. */
async function refsScope(runnerId: string, data: any): Promise<DataScopeDecision> {
  const { projectIds, projectless } = await referencedProjects(data);
  for (const projectId of projectIds) {
    if (!(await canRunnerAccessProject(runnerId, projectId))) {
      return { ok: false, reason: `project ${projectId} outside runner scope` };
    }
  }
  if (projectless && !(await canRunnerServeProjectless(runnerId))) {
    return { ok: false, reason: 'scratch thread outside runner scope' };
  }
  return { ok: true };
}

/**
 * Work that names no project: a scratch thread being created, or an activity
 * started with neither a thread nor a project (a clone).
 */
function isProjectlessWork(type: DataOperationName, data: any): boolean {
  const projectId =
    nonEmptyString.parse(data?.payload?.projectId) ?? nonEmptyString.parse(data?.projectId);
  if (type === 'data:create_thread') return !projectId;
  if (type === 'data:activity_start')
    return !projectId && !nonEmptyString.parse(data?.payload?.threadId);
  return false;
}

/**
 * A `sandbox` runner (thread-sandboxes) acts only on its bound thread: no
 * projectless work, no other thread, and no project other than its thread's.
 */
async function sandboxDataScope(
  boundThread: string,
  type: DataOperationName,
  rule: DataScopeRule,
  data: any,
): Promise<DataScopeDecision> {
  if (touchesGithubSecret(type, data)) {
    return { ok: false, reason: `${type}: GitHub credentials never go to a sandbox runner` };
  }
  if (NEVER_FROM_SANDBOX_TYPES.has(type)) {
    return { ok: false, reason: `${type} is not available to a sandbox runner` };
  }
  if (rule === 'projectless') {
    return { ok: false, reason: `${type} is projectless work (sandbox runner)` };
  }
  if (rule !== 'refs') return { ok: true };
  if (type === 'data:create_thread') {
    return { ok: false, reason: 'sandbox runners cannot create threads' };
  }
  return sandboxRefsScope(boundThread, data);
}

/**
 * The owner's GitHub token never reaches a sandbox (sandbox-git-credential-broker).
 * The agent runs as the runner's OS user, so anything a sandbox runner receives
 * is the agent's too and, through steer sharing, a sharee's. Sandbox git goes
 * through the server's git broker instead. Overwriting the token is refused too.
 */
function touchesGithubSecret(type: DataOperationName, data: any): boolean {
  if (type === 'data:get_github_token') return true;
  if (type === 'data:get_provider_key') return data?.provider === 'github';
  if (type === 'data:update_profile') return data?.payload?.githubToken !== undefined;
  return false;
}

/** `refs` check for a sandbox runner: every referenced thread/project is its own. */
async function sandboxRefsScope(boundThread: string, data: any): Promise<DataScopeDecision> {
  const boundProject = await projectOfThread(boundThread);
  for (const threadId of await referencedThreadIds(data)) {
    if (threadId !== boundThread) {
      return { ok: false, reason: `thread ${threadId} outside sandbox runner scope` };
    }
  }
  for (const projectId of [
    nonEmptyString.parse(data?.projectId),
    nonEmptyString.parse(data?.payload?.projectId),
  ]) {
    if (projectId && projectId !== boundProject) {
      return { ok: false, reason: `project ${projectId} outside sandbox runner scope` };
    }
  }
  return { ok: true };
}

/** Which items of a collection response a runner may be given. */
interface ListAccess {
  allowProject(projectId: string | null | undefined): Promise<boolean>;
  /** A row without a string thread id is dropped (an empty id is still looked up). */
  allowThread(threadId: string | undefined): Promise<boolean>;
  /**
   * `allowThread` for a job or a watcher, which is its own runner's only: the
   * sandbox runner of a sandbox thread, else the one that launched or armed it.
   */
  allowWork(row: WorkRow): Promise<boolean>;
}

/** Returns `response` with the items of its collection the runner may not be given dropped. */
type ListFilter = (response: any, access: ListAccess) => Promise<any>;

async function filterBy<T>(items: T[] | undefined, keep: (item: T) => Promise<boolean>) {
  if (!Array.isArray(items)) return items;
  const out: T[] = [];
  for (const item of items) if (await keep(item)) out.push(item);
  return out;
}

const filterWatchers: ListFilter = async (response, { allowWork }) => ({
  ...response,
  watchers: await filterBy(response.watchers, allowWork),
});

const filterJobs: ListFilter = async (response, { allowWork }) => ({
  ...response,
  jobs: await filterBy(response.jobs, allowWork),
});

/**
 * How each `list` operation's answer is cut down to the runner's projects. One
 * filter per operation the catalog declares with `scope: 'list'`: a new list
 * operation without a filter does not compile, so it cannot be served unfiltered.
 */
const LIST_FILTERS = {
  'data:list_projects': async (response, { allowProject }) => ({
    ...response,
    projects: await filterBy(response.projects, (p: any) => allowProject(p?.id)),
  }),
  'data:search_threads': async (response, { allowThread }) => ({
    ...response,
    results: await filterBy(response.results, (r: any) =>
      allowThread(threadIdOf.parse(r?.threadId)),
    ),
  }),
  'data:watcher_list_pending': filterWatchers,
  'data:watcher_list_due': filterWatchers,
  'data:watcher_list_by_user': filterWatchers,
  'data:job_list_running': filterJobs,
  'data:job_list_by_user': filterJobs,
} satisfies { readonly [Name in ListOperationName]: ListFilter };

function isListOperation(type: string): type is ListOperationName {
  return Object.hasOwn(LIST_FILTERS, type);
}

/** Drop items of other projects from collection responses (`list` rule). */
export async function filterDataResponse(runnerId: string, type: string, response: any) {
  if (!isListOperation(type) || !response) return response;

  const boundThread = await sandboxThreadOfRunner(runnerId);
  const projectAllowed = new Map<string, boolean>();
  const allowProject = async (projectId: string | null | undefined) => {
    if (projectId === undefined) return false;
    // A sandbox runner sees its thread's project and no other: its routes check
    // the paths they are asked for (files, search, skills) against this list.
    if (boundThread)
      return projectId !== null && projectId === (await projectOfThread(boundThread));
    if (projectId === null) return canRunnerServeProjectless(runnerId);
    if (!projectAllowed.has(projectId)) {
      projectAllowed.set(projectId, await canRunnerAccessProject(runnerId, projectId));
    }
    return projectAllowed.get(projectId)!;
  };
  const allowThread = async (threadId: string | undefined) =>
    threadId !== undefined &&
    (boundThread ? threadId === boundThread : allowProject(await projectOfThread(threadId)));
  const allowWork = async (row: WorkRow) => {
    const work = workRow.safeParse(row);
    if (!work.success || !(await allowThread(work.data.threadId))) return false;
    if (boundThread !== null) return true;
    if (await isSandboxThread(work.data.threadId)) return false;
    return (await runnerOfWork(work.data)) === runnerId;
  };

  return LIST_FILTERS[type](response, { allowProject, allowThread, allowWork });
}

/** Test helper. */
export function resetDataScopeCache() {
  threadCache.clear();
}
