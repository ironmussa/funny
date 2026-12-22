/**
 * @domain subdomain: Team Collaboration
 * @domain subdomain-type: supporting
 * @domain type: policy
 * @domain layer: application
 *
 * Tenant-ownership checks for runner → server data messages.
 *
 * This is the tenant-isolation boundary for the data plane: without it, any
 * compromised or misconfigured runner can read another user's GitHub token,
 * delete someone else's thread, etc. (see SECURITY_AUDIT C3).
 *
 * The guard is an ordered pipeline of steps. Each step returns a denial (stop)
 * or `null` (continue). The order is part of the contract: it decides which
 * reason is reported when several checks would fail.
 */

import type { DataOperationName } from '@funny/shared/runner-data-operations';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { db, dbGet } from '../db/index.js';
import * as schema from '../db/schema.js';
import { projectRole } from '../lib/server-authorizer.js';
import { isString } from '../lib/value-guards.js';
import { decideProjectAccess } from '../middleware/project-access.js';
import * as projectRepo from './project-repository.js';

type Denial = { ok: false; reason: string };
type OwnershipResult = { ok: true } | Denial;

interface OwnershipContext {
  /** DB-recorded owner of the runner sending the message. */
  userId: string;
  data: any;
  payload: any;
}

type OwnershipStep = (ctx: OwnershipContext) => Promise<Denial | null> | Denial | null;

type UserRow = { userId: string };
type ThreadRefRow = { threadId: string };

const OK: OwnershipResult = { ok: true };
const deny = (reason: string): Denial => ({ ok: false, reason });

/** A non-empty string from a runner's message; any other value reads as absent. */
const nonEmptyString = z.string().min(1).optional().catch(undefined);

// ── Row lookups ─────────────────────────────────────────────────
//
// Every data message re-checks ownership, so the same few rows are read for
// each event of a running thread. Cache only facts that never change once a
// row exists: a thread's owner (the runner cannot write it, see
// data-message-handlers), a message's thread and a tool call's message. Only
// found rows are cached, so a row created later is never shadowed by a miss;
// project ownership and membership can change and are always read fresh.

const OWNERSHIP_CACHE_TTL_MS = 5 * 60_000;
const OWNERSHIP_CACHE_MAX = 10_000;

function createFactCache<V>() {
  const entries = new Map<string, { value: V; expiresAt: number }>();
  return {
    async get(key: string, load: () => Promise<V | undefined>): Promise<V | undefined> {
      const hit = entries.get(key);
      if (hit && hit.expiresAt > Date.now()) return hit.value;
      const value = await load();
      if (value !== undefined) {
        if (entries.size >= OWNERSHIP_CACHE_MAX) entries.clear();
        entries.set(key, { value, expiresAt: Date.now() + OWNERSHIP_CACHE_TTL_MS });
      }
      return value;
    },
    delete: (key: string) => entries.delete(key),
    clear: () => entries.clear(),
  };
}

const threadOwners = createFactCache<UserRow>();
const messageThreads = createFactCache<ThreadRefRow>();
const toolCallMessages = createFactCache<{ messageId: string }>();

/** Drop a deleted thread so a later request about it reads "not found" again. */
export function forgetThreadOwnership(threadId: string): void {
  threadOwners.delete(threadId);
}

/** Test-only: drop every cached ownership fact. */
export function resetDataOwnershipCache(): void {
  threadOwners.clear();
  messageThreads.clear();
  toolCallMessages.clear();
}

async function findThread(threadId: string): Promise<UserRow | undefined> {
  return threadOwners.get(
    threadId,
    async () =>
      await dbGet<UserRow>(
        db
          .select({ userId: schema.threads.userId })
          .from(schema.threads)
          .where(eq(schema.threads.id, threadId)),
      ),
  );
}

async function findMessage(messageId: string): Promise<ThreadRefRow | undefined> {
  return messageThreads.get(
    messageId,
    async () =>
      await dbGet<ThreadRefRow>(
        db
          .select({ threadId: schema.messages.threadId })
          .from(schema.messages)
          .where(eq(schema.messages.id, messageId)),
      ),
  );
}

async function findToolCallMessage(toolCallId: string): Promise<{ messageId: string } | undefined> {
  return toolCallMessages.get(
    toolCallId,
    async () =>
      await dbGet<{ messageId: string }>(
        db
          .select({ messageId: schema.toolCalls.messageId })
          .from(schema.toolCalls)
          .where(eq(schema.toolCalls.id, toolCallId)),
      ),
  );
}

