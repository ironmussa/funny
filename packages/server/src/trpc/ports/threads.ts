/**
 * The `/api/threads` operations the server answers from its own DB (lists,
 * detail, messages, field updates), for both the REST routes in
 * routes/threads.ts and the `threads` tRPC router. Creation, fork and agent
 * operations are proxied to the runner and stay in routes/threads.ts.
 *
 * Built per request: writes broadcast to the caller's tabs through the
 * request's `browserEvents` sink.
 */

import { failure, type ThreadsPort } from '@funny/api';
import type { Thread, ThreadWithMessages } from '@funny/shared';
import type { ThreadPatchRequest } from '@funny/shared/contracts/threads';
import { errorMessage } from '@funny/shared/errors';
import { shouldSettleIntegrated } from '@funny/shared/worktree-state';
import { ok, err } from 'neverthrow';

import { repos } from '../../db/repos.js';
import type { threads as threadsTable } from '../../db/schema.js';
import { log } from '../../lib/logger.js';
import {
  type MessageResponseOptions,
  toMessage,
  toOptionalMessage,
} from '../../lib/message-response.js';
import { authorizer } from '../../lib/server-authorizer.js';
import { startSpan } from '../../lib/telemetry.js';
import { toThread, toThreadDetail } from '../../lib/thread-response.js';
import { announceQueue } from '../../services/message-queue-events.js';
import * as messageQueueRepo from '../../services/message-queue-repository.js';
import type { BrowserEventSink } from '../../services/runner-ports.js';
import type { RunnerPorts } from '../../services/runner-thread-launcher.js';
import { spawnRequests } from '../../services/spawn-requests/index.js';
import {
  livePutAwayCleanup,
  type ThreadPutAway,
} from '../../services/storage-cleanup/archived-or-done-thread.js';
import { workspaceToRemoveOnArchive } from '../../services/thread-workspace-cleanup.js';
import { definedFields } from './defined-fields.js';

const stageHistoryRepo = repos.stageHistory();
const threadRepo = repos.threads();
const messageRepo = repos.messages();
const toolCallRepo = repos.toolCalls();
const shareRepo = repos.threadShares();
const pendingPermissionRepo = repos.pendingPermissions();

const threadNotFound = () => err(failure(404, 'Thread not found'));

/**
 * Scratch filter is opt-in. When listing by project, exclude scratch threads
 * so they never leak into the project sidebar.
 */
function scratchFilter(onlyScratch: boolean, projectId: string | undefined) {
  if (onlyScratch) return true;
  return projectId ? ('exclude' as const) : undefined;
}

function childSpan(parent: ReturnType<typeof startSpan>, name: string, threadId: string) {
  return startSpan(name, {
    traceId: parent.traceId,
    parentSpanId: parent.spanId,
    attributes: { 'thread.id': threadId },
  });
}

/**
 * Image references for a client that asks for them, except on an idle thread:
 * its starter loads the draft's images into the prompt and sends them back.
 */
function imageOptions(status: string, query: { imageRefs?: boolean }): MessageResponseOptions {
  return { imageRefs: query.imageRefs === true && status !== 'idle' };
}

function detailSpanAttributes(
  id: string,
  query: { messageLimit?: number; messageProgress?: number; messageAnchorId?: string },
) {
  return {
    'thread.id': id,
    'thread.message_limit': query.messageLimit ?? null,
    'thread.message_progress': query.messageProgress ?? null,
    'thread.message_anchor_id': query.messageAnchorId ?? null,
  };
}

/**
 * The live approval request, if any, and the approval capability. Only an
 * active durable request can prove a provider continuation still exists after
 * a reload, so an active request carries the structured capability whatever
 * the provider (Codex, a gated ACP provider or an external ACP extension: each
 * answers it on its live connection). Without one, Codex conservatively
 * exposes the SDK-style unavailable capability so the client never
 * reconstructs a fake approval card from historic tool output.
 */
export function permissionFields(
  provider: string,
  pending: ThreadWithMessages['pendingPermissionRequest'] | null | undefined,
): Pick<ThreadWithMessages, 'pendingPermissionRequest' | 'permissionApprovalCapability'> {
  if (pending) {
    return {
      pendingPermissionRequest: pending,
      permissionApprovalCapability: { kind: 'structured', transport: pending.transport },
    };
  }
  if (provider !== 'codex') return {};
  return {
    permissionApprovalCapability: {
      kind: 'unavailable',
      reason: 'codex-sdk-no-interactive-approval',
    },
  };
}

