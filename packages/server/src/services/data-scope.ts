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
 * Every `data:*` type MUST have an entry in `DATA_SCOPE_RULES`; unknown types
 * are refused (fail closed). A test enumerates the handler's `case` labels so a
 * new data type cannot ship without a rule.
 */

import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '../db/index.js';
import * as schema from '../db/schema.js';
import {
  canRunnerAccessProject,
  canRunnerServeProjectless,
  sandboxThreadOfRunner,
} from './runner-scope.js';

/**
 * - `refs`: the request references threads/projects/messages/…; each one must
 *   resolve to a project the runner may access (projectless → general only).
 * - `projectless`: creates projectless state (local project, scratch) — general
 *   runners only.
 * - `user`: user-level settings/credentials every runner of the user needs to
 *   behave identically (providers, profile, permission rules…). Still checked
 *   for any explicit project/thread reference.
 * - `list`: returns a collection; allowed, but the response is filtered down to
 *   accessible projects by `filterDataResponse`.
 */
export type DataScopeRule = 'refs' | 'projectless' | 'user' | 'list';

/** Types only a sandbox runner may send, and only about its own thread (`refs`). */
const SANDBOX_ONLY_TYPES = new Set(['data:get_github_app_token']);

/** `data:*` message type → the scope rule its data is checked against. */
interface DataScopeRules {
  [type: string]: DataScopeRule;
}

/**
 * Types a sandbox runner may never send, even about its own thread: what runs
 * in a sandbox is readable and steerable by others, so it does not control the
 * owner's issue factory (factory-agent-tools).
 */
const NEVER_FROM_SANDBOX_TYPES = new Set([
  'data:factory_list_runs',
  'data:factory_control_run',
  'data:factory_request_approval',
  'data:factory_get_run',
  'data:automation_list',
  'data:automation_create',
  'data:automation_update',
  'data:automation_delete',
  'data:automation_trigger',
]);

export const DATA_SCOPE_RULES: DataScopeRules = {
  'data:insert_message': 'refs',
  'data:insert_tool_call': 'refs',
  'data:update_thread': 'refs',
  'data:create_pending_permission_request': 'refs',
  'data:resolve_pending_permission_request': 'refs',
  'data:expire_pending_permission_request': 'refs',
  'data:update_message': 'refs',
  'data:delete_messages_after': 'refs',
  'data:insert_comment': 'refs',
  'data:update_tool_call_output': 'refs',
  'data:get_thread': 'refs',
  'data:get_thread_by_external_request_id': 'refs',
  'data:get_thread_by_session_id': 'refs',
  'data:get_thread_with_messages': 'refs',
  'data:get_thread_messages': 'refs',
  'data:get_tool_call': 'refs',
  'data:find_tool_call': 'refs',
  'data:find_last_unanswered_interactive_tool_call': 'refs',
  'data:get_project': 'refs',
  'data:get_startup_command': 'refs',
  'data:list_project_threads': 'refs',
  'data:resolve_project_path': 'refs',
  'data:create_thread': 'refs',
  'data:delete_thread': 'refs',
  'data:enqueue_message': 'refs',
  'data:dequeue_message': 'refs',
  'data:peek_message': 'refs',
  'data:queue_count': 'refs',
  'data:list_queue': 'refs',
  'data:cancel_queued_message': 'refs',
  'data:update_queued_message': 'refs',
  'data:save_thread_event': 'refs',
  'data:resolve_agent_execution_profile': 'refs',
  'data:watcher_insert': 'refs',
  'data:watcher_get': 'refs',
  'data:watcher_get_live_by_thread_key': 'refs',
  'data:watcher_update': 'refs',
  'data:watcher_delete_by_thread': 'refs',
  'data:job_insert': 'refs',
  'data:job_get': 'refs',
  'data:job_update': 'refs',
  'data:job_delete_by_thread': 'refs',
  // An activity with neither a thread nor a project is projectless work
  // (see `isProjectlessWork`).
  'data:activity_start': 'refs',

  'data:create_project': 'projectless',

  'data:get_agent_template': 'user',
  'data:get_profile': 'user',
  'data:get_provider_key': 'user',
  'data:get_github_token': 'user',
  // Only a sandbox runner, for its own thread (see `assertRunnerDataScope`).
  'data:get_github_app_token': 'refs',
  // The issue factory from a thread's agent (factory-agent-tools). `refs` ties
  // the message to a thread this runner serves; the handler takes the actor and
  // the project from that thread. Never from a sandbox runner.
  'data:factory_list_runs': 'refs',
  'data:factory_control_run': 'refs',
  'data:factory_request_approval': 'refs',
  // The sender is `threadId`; the service checks the runner runs it and that the
  // target is another thread of its owner (thread-to-thread-messages).
  'data:send_to_thread': 'refs',
  'data:factory_get_run': 'refs',
  // Automations from a thread's agent (automation-agent-tools). `refs` ties
  // the message to a thread this runner serves; the handler takes the actor and
  // the project from that thread. Never from a sandbox runner.
  'data:automation_list': 'refs',
  'data:automation_create': 'refs',
  'data:automation_update': 'refs',
  'data:automation_delete': 'refs',
  'data:automation_trigger': 'refs',
  // The handler adds the owner check `refs` does not make (project-secrets).
  'data:get_project_secrets': 'refs',
  'data:get_minimax_api_key': 'user',
  'data:update_profile': 'user',
  'data:get_builtin_providers': 'user',
  'data:set_builtin_providers': 'user',
  'data:mark_and_list_stale_threads': 'user',
  'data:create_permission_rule': 'user',
  'data:find_permission_rule': 'user',
  'data:list_permission_rules': 'user',
  // Only the row's own runner can write it (compare-and-set on runner_id).
  'data:activity_update': 'user',
  // Touches only the calling runner's rows.
  'data:activity_reconcile': 'user',

  'data:list_projects': 'list',
  'data:search_threads': 'list',
  'data:watcher_list_pending': 'list',
  'data:watcher_list_due': 'list',
  'data:watcher_list_by_user': 'list',
  'data:job_list_running': 'list',
  'data:job_list_by_user': 'list',
};