const isOwnedBy = (row: UserRow | undefined, userId: string): boolean =>
  !!row && row.userId === userId;

// ── Generic steps (apply to every non-neutral type) ─────────────

// The per-type checks below are keyed by the names of the runner data operation
// catalog (`@funny/shared/runner-data-operations`): a misspelled one does not compile.
const CREATE_THREAD: DataOperationName = 'data:create_thread';

/** Explicit userId on the request (or on create_thread's payload). */
function checkExplicitUserId({ userId, data, payload }: OwnershipContext): Denial | null {
  const candidate =
    nonEmptyString.parse(data?.userId) ??
    (data?.type === CREATE_THREAD && isString(payload?.userId) ? payload.userId : undefined);
  return candidate && candidate !== userId
    ? deny(`userId ${candidate} !== runner ${userId}`)
    : null;
}

/** Watcher/job inserts: the payload carries the full row to persist. */
const ROW_INSERT_TYPES = new Set<DataOperationName>(['data:watcher_insert', 'data:job_insert']);

/** Data types whose payload MUST name the thread they act on. */
const THREAD_REQUIRED_TYPES = new Set<DataOperationName>([
  'data:watcher_insert',
  'data:watcher_get_live_by_thread_key',
  'data:watcher_delete_by_thread',
  'data:job_insert',
  'data:job_delete_by_thread',
]);

/**
 * Structural checks for watcher/job requests: thread-keyed ops must name a
 * thread, and inserts must carry a row whose threadId is exactly the request's
 * (owner-checked) thread. The row's `userId` is NOT trusted — the handler
 * overwrites it with the runner's owner.
 */
function checkRowRefs({ data, payload }: OwnershipContext): Denial | null {
  const type = data?.type;
  if (!THREAD_REQUIRED_TYPES.has(type)) return null;
  if (!isString(payload?.threadId) || !payload.threadId) {
    return deny(`${type} requires payload.threadId`);
  }
  if (ROW_INSERT_TYPES.has(type) && payload.row?.threadId !== payload.threadId) {
    return deny(`${type} row.threadId does not match payload.threadId`);
  }
  return null;
}

/**
 * Check EVERY thread id the request references (top-level, payload, and an
 * inserted row) — a forged request must not pass by pointing one field at its
 * own thread and another at a victim's.
 */
async function checkThread({ userId, data, payload }: OwnershipContext): Promise<Denial | null> {
  const threadIds = new Set(
    [data?.threadId, payload?.threadId, payload?.row?.threadId].flatMap((v) => {
      const s = nonEmptyString.parse(v);
      return s !== undefined ? [s] : [];
    }),
  );
  for (const threadId of threadIds) {
    const row = await findThread(threadId);
    if (!row) return deny(`thread ${threadId} not found`);
    if (row.userId !== userId) return deny(`thread ${threadId} owned by ${row.userId}`);
  }
  return null;
}

/** Operations that start work in the project they name; every other one only reads it. */
const STEER_PROJECT_TYPES = new Set<DataOperationName>([CREATE_THREAD]);

/**
 * The runner's user must hold the capability the operation needs on the project
 * it names, decided like a request from their browser (`decideProjectAccess`):
 * a membership row alone proves nothing, since a viewer has one too.
 */
async function checkProject({ userId, data, payload }: OwnershipContext): Promise<Denial | null> {
  const projectId =
    nonEmptyString.parse(data?.projectId) ?? nonEmptyString.parse(payload?.projectId);
  if (!projectId) return null;
  const p = await projectRepo.getProject(projectId);
  if (!p) return deny(`project ${projectId} not found`);
  if (p.userId === userId) return null;
  const capability = STEER_PROJECT_TYPES.has(data?.type) ? 'steer' : 'view';
  const refused = await decideProjectAccess(projectRole, capability, projectId, userId);
  if (!refused) return null;
  return deny(
    refused.status === 404
      ? `project ${projectId} owned by ${p.userId}`
      : `project ${projectId} needs ${capability}`,
  );
}

// ── Type-specific steps ─────────────────────────────────────────