/** The columns a thread PATCH writes: one per body field. */
type ThreadColumnUpdates = Partial<
  Pick<typeof threadsTable.$inferInsert, keyof ThreadPatchRequest>
>;

/**
 * The column writes for a PATCH body. Security CR-4: `worktreePath` is not in
 * the contract's body schema (see `threadPatchBody`), so it never gets here.
 */
function threadPatchUpdates(body: ThreadPatchRequest): ThreadColumnUpdates {
  const { archived, pinned, ...fields } = body;
  const updates: ThreadColumnUpdates = definedFields(fields);
  // The flag columns are integers.
  if (archived !== undefined) updates.archived = archived ? 1 : 0;
  if (pinned !== undefined) updates.pinned = pinned ? 1 : 0;
  return updates;
}

type StageMove = { from: string | null; to: string };
type StagedThread = { stage?: string | null; archived?: unknown };

/** Archiving moves to `archived`; unarchiving moves back to the requested (or current) stage. */
function archiveMove(thread: StagedThread, body: ThreadPatchRequest): StageMove | undefined {
  if (body.archived === undefined || body.archived === !!thread.archived) return undefined;
  return body.archived
    ? { from: thread.stage ?? null, to: 'archived' }
    : { from: 'archived', to: body.stage ?? thread.stage ?? 'backlog' };
}

/** The stage move a PATCH makes, if any. */
function stageTransition(thread: StagedThread, body: ThreadPatchRequest): StageMove | null {
  const move =
    archiveMove(thread, body) ??
    (body.stage === undefined ? undefined : { from: thread.stage ?? null, to: body.stage });
  return move && move.to !== move.from ? move : null;
}

/** The thread as it is now, after a write; 404 if it was deleted meanwhile. */
async function currentThread(id: string) {
  const updated = await threadRepo.getThread(id);
  return updated ? ok(toThread(updated)) : threadNotFound();
}

export interface ThreadsPortOptions {
  /** The request's runner ports; without them an archive removes nothing. */
  runnerPorts?: RunnerPorts;
  /**
   * The mover is not a person (an agent): a worktree the settings remove loses
   * its branch only when the branch is merged or has no commits.
   */
  keepUnmergedBranch?: boolean;
  /** Runs work that follows an answer (tests decide when, and await it). */
  background?: (task: () => Promise<void>) => void;
}

function runInBackground(task: () => Promise<void>): void {
  task().catch((error) =>
    log.warn('Background thread work failed', { namespace: 'threads', error: String(error) }),
  );
}

async function cancelSecretRequests(threadId: string): Promise<void> {
  const { secretRequests } = await import('../../services/secret-requests/index.js');
  await secretRequests().cancelForThread(threadId);
}

async function cancelWorkflowRun(threadId: string): Promise<void> {
  const { cancelRunOfThread } = await import('../../services/workflow-runs/index.js');
  await cancelRunOfThread(threadId);
}

/** Whether a PATCH archives the thread or moves it to Done (an unarchive is neither). */
function putAwayByPatch(thread: Thread, data: ThreadPatchRequest): ThreadPutAway | null {
  if (data.archived === true && !thread.archived) return 'archived';
  const toDone = data.stage === 'done' && thread.stage !== 'done';
  return toDone && !thread.archived && data.archived !== false ? 'done' : null;
}

/**
 * Removes the worktree of a thread just archived or moved to Done, after the
 * answer, when the owner's settings allow it (storage-cleanup's
 * `removeOnArchive` / `removeOnDone`). The path and branch come from the
 * stored row, and the owner is the actor.
 */
function removeWorktreeWhenPutAway(
  options: ThreadsPortOptions,
  browserEvents: BrowserEventSink | undefined,
  thread: Thread,
  event: ThreadPutAway,
): void {
  const workspace = workspaceToRemoveOnArchive(thread);
  const runnerPorts = options.runnerPorts;
  if (!workspace || !runnerPorts) return;
  (options.background ?? runInBackground)(async () => {
    await livePutAwayCleanup(
      runnerPorts,
      browserEvents,
    )({
      userId: thread.userId,
      workspace,
      event,
      keepUnmergedBranch: options.keepUnmergedBranch,
    });
  });
}