// thread → owner/project never changes after creation, so it is safe to memoize.
const THREAD_CACHE_MAX = 5_000;
const threadCache = new Map<string, { projectId: string | null; userId: string }>();

async function threadInfo(
  threadId: string,
): Promise<{ projectId: string | null; userId: string } | undefined> {
  const cached = threadCache.get(threadId);
  if (cached) return cached;
  const [row] = await db
    .select({ projectId: schema.threads.projectId, userId: schema.threads.userId })
    .from(schema.threads)
    .where(eq(schema.threads.id, threadId));
  if (!row) return undefined;
  if (threadCache.size >= THREAD_CACHE_MAX) threadCache.clear();
  const info = { projectId: row.projectId ?? null, userId: row.userId };
  threadCache.set(threadId, info);
  return info;
}

/** `undefined` = thread not found; `null` = projectless (scratch). */
async function projectOfThread(threadId: string): Promise<string | null | undefined> {
  const info = await threadInfo(threadId);
  return info === undefined ? undefined : info.projectId;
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
  const boundThread = await sandboxThreadOfRunner(runnerId);
  if (boundThread) return boundThread === threadId;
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
 */
const INDIRECT_THREAD_REFS = new Map<string, IndirectThreadRef>([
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
  // Own keys only: a prototype name like `toString` must not count as a rule.
  const rule = Object.hasOwn(DATA_SCOPE_RULES, type) ? DATA_SCOPE_RULES[type] : undefined;
  if (!rule) return { ok: false, reason: `no scope rule for ${String(type)}` };

  // Projectless work (a scratch thread, a clone) is served only by general runners.
  const effectiveRule = isProjectlessWork(type, data) ? 'projectless' : rule;
  const boundThread = await sandboxThreadOfRunner(runnerId);
  if (boundThread) return sandboxDataScope(boundThread, type, effectiveRule, data);
  if (SANDBOX_ONLY_TYPES.has(type)) {
    return { ok: false, reason: `${type} is for sandbox runners only` };
  }
  if (effectiveRule === 'projectless') {
    return (await canRunnerServeProjectless(runnerId))
      ? { ok: true }
      : { ok: false, reason: `${type} is projectless work (general runners only)` };
  }
  return refsScope(runnerId, data);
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
function isProjectlessWork(type: string, data: any): boolean {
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
  type: string,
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
function touchesGithubSecret(type: string, data: any): boolean {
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

/** Drop items of other projects from collection responses (`list` rule). */
export async function filterDataResponse(runnerId: string, type: string, response: any) {
  if (DATA_SCOPE_RULES[type] !== 'list' || !response) return response;

  const boundThread = await sandboxThreadOfRunner(runnerId);
  const projectAllowed = new Map<string, boolean>();
  const allowProject = async (projectId: string | null | undefined) => {
    if (boundThread) return false;
    if (projectId === undefined) return false;
    if (projectId === null) return canRunnerServeProjectless(runnerId);
    if (!projectAllowed.has(projectId)) {
      projectAllowed.set(projectId, await canRunnerAccessProject(runnerId, projectId));
    }
    return projectAllowed.get(projectId)!;
  };
  // A row without a string thread id is dropped (an empty id is still looked up).
  const allowThread = async (threadId: string | undefined) =>
    threadId !== undefined &&
    (boundThread ? threadId === boundThread : allowProject(await projectOfThread(threadId)));

  const filterBy = async <T>(items: T[] | undefined, keep: (item: T) => Promise<boolean>) => {
    if (!Array.isArray(items)) return items;
    const out: T[] = [];
    for (const item of items) if (await keep(item)) out.push(item);
    return out;
  };

  switch (type) {
    case 'data:list_projects':
      return {
        ...response,
        projects: await filterBy(response.projects, (p: any) => allowProject(p?.id)),
      };
    case 'data:search_threads':
      return {
        ...response,
        results: await filterBy(response.results, (r: any) =>
          allowThread(threadIdOf.parse(r?.threadId)),
        ),
      };
    case 'data:watcher_list_pending':
    case 'data:watcher_list_due':
    case 'data:watcher_list_by_user':
      return {
        ...response,
        watchers: await filterBy(response.watchers, (w: any) =>
          allowThread(threadIdOf.parse(w?.threadId)),
        ),
      };
    case 'data:job_list_running':
    case 'data:job_list_by_user':
      return {
        ...response,
        jobs: await filterBy(response.jobs, (j: any) => allowThread(threadIdOf.parse(j?.threadId))),
      };
    default:
      return response;
  }
}

/** Test helper. */
export function resetDataScopeCache() {
  threadCache.clear();
}