async function checkThreadByExternalRequestId({
  userId,
  data,
}: OwnershipContext): Promise<Denial | null> {
  if (!isString(data?.externalRequestId)) return null;
  const row = await dbGet<UserRow>(
    db
      .select({ userId: schema.threads.userId })
      .from(schema.threads)
      .where(eq(schema.threads.externalRequestId, data.externalRequestId)),
  );
  return row && row.userId !== userId
    ? deny(`external request ${data.externalRequestId} owned by ${row.userId}`)
    : null;
}

async function checkThreadBySessionId({ userId, data }: OwnershipContext): Promise<Denial | null> {
  if (!isString(data?.sessionId)) return null;
  const row = await dbGet<UserRow>(
    db
      .select({ userId: schema.threads.userId })
      .from(schema.threads)
      .where(eq(schema.threads.sessionId, data.sessionId)),
  );
  return row && row.userId !== userId
    ? deny(`session ${data.sessionId} owned by ${row.userId}`)
    : null;
}

/** Tool-call parent message (message → thread → user); a missing message passes. */
async function checkToolCallParentMessage({
  userId,
  payload,
}: OwnershipContext): Promise<Denial | null> {
  const messageId = nonEmptyString.parse(payload?.messageId);
  if (!messageId) return null;
  const m = await findMessage(messageId);
  if (!m) return null;
  return isOwnedBy(await findThread(m.threadId), userId)
    ? null
    : deny(`message ${messageId} cross-tenant`);
}

/** update_message (message → thread → user); a missing message is refused. */
async function checkUpdateMessage({ userId, payload }: OwnershipContext): Promise<Denial | null> {
  if (!isString(payload?.messageId)) return null;
  const messageId: string = payload.messageId;
  const m = await findMessage(messageId);
  if (!m) return deny(`message ${messageId} not found`);
  return isOwnedBy(await findThread(m.threadId), userId)
    ? null
    : deny(`message ${messageId} cross-tenant`);
}

/** Tool call ownership (toolCall → message → thread → user). */
async function checkToolCallId(
  toolCallId: string | undefined,
  userId: string,
): Promise<Denial | null> {
  if (!toolCallId) return null;
  const tc = await findToolCallMessage(toolCallId);
  if (!tc) return deny(`tool call ${toolCallId} not found`);
  const m = await findMessage(tc.messageId);
  if (!m) return deny(`tool call ${toolCallId} orphaned`);
  return isOwnedBy(await findThread(m.threadId), userId)
    ? null
    : deny(`tool call ${toolCallId} cross-tenant`);
}

/** A string from a runner's message (empty included); any other value reads as absent. */
const stringOrUndefined = z.string().optional().catch(undefined);

/** Queued message ownership (queue row → thread → user). */
async function checkQueuedMessage({ userId, data }: OwnershipContext): Promise<Denial | null> {
  if (!isString(data?.messageId)) return null;
  const messageId: string = data.messageId;
  const q = await dbGet<ThreadRefRow>(
    db
      .select({ threadId: schema.messageQueue.threadId })
      .from(schema.messageQueue)
      .where(eq(schema.messageQueue.id, messageId)),
  );
  if (!q) return deny(`queued message ${messageId} not found`);
  return isOwnedBy(await findThread(q.threadId), userId)
    ? null
    : deny(`queued message ${messageId} cross-tenant`);
}

/**
 * Watcher / job ownership (row.user_id). Mutations / reads that reference a
 * watcher or job by id must belong to the runner's user, and must name an id.
 * Inserts and thread-keyed ops carry a payload.threadId (and inserts a
 * row.threadId) and are covered by the row-ref + thread-ownership steps; list
 * ops carry no entity and are scoped to the runner's user in the handler.
 */
function checkUserOwnedRow(
  kind: string,
  table: typeof schema.watchers | typeof schema.jobs | typeof schema.activities,
): OwnershipStep {
  return async ({ userId, payload }) => {
    // By-id ops MUST name the row they act on.
    if (!isString(payload?.id) || !payload.id) return deny(`${kind} id required`);
    const id: string = payload.id;
    const row = await dbGet<UserRow>(
      db.select({ userId: table.userId }).from(table).where(eq(table.id, id)),
    );
    if (!row) return deny(`${kind} ${id} not found`);
    return row.userId !== userId ? deny(`${kind} ${id} cross-tenant`) : null;
  };
}