/**
 * `threads.projectLists`: one request for many sidebar lists. The per-project
 * `list` calls queued behind each other on the browser's six connections and
 * each one re-rendered the sidebar. Same repository query and visibility as
 * `list`, per project.
 */
const listProjectThreadLists: ThreadsPort['projectLists'] = async (
  { userId, organizationId },
  { lists, includeArchived },
) => {
  const span = startSpan('GET /api/threads/project-lists', {
    attributes: { 'thread.project_count': lists.length },
  });
  try {
    const pages = [];
    for (const { projectId, limit } of lists) {
      const { threads, total } = await threadRepo.listThreads({
        projectId,
        userId,
        includeArchived,
        organizationId,
        isScratch: scratchFilter(false, projectId),
        limit,
        offset: 0,
      });
      pages.push({
        projectId,
        threads: threads.map(toThread),
        total,
        hasMore: threads.length < total,
      });
    }
    span.end('ok');
    return ok({ lists: pages });
  } catch (e) {
    span.end('error', errorMessage(e));
    throw e;
  }
};

/** Stores a stage move made by a patch, and tells the user's tabs. */
async function recordPatchedStage(
  browserEvents: BrowserEventSink | undefined,
  userId: string,
  thread: Parameters<typeof stageTransition>[0] & { id: string; projectId: string | null },
  { from, to }: NonNullable<ReturnType<typeof stageTransition>>,
): Promise<void> {
  const { id: threadId, projectId } = thread;
  await stageHistoryRepo.recordStageChange(threadId, from, to);
  browserEvents?.toUser(userId, {
    type: 'thread:stage-changed',
    threadId,
    data: { fromStage: from, toStage: to, projectId },
  });
  log.info('Thread stage transition recorded via PATCH', {
    namespace: 'threads',
    threadId,
    fromStage: from,
    toStage: to,
  });
}

/** The owner's control of the follow-up queue; every change is told to the thread's viewers. */
function queuePort(
  browserEvents: BrowserEventSink | undefined,
): Pick<ThreadsPort, 'pauseQueue' | 'reorderQueue' | 'clearQueue'> {
  return {
    async pauseQueue(threadId) {
      await messageQueueRepo.pause(threadId);
      return ok(await announceQueue(browserEvents, threadId));
    },
    async reorderQueue(threadId, messageIds) {
      await messageQueueRepo.reorder(threadId, messageIds);
      return ok(await announceQueue(browserEvents, threadId, { reordered: true }));
    },
    async clearQueue(threadId) {
      await messageQueueRepo.clear(threadId);
      return ok(await announceQueue(browserEvents, threadId));
    },
  };
}

export function createThreadsPort(
  browserEvents: BrowserEventSink | undefined,
  options: ThreadsPortOptions = {},
): ThreadsPort {
  const background = options.background ?? runInBackground;

  const port: ThreadsPort = {
    async list({ userId, organizationId }, query) {
      const { projectId, projectIds, stage, designId, limit, offset } = query;

      // Span on the native list path (mirrors get). Its start_time_ms reveals
      // WHEN the server began handling each sidebar list during app refresh — if the
      // ~28 per-project lists start spread across the load window the bottleneck is
      // upstream (browser per-origin socket queue / proxy); if they start clustered
      // but the span durations stack, it's server-side DB serialization.
      const span = startSpan('GET /api/threads', {
        attributes: {
          'thread.project_id': projectId ?? null,
          'thread.stage': stage ?? null,
          'thread.limit': limit,
          'thread.offset': offset,
        },
      });
      try {
        const { threads, total } = await threadRepo.listThreads({
          ...query,
          projectId: projectId || undefined,
          designId: designId || undefined,
          userId,
          organizationId,
          isScratch: scratchFilter(query.isScratch, projectId || projectIds?.[0]),
        });

        span.attributes['thread.count'] = threads.length;
        span.attributes['thread.total'] = Number(total);
        span.end('ok');
        return ok({
          threads: threads.map(toThread),
          total,
          hasMore: offset + threads.length < total,
        });
      } catch (e) {
        span.end('error', errorMessage(e));
        throw e;
      }
    },

    projectLists: listProjectThreadLists,

    async scratch(userId, { limit, offset }) {
      const { threads, total } = await threadRepo.listThreads({
        userId,
        isScratch: true,
        includeArchived: false,
        limit,
        offset,
      });
      return ok({
        threads: threads.map(toThread),
        total,
        hasMore: offset + threads.length < total,
      });
    },

    async archived(userId, query) {
      const { page, limit } = query;
      const search = query.search?.trim() || '';
      const projectId = query.projectId?.trim() || undefined;
      const result = await threadRepo.listArchivedThreads({
        page,
        limit,
        search,
        userId,
        projectId,
      });
      return ok({ threads: result.threads.map(toThread), total: result.total, page, limit });
    },

    async get(userId, id, query) {
      const { messageLimit, messageProgress, messageAnchorId } = query;
      const span = startSpan('GET /api/threads/:id', {
        attributes: detailSpanAttributes(id, query),
      });
      try {
        // Fetch thread+messages, queue count, and queue head in parallel.
        // Ownership is checked off the thread row inside the same query result,
        // so we avoid a separate getThread() round-trip.
        const fetchSpan = childSpan(span, 'thread.fetch_with_messages', id);
        const queueCountSpan = childSpan(span, 'thread.queue_count', id);
        const queuePeekSpan = childSpan(span, 'thread.queue_peek', id);
        const [result, queuedCount, queuedNext, pendingPermissionRequest] = await Promise.all([
          messageRepo
            .getThreadWithMessages(id, messageLimit, {
              messageProgress,
              messageAnchorId,
              // A thread view holds long tool outputs as a head and a tail;
              // `toolCallOutput` reads one whole on demand.
              truncateToolOutputs: true,
              markToolCalls: true,
            })
            .finally(() => fetchSpan.end('ok')),
          messageQueueRepo.queueCount(id).finally(() => queueCountSpan.end('ok')),
          messageQueueRepo.peek(id).finally(() => queuePeekSpan.end('ok')),
          pendingPermissionRepo.getActive(id),
        ]);

        if (!result || !(await authorizer.authorize(userId, 'thread', result.id, 'view'))) {
          span.end('ok');
          return threadNotFound();
        }

        // Expose the VIEWER's own grant level so the client can gate level-specific
        // affordances (comment box, PromptInput, git read panel). The owner gets
        // `null` (not a sharee); a sharee gets 'view' | 'comment' | 'steer'.
        const viewerShareLevel =
          result.userId === userId ? null : await shareRepo.getShareLevel(id, userId);

        span.attributes['thread.message_count'] = result.messages?.length ?? 0;
        span.attributes['thread.queued_count'] = queuedCount;
        span.end('ok');
        return ok({
          ...toThreadDetail(result, imageOptions(result.status, query)),
          queuedCount,
          queuedNextMessage: queuedNext?.content,
          queuePaused: queuedNext?.queuePaused ?? false,
          ...permissionFields(result.provider, pendingPermissionRequest),
          viewerShareLevel,
        });
      } catch (e) {
        span.end('error', errorMessage(e));
        throw e;
      }
    },

    async messages({ id: threadId, status }, query) {
      const images = imageOptions(status, query);
      const result = await messageRepo.getThreadMessages({
        threadId,
        cursor: query.cursor || undefined,
        limit: query.limit,
        direction: query.direction,
        truncateToolOutputs: true,
      });
      return ok({
        ...result,
        messages: result.messages.map((message) => toMessage(message, images)),
        leadingUserMessage: toOptionalMessage(result.leadingUserMessage, images),
      });
    },

    // `threadProcedure('view')` authorized the thread; the call must be one of
    // its own, or it answers 404 like a missing one.
    async toolCallOutput(threadId, { toolCallId }) {
      const row = await toolCallRepo.getToolCallOutputInThread(threadId, toolCallId);
      if (!row) return err(failure(404, 'Tool call not found'));
      return ok({ toolCallId, output: row.output });
    },

    async searchMessages(threadId, query) {
      const q = query.q?.trim() ?? '';
      if (!q) return ok({ results: [] });
      const { contentPrefilter } = await import('../../services/search-repository.js');
      // The database discards the messages that cannot match; the scan pages
      // through the rest and stops at the limit.
      const results = await messageRepo.searchMessages({
        threadId,
        query: q,
        limit: query.limit,
        caseSensitive: query.caseSensitive,
        prefilter: query.caseSensitive ? undefined : contentPrefilter(q),
      });
      return ok({ results });
    },

    async searchContent(userId, query) {
      const q = query.q ?? '';
      const { projectId, caseSensitive } = query;
      if (!q.trim()) return ok({ threadIds: [], snippets: {}, threads: [] });

      const { searchThreadIdsByContent, searchThreadRows } =
        await import('../../services/search-repository.js');
      const results = await searchThreadIdsByContent({
        query: q,
        projectId,
        userId,
        caseSensitive,
      });
      const snippets: Record<string, string> = {};
      for (const [id, snippet] of results) snippets[id] = snippet;
      // The matching rows let a list show results it has not paged in yet,
      // instead of loading every page to find them.
      const rows = await searchThreadRows({
        query: q,
        projectId,
        userId,
        caseSensitive,
        contentMatchIds: Array.from(results.keys()),
      });
      const threadIds = Array.from(new Set([...results.keys(), ...rows.map((row) => row.id)]));
      return ok({ threadIds, snippets, threads: rows.map((row) => toThread(row)) });
    },

    async update(userId, thread, data) {
      const id = thread.id;
      const updates = threadPatchUpdates(data);
      if (Object.keys(updates).length > 0) {
        await threadRepo.updateThread(id, updates);
      }

      // Archiving, or a move to Done, may remove the thread's worktree and
      // branch on its runner, after the answer (storage-cleanup's
      // `removeOnArchive` / `removeOnDone`).
      const putAway = putAwayByPatch(thread, data);
      if (putAway) removeWorktreeWhenPutAway(options, browserEvents, thread, putAway);
      // An archived thread's secret requests take no answer, and an answered
      // value the runner did not take yet is wiped (agent-secret-requests). Its
      // workflow run ends too (durable-workflow-runs).
      if (data.archived === true && !thread.archived) {
        background(() => cancelSecretRequests(id));
        background(() => spawnRequests.cancelForThread(id));
        background(() => cancelWorkflowRun(id));
      }

      // Kanban drag moves and archive/unarchive both flow through here.
      // Record the stage transition (movement trail / analytics) and broadcast a
      // thread:stage-changed event so every tab's board updates live — the same
      // contract setStage (used by pipelines) already honors.
      const transition = stageTransition(thread, data);
      if (transition) await recordPatchedStage(browserEvents, userId, thread, transition);
      return currentThread(id);
    },

    // Persist the composer selection independently of sending a prompt. A
    // currently-running agent keeps the policy with which it started; this value
    // applies when it next starts or resumes.
    async setPermissionMode(userId, threadId, permissionMode) {
      await threadRepo.updateThread(threadId, { permissionMode });
      browserEvents?.toUser(userId, {
        type: 'thread:updated',
        threadId,
        data: { permissionMode },
      });
      return currentThread(threadId);
    },

    // `set_status` / `set_stage` actions of the YAML pipeline DSL: strict enum
    // validation and a single emission point for the event the kanban listens on.
    async setStatus(userId, threadId, status, reason) {
      await threadRepo.updateThread(threadId, { status });
      browserEvents?.toUser(userId, {
        type: 'thread:updated',
        threadId,
        data: { status, reason },
      });
      log.info('Thread status patched', { namespace: 'threads', threadId, status, reason });
      return currentThread(threadId);
    },

    async setStage(userId, thread, toStage, reason) {
      const id = thread.id;
      const fromStage = thread.stage;
      await threadRepo.updateThread(id, { stage: toStage });
      if (toStage === 'done' && fromStage !== 'done' && !thread.archived) {
        removeWorktreeWhenPutAway(options, browserEvents, thread, 'done');
      }
      if (toStage !== fromStage) {
        await stageHistoryRepo.recordStageChange(id, fromStage ?? null, toStage);
        browserEvents?.toUser(userId, {
          type: 'thread:stage-changed',
          threadId: id,
          data: { fromStage, toStage, projectId: thread.projectId, reason },
        });
      }
      log.info('Thread stage patched', {
        namespace: 'threads',
        threadId: id,
        fromStage,
        toStage,
        reason,
      });
      return currentThread(id);
    },

    ...queuePort(browserEvents),

    async settleIntegrated(userId, thread) {
      const enteredDone = await stageHistoryRepo.hasEnteredStage(thread.id, 'done');
      if (!shouldSettleIntegrated(thread, enteredDone)) return ok({ moved: false, thread });
      const moved = await port.setStage(userId, thread, 'done', 'worktree-integrated');
      return moved.map((updated) => ({ moved: true, thread: updated }));
    },
  };
  return port;
}