async function assertPendingPermissionOwnership(
  runnerUserId: string,
  requestId: string,
): Promise<OwnershipResult> {
  const permission = await dbGet<ThreadRefRow>(
    db
      .select({ threadId: schema.pendingPermissionRequests.threadId })
      .from(schema.pendingPermissionRequests)
      .where(eq(schema.pendingPermissionRequests.requestId, requestId)),
  );
  if (!permission) return deny('permission request not found');
  const thread = await findThread(permission.threadId);
  return thread?.userId === runnerUserId ? OK : deny('permission request cross-tenant');
}

/**
 * Permission mutations identify the durable request rather than its thread.
 * Resolve that indirection before allowing the runner to change its state.
 */
async function checkPendingPermission({
  userId,
  payload,
}: OwnershipContext): Promise<Denial | null> {
  if (!isString(payload?.requestId)) return null;
  const result = await assertPendingPermissionOwnership(userId, payload.requestId);
  return result.ok ? null : result;
}

/** Type-specific steps that run between the thread and project steps. */
const PRE_PROJECT_TYPE_CHECKS = new Map<DataOperationName, OwnershipStep>([
  ['data:get_thread_by_external_request_id', checkThreadByExternalRequestId],
  ['data:get_thread_by_session_id', checkThreadBySessionId],
]);

const checkWatcher = checkUserOwnedRow('watcher', schema.watchers);
const checkJob = checkUserOwnedRow('job', schema.jobs);
// The runner half of an activity's ownership (row.runner_id) is a compare-and-set
// in the repository, so a runner of the same user cannot touch it either.
const checkActivity = checkUserOwnedRow('activity', schema.activities);

/** Type-specific steps that run after the project step. */
const POST_PROJECT_TYPE_CHECKS = new Map<DataOperationName, OwnershipStep>([
  ['data:find_tool_call', checkToolCallParentMessage],
  ['data:insert_tool_call', checkToolCallParentMessage],
  ['data:update_message', checkUpdateMessage],
  [
    'data:get_tool_call',
    (ctx) => checkToolCallId(stringOrUndefined.parse(ctx.data?.toolCallId), ctx.userId),
  ],
  [
    'data:update_tool_call_output',
    (ctx) => checkToolCallId(stringOrUndefined.parse(ctx.payload?.toolCallId), ctx.userId),
  ],
  ['data:cancel_queued_message', checkQueuedMessage],
  ['data:update_queued_message', checkQueuedMessage],
  ['data:watcher_update', checkWatcher],
  ['data:watcher_get', checkWatcher],
  ['data:job_update', checkJob],
  ['data:job_get', checkJob],
  ['data:activity_update', checkActivity],
  ['data:resolve_pending_permission_request', checkPendingPermission],
  ['data:expire_pending_permission_request', checkPendingPermission],
]);

function typeSpecific(checks: ReadonlyMap<DataOperationName, OwnershipStep>): OwnershipStep {
  return (ctx) => checks.get(ctx.data?.type)?.(ctx) ?? null;
}

/** Ordered pipeline; the first denial wins. */
const OWNERSHIP_STEPS: readonly OwnershipStep[] = [
  checkExplicitUserId,
  checkRowRefs,
  checkThread,
  typeSpecific(PRE_PROJECT_TYPE_CHECKS),
  checkProject,
  typeSpecific(POST_PROJECT_TYPE_CHECKS),
];

// Types that do not reference any user-scoped entity. Runners without an
// owning user (legacy rows where runners.user_id is NULL) can still access
// these — everything else requires a known owner.
const USER_NEUTRAL_TYPES = new Set<DataOperationName>([
  'data:get_agent_template',
  'data:mark_and_list_stale_threads',
]);

/**
 * Verify that the runner owning `runnerUserId` is allowed to touch the
 * user/thread/project/message/tool-call referenced by `data`. Checks
 * short-circuit on the first mismatch.
 */
export async function assertDataOwnership(
  runnerUserId: string | null,
  data: any,
): Promise<OwnershipResult> {
  if (USER_NEUTRAL_TYPES.has(data?.type)) return OK;
  if (!runnerUserId) return deny('runner has no owning user');

  const ctx: OwnershipContext = { userId: runnerUserId, data, payload: data?.payload ?? {} };
  for (const step of OWNERSHIP_STEPS) {
    const denial = await step(ctx);
    if (denial) return denial;
  }
  return OK;
}
