/**
 * @domain subdomain: Team Collaboration
 * @domain subdomain-type: supporting
 * @domain type: handler
 * @domain layer: application
 *
 * Per-type executors for runner → server data messages. Callers MUST run the
 * ownership (`data-ownership.ts`) and project-scope (`data-scope.ts`) guards
 * before dispatching here — see `handleDataMessageWithAck` in data-handler.ts.
 */

import type { JsonObject } from '@bufbuild/protobuf';
import type { AgentTemplate, PermissionDecision } from '@funny/shared';
import { errorMessage } from '@funny/shared/errors';
import { isDataOperationName, type DataOperationName } from '@funny/shared/runner-data-operations';
import { and, eq, or } from 'drizzle-orm';
import { z } from 'zod';

import { db, dbAll, dbGet } from '../db/index.js';
import { repos } from '../db/repos.js';
import * as schema from '../db/schema.js';
import { audit } from '../lib/audit.js';
import { log } from '../lib/logger.js';
import { isBoolean, isNumber, isString } from '../lib/value-guards.js';
import {
  liveActivityIdsSchema,
  reconcileRunnerActivities,
  startActivityFromRunner,
  updateActivityFromRunner,
} from './activities/activity-service.js';
import { onAutomationThreadTerminal } from './automation-runs.js';
import { relayToThreadStream, relayToUser } from './browser-events.js';
import type { DataOperationHandler, DataOperationHandlers } from './data-message-handler-types.js';
import { ARTIFACT_DATA_HANDLERS } from './data-message-handlers-artifacts.js';
import { AUTOMATION_DATA_HANDLERS } from './data-message-handlers-automations.js';
import { CODE_TOUR_DATA_HANDLERS } from './data-message-handlers-code-tours.js';
import { FACTORY_DATA_HANDLERS } from './data-message-handlers-factory.js';
import { ISSUE_DATA_HANDLERS } from './data-message-handlers-issues.js';
import { SECRET_REQUEST_DATA_HANDLERS } from './data-message-handlers-secret-requests.js';
import { SPAWN_THREAD_DATA_HANDLERS } from './data-message-handlers-spawn-thread.js';
import { THREAD_TOOL_DATA_HANDLERS } from './data-message-handlers-thread-tools.js';
import { WATCHER_JOB_DATA_HANDLERS } from './data-message-handlers-watchers-jobs.js';
import { forgetThreadOwnership } from './data-ownership.js';
import { canRunnerActOnThread } from './data-scope.js';
import {
  onFactoryFlowSetupThreadTerminal,
  onFactoryThreadTerminal,
} from './factory/engine/index.js';
import * as messageQueueRepo from './message-queue-repository.js';
import type { CreateRuleInput } from './permission-rules-service.js';
import * as projectRepo from './project-repository.js';
import { runnerMessageLimit } from './runner-message-limit.js';
import { sandboxThreadOfRunner } from './runner-scope.js';
import * as startupCommandsRepo from './startup-commands-repository.js';
import { forgetThreadMessages } from './thread-messages/index.js';

/**
 * @domain subdomain: Team Collaboration
 * @domain subdomain-type: supporting
 * @domain type: handler
 * @domain layer: application
 *
 * Per-type executors for runner → server data messages. Callers MUST run the
 * ownership (`data-ownership.ts`) and project-scope (`data-scope.ts`) guards
 * before dispatching here — see `handleDataMessageWithAck` in data-handler.ts.
 */

/**
 * Columns that decide who owns a thread, what it belongs to and which machine
 * it runs on. The data channel's ownership check runs on the thread as it is, so
 * a runner that could write these would move its own thread to another user or
 * into a project it cannot reach, or a sandbox thread (`runtime`) onto its
 * owner's machine. The runner never sets them; drop them and audit the attempt.
 */
const RUNNER_IMMUTABLE_THREAD_FIELDS = new Set([
  'id',
  'userId',
  'projectId',
  'isScratch',
  'runtime',
  'createdBy',
  'externalRequestId',
  'parentThreadId',
  // Where its text came from, which the owner's tools are decided by.
  'source',
  'runnerId',
  'createdAt',
]);

/**
 * Columns a sandbox runner may not write either, on its own thread: what its
 * agent is held to and which checkout the owner's machine cleans up. A local
 * runner does write `mode` and `worktreePath`, when it creates the worktree.
 */
const SANDBOX_IMMUTABLE_THREAD_FIELDS = new Set([
  'mode',
  'worktreePath',
  'readOnly',
  'toolPolicy',
  'acceptsThreadMessages',
  'containerUrl',
  'containerName',
]);

/**
 * A runner's `data:update_thread` updates: an object of column changes. Any
 * other value (missing, a primitive, an array) changes nothing.
 */
const runnerThreadUpdatesSchema = z.record(z.string(), z.json()).catch({});
type RunnerThreadUpdates = z.output<typeof runnerThreadUpdatesSchema>;

/** A string field of a runner's message; any other value reads as absent. */
const optionalString = z.string().optional().catch(undefined);

/**
 * The parent a runner may give a thread it creates: one it acts on itself. A
 * parent and the child it spawned message each other without their owner, so a
 * dedicated runner must not pair its thread with one of another project. The
 * server records the parent of a spawn across projects itself
 * (`agent-spawn-thread.ts`).
 */
async function statedParent(
  row: NewThreadRow,
  runnerId: string,
  ownerId: string,
): Promise<string | null> {
  const parentThreadId = row.parentThreadId || null;
  if (!parentThreadId || (await canRunnerActOnThread(runnerId, ownerId, parentThreadId))) {
    return parentThreadId;
  }
  log.warn('Runner created a thread under a parent it does not act on; parent not stored', {
    namespace: 'data-handler',
    runnerId,
    threadId: row.id,
    parentThreadId,
  });
  return null;
}

/** The template a new thread keeps, or null without one (a built-in is funny's own, and stays live). */
async function templateCopy(
  templateId: string | null | undefined,
  ownerId: string,
): Promise<string | null> {
  if (!templateId) return null;
  const { BUILTIN_AGENT_TEMPLATES } = await import('@funny/shared');
  if (BUILTIN_AGENT_TEMPLATES.some((builtin) => builtin.id === templateId)) return null;
  const template = await findAgentTemplateForRunner(ownerId, templateId);
  return template ? JSON.stringify(template) : null;
}

function stripRunnerImmutableThreadFields(
  runnerUserId: string | null,
  threadId: string,
  updates: RunnerThreadUpdates,
  fromSandbox: boolean,
): JsonObject {
  // The updates arrive as the decoded `Struct` of an `UpdateThread` operation.
  const allowed: JsonObject = {};
  const refused: string[] = [];
  for (const [key, value] of Object.entries(updates)) {
    if (
      RUNNER_IMMUTABLE_THREAD_FIELDS.has(key) ||
      (fromSandbox && SANDBOX_IMMUTABLE_THREAD_FIELDS.has(key))
    )
      refused.push(key);
    else allowed[key] = value;
  }
  if (refused.length > 0) {
    audit({
      action: 'authz.cross_tenant_refused',
      actorId: runnerUserId,
      detail: 'Runner tried to change immutable thread fields',
      meta: { threadId, fields: refused },
    });
  }
  return allowed;
}

// Statuses that end a run. Only these are re-broadcast from the persistence
// path: 'waiting' must NOT be, because the client's status handler would apply
// it without the waitingReason/permissionRequest payload that only the live
// agent:status event carries (clobbering an on-screen permission prompt).
const TERMINAL_THREAD_STATUSES = new Set(['completed', 'failed', 'stopped', 'interrupted']);

/**
 * Mirror a persisted terminal-status change to the owner's browsers (and the
 * sharee stream room) as `thread:updated`.
 *
 * The live `agent:result`/`agent:status` events travel a lossy path — the
 * runner drops them while the tunnel is down, and the server's per-socket rate
 * limit sheds them during chunk storms — while this data-channel write is the
 * reliable signal that the run actually ended. Without this mirror, a lost
 * result event leaves every open tab stuck on "processing" until a manual
 * refresh, even though the DB already says the thread completed.
 */
function notifyTerminalStatusPersisted(
  runnerUserId: string | null,
  threadId: string | undefined,
  updates: RunnerThreadUpdates,
): void {
  const status = optionalString.parse(updates.status);
  if (!runnerUserId || threadId === undefined) return;
  if (status === undefined || !TERMINAL_THREAD_STATUSES.has(status)) return;
  // A thread started by an automation completes its run here (durable signal).
  void onAutomationThreadTerminal(threadId, status).catch((error) =>
    log.error('Failed to complete automation run', {
      namespace: 'automation',
      threadId,
      error: errorMessage(error),
    }),
  );
  // A factory flow waiting on this thread goes on; a member's follow-up on a
  // failed or parked run's thread puts the run back in flight.
  void onFactoryThreadTerminal(threadId, status).catch((error) =>
    log.error('Failed to resume factory run', {
      namespace: 'factory',
      threadId,
      error: errorMessage(error),
    }),
  );
  // A factory flow setup thread triggers verification (on completed) or fails.
  void onFactoryFlowSetupThreadTerminal(threadId, status).catch((error) =>
    log.error('Failed to advance factory flow setup', {
      namespace: 'factory',
      threadId,
      error: errorMessage(error),
    }),
  );
  const event = { type: 'thread:updated', threadId, data: { status } };
  relayToUser(runnerUserId, event);
  relayToThreadStream(threadId, event);
}

async function isOrgMember(userId: string, orgId: string): Promise<boolean> {
  if (!userId) return false;
  const row = await dbGet(
    db
      .select({ userId: schema.member.userId })
      .from(schema.member)
      .where(and(eq(schema.member.organizationId, orgId), eq(schema.member.userId, userId))),
  );
  return !!row;
}

/**
 * The org a runner-originated create_project may file under: null when none
 * was requested, `false` when the runner's owner is not a member of it.
 */
async function resolveCreateProjectOrg(
  ownerId: string,
  orgId: string | undefined,
): Promise<string | null | false> {
  if (!orgId) return null;
  return (await isOrgMember(ownerId, orgId)) ? orgId : false;
}

/**
 * Resolve an agent template for a runner: builtins for anyone; custom rows
 * only when owned by the runner's user or shared — never another tenant's
 * private template (system prompt, MCP config).
 */
async function findAgentTemplateForRunner(
  ownerId: string,
  templateId: string | undefined,
): Promise<AgentTemplate | AgentTemplateRow | null> {
  const { BUILTIN_AGENT_TEMPLATES } = await import('@funny/shared');
  const builtin = BUILTIN_AGENT_TEMPLATES.find((t: { id: string }) => t.id === templateId);
  if (builtin) return builtin;
  if (!ownerId || templateId === undefined) return null;
  const row = await dbGet(
    db
      .select()
      .from(schema.agentTemplates)
      .where(
        and(
          eq(schema.agentTemplates.id, templateId),
          or(eq(schema.agentTemplates.userId, ownerId), eq(schema.agentTemplates.shared, true)),
        ),
      ),
  );
  return row ?? null;
}

type AgentTemplateRow = typeof schema.agentTemplates.$inferSelect;

/**
 * A record the runner sent, as the type its repository stores. The input check
 * says it is a JSON record; the catalog does not describe its fields yet, so it
 * is stored unchecked, as it always was.
 */
function storedAsSent<Stored>(sent: JsonObject): Stored {
  // SAFETY: see above; the caller names the repository's own input type.
  return sent as Stored;
}
type PendingPermissionInput = Parameters<ReturnType<typeof repos.pendingPermissions>['create']>[0];
type NewThreadRow = Parameters<ReturnType<typeof repos.threads>['createThread']>[0];

/**
 * The checkout a permission rule is kept under. A path names a checkout of the
 * owner's machine, so a sandbox runner's rules are kept under its thread
 * instead of the path it sends: they allow nothing outside that sandbox, and
 * the sandbox neither reads nor writes the owner's own rules.
 */
async function ruleScopePath<Path extends string | undefined>(
  runnerId: string,
  projectPath: Path,
): Promise<Path | string> {
  const sandboxThread = await sandboxThreadOfRunner(runnerId);
  return sandboxThread ? `sandbox-thread:${sandboxThread}` : projectPath;
}

/** Dispatch table: one executor per operation of the runner data operation catalog. */
const SUPERSEDED_SESSION = {
  type: 'data:ack',
  success: false,
  error: 'runner session was superseded',
} as const;

const DATA_MESSAGE_HANDLERS = {
  'data:insert_message': async ({ input }) => {
    const messageRepo = repos.messages();
    const messageId = await messageRepo.insertMessage(input.payload);
    return { type: 'data:insert_message_response', messageId };
  },
  'data:insert_tool_call': async ({ input }) => {
    const toolCallRepo = repos.toolCalls();
    const toolCallId = await toolCallRepo.insertToolCall(input.payload);
    return { type: 'data:insert_tool_call_response', toolCallId };
  },
  'data:update_thread': async ({ runnerId, runnerUserId, input }) => {
    const threadRepo = repos.threads();
    const requested = runnerThreadUpdatesSchema.parse(input.payload.updates);
    const updates = stripRunnerImmutableThreadFields(
      runnerUserId,
      input.payload.threadId,
      requested,
      (await sandboxThreadOfRunner(runnerId)) !== null,
    );
    await threadRepo.updateThread(input.payload.threadId, updates);
    notifyTerminalStatusPersisted(
      runnerUserId,
      optionalString.parse(input.payload.threadId),
      requested,
    );
    return { type: 'data:update_thread_response', ok: true };
  },
  'data:create_pending_permission_request': async ({ input, sessionCurrent }) => {
    // The request's continuation lives in the session that sent it. A request
    // that waited in the guards while the runner reconnected would be stamped
    // after the new session started and so escape the offline expiry's cutoff:
    // refuse it while its session is gone, and expire it when its session ends
    // while it is written (the expiry may have looked before the row existed).
    if (!sessionCurrent()) return SUPERSEDED_SESSION;
    const request = storedAsSent<PendingPermissionInput>(input.payload);
    // Stamped with the server's clock, the one a runner-offline expiry compares
    // against (`expireForRunner`'s `createdBefore`), never the runner's.
    await repos.pendingPermissions().create({ ...request, requestedAt: new Date().toISOString() });
    if (sessionCurrent()) return { type: 'data:ack', success: true };
    await repos.pendingPermissions().expire(request.requestId);
    return SUPERSEDED_SESSION;
  },
  'data:resolve_pending_permission_request': async ({ input }) => {
    // SAFETY: the decision is stored as sent, as it always was; the input check
    // says it is a non-empty string, not which decisions exist.
    const decision = input.payload.decision as PermissionDecision;
    const resolved = await repos.pendingPermissions().resolve(input.payload.requestId, decision);
    return { type: 'data:ack', success: resolved };
  },
  'data:expire_pending_permission_request': async ({ input }) => {
    await repos.pendingPermissions().expire(input.payload.requestId);
    return { type: 'data:ack', success: true };
  },
  'data:update_message': async ({ input }) => {
    const messageRepo = repos.messages();
    await messageRepo.updateMessage(input.payload.messageId, input.payload.content);
    return { type: 'data:ack', success: true };
  },
  'data:delete_messages_after': async ({ input }) => {
    const messageRepo = repos.messages();
    const deletedCount = await messageRepo.deleteMessagesAfter(
      input.payload.threadId,
      input.payload.anchorMessageId,
    );
    return { type: 'data:delete_messages_after_response', deletedCount };
  },
  'data:copy_thread_messages': async ({ input }) => {
    const type = 'data:copy_thread_messages_response';
    // The guards checked the fork (`threadId`): the runner's owner owns it and
    // the runner serves its project. They do not see the source, so it must
    // have that same owner and project; anything else is not found.
    const threads = repos.threads();
    const [fork, source] = await Promise.all([
      threads.getThread(input.threadId),
      threads.getThread(input.sourceThreadId),
    ]);
    if (
      !fork ||
      !source ||
      source.userId !== fork.userId ||
      (source.projectId ?? null) !== (fork.projectId ?? null)
    ) {
      return { type, error: 'source-not-found', message: 'Source thread not found' };
    }
    const copied = await repos.messages().copyThreadPrefix({
      sourceThreadId: input.sourceThreadId,
      targetThreadId: input.threadId,
      messageId: input.messageId,
      excludeResponse: input.excludeResponse === true,
    });
    return copied.ok
      ? { type, messages: copied.messages }
      : { type, error: copied.error, message: copied.error };
  },
  'data:insert_comment': async ({ runnerUserId, input }) => {
    const inserted = await repos.comments().insertComment({
      ...input.payload,
      // The ownership guard refuses a runner without an owner before this runs.
      userId: runnerUserId!,
    });
    return { type: 'data:insert_comment_response', commentId: inserted.id };
  },
  'data:update_tool_call_output': async ({ input }) => {
    const toolCallRepo = repos.toolCalls();
    await toolCallRepo.updateToolCallOutput(input.payload.toolCallId, input.payload.output);
    return { type: 'data:ack', success: true };
  },
  'data:get_thread': async ({ input }) => {
    const threadRepo = repos.threads();
    const thread = await threadRepo.getThread(input.threadId);
    return { type: 'data:get_thread_response', thread: thread ?? null };
  },
  'data:get_thread_by_external_request_id': async ({ input }) => {
    const threadRepo = repos.threads();
    const thread = await threadRepo.getThreadByExternalRequestId(input.externalRequestId);
    return {
      type: 'data:get_thread_by_external_request_id_response',
      thread: thread ?? null,
    };
  },
  'data:get_thread_by_session_id': async ({ input }) => {
    const threadRepo = repos.threads();
    const thread = await threadRepo.getThreadBySessionId(input.sessionId);
    return {
      type: 'data:get_thread_by_session_id_response',
      thread: thread ?? null,
    };
  },
  'data:get_thread_with_messages': async ({ input }) => {
    const messageRepo = repos.messages();
    const thread = await messageRepo.getThreadWithMessages(
      input.threadId,
      runnerMessageLimit(isNumber(input.messageLimit) ? input.messageLimit : undefined),
      {
        messageProgress: isNumber(input.messageProgress) ? input.messageProgress : undefined,
        messageAnchorId: isString(input.messageAnchorId) ? input.messageAnchorId : undefined,
      },
    );
    return {
      type: 'data:get_thread_with_messages_response',
      thread: thread ?? null,
    };
  },
  'data:get_thread_messages': async ({ input }) => {
    const messageRepo = repos.messages();
    const result = await messageRepo.getThreadMessages({
      threadId: input.threadId,
      cursor: isString(input.cursor) ? input.cursor : undefined,
      limit: isNumber(input.limit) ? input.limit : 50,
      direction: input.direction === 'after' ? 'after' : 'before',
    });
    return {
      type: 'data:get_thread_messages_response',
      messages: result.messages,
      hasMore: result.hasMore,
      hasMoreAfter: result.hasMoreAfter,
      total: result.total,
      windowStart: result.windowStart,
      leadingUserMessage: result.leadingUserMessage,
    };
  },
  'data:get_tool_call': async ({ input }) => {
    const toolCallRepo = repos.toolCalls();
    const toolCall = await toolCallRepo.getToolCall(input.toolCallId);
    return {
      type: 'data:get_tool_call_response',
      toolCall: toolCall ?? null,
    };
  },
  'data:search_threads': async ({ runnerUserId, input }) => {
    // Carries no entity id — scoped to the runner's own user (like the
    // watcher/job list ops), so no per-entity ownership check is needed.
    if (!runnerUserId) {
      return { type: 'data:search_threads_response', results: [] };
    }
    const { searchThreadMessages } = await import('./search-repository.js');
    const results = await searchThreadMessages({
      userId: runnerUserId,
      query: isString(input.query) ? input.query : undefined,
      author: isString(input.author) ? input.author : undefined,
      since: isString(input.since) ? input.since : undefined,
      until: isString(input.until) ? input.until : undefined,
      projectId: isString(input.projectId) ? input.projectId : undefined,
      limit: isNumber(input.limit) ? input.limit : undefined,
      caseSensitive: isBoolean(input.caseSensitive) ? input.caseSensitive : undefined,
    });
    return { type: 'data:search_threads_response', results };
  },
  'data:find_tool_call': async ({ input }) => {
    const toolCallRepo = repos.toolCalls();
    const tc = await toolCallRepo.findToolCall(
      input.payload.messageId,
      input.payload.name,
      input.payload.input,
    );
    return { type: 'data:find_tool_call_response', toolCall: tc ?? null };
  },
  'data:find_last_unanswered_interactive_tool_call': async ({ input }) => {
    const toolCallRepo = repos.toolCalls();
    const tc = await toolCallRepo.findLastUnansweredInteractiveToolCall(input.threadId);
    return {
      type: 'data:find_last_unanswered_interactive_tool_call_response',
      toolCall: tc ?? null,
    };
  },
  'data:get_project': async ({ input }) => {
    const project = await projectRepo.getProject(input.projectId);
    return { type: 'data:get_project_response', project: project ?? null };
  },
  'data:get_startup_command': async ({ input }) => {
    const command = await startupCommandsRepo.getCommand(input.cmdId, input.projectId);
    return {
      type: 'data:get_startup_command_response',
      command: command ?? null,
    };
  },
  'data:get_agent_template': async ({ ownerId, input }) => ({
    type: 'data:get_agent_template_response',
    template: await findAgentTemplateForRunner(ownerId, optionalString.parse(input.templateId)),
  }),
  'data:list_projects': async ({ ownerId }) => {
    // Collaborator model: the runner needs the user's owned projects AND
    // the projects they were added to directly — the latter carry the
    // member's own `localPath`, which path-scope uses to authorize file/git
    // access on the member's machine.
    const owned = await projectRepo.listProjects(ownerId);
    const ownedIds = new Set(owned.map((p) => p.id));
    const shared = (await projectRepo.listMemberProjects(ownerId)).filter(
      (p) => p.userId !== ownerId && !ownedIds.has(p.id),
    );
    return {
      type: 'data:list_projects_response',
      projects: [...owned, ...shared],
    };
  },
  'data:list_project_threads': async ({ runnerUserId, input }) => {
    // The ownership guard (data-ownership.ts) rejects this request when the runner has
    // no user, but keep the narrowing local to this data-plane query.
    if (!runnerUserId) {
      return { type: 'data:ack', success: false, error: 'Forbidden' };
    }
    const threads = await dbAll(
      db
        .select({
          id: schema.threads.id,
          userId: schema.threads.userId,
          projectId: schema.threads.projectId,
          mode: schema.threads.mode,
          worktreePath: schema.threads.worktreePath,
          branch: schema.threads.branch,
          baseBranch: schema.threads.baseBranch,
          mergedAt: schema.threads.mergedAt,
          status: schema.threads.status,
        })
        .from(schema.threads)
        .where(
          and(
            eq(schema.threads.projectId, input.projectId),
            eq(schema.threads.userId, runnerUserId),
            eq(schema.threads.archived, 0),
            eq(schema.threads.isScratch, 0),
          ),
        ),
    );
    return { type: 'data:list_project_threads_response', threads };
  },
  'data:resolve_project_path': async ({ ownerId, input }) => {
    const result = await projectRepo.resolveProjectPath(input.projectId, ownerId);
    if (result.isOk()) {
      return {
        type: 'data:resolve_project_path_response',
        ok: true,
        path: result.value,
      };
    } else {
      return {
        type: 'data:resolve_project_path_response',
        ok: false,
        error: result.error.message,
      };
    }
  },
  'data:create_project': async ({ runnerId, ownerId, input }) => {
    // Skip filesystem checks — the runner already validated the path
    // (clone succeeded, or the runner ran HI-3 containment against its own
    // $HOME before proxying creation here).
    // A runner may only file a project under an org its owner belongs to.
    const orgId = await resolveCreateProjectOrg(ownerId, optionalString.parse(input.orgId));
    if (orgId === false) {
      return {
        type: 'data:create_project_response',
        error: 'Not a member of the requested organization',
        errorType: 'FORBIDDEN',
      };
    }
    const cpResult = await projectRepo.createProject(input.name, input.path, ownerId, orgId, true);
    if (cpResult.isOk()) {
      if (orgId) {
        await projectRepo.addProjectToOrg(cpResult.value.id, orgId);
      }
      // Assign the project to the creating runner here, on the same
      // round-trip that persisted it. The runner also fires a separate
      // `runner:assign_project` message, but that path can be lost (its
      // ack is dropped under the data-channel request/response shim),
      // which orphans the project — project-scoped routing (terminal/PTY
      // via findRunnerForProject) then fails until the next runner
      // restart. assignProject is idempotent (onConflictDoUpdate), so the
      // redundant write is harmless.
      try {
        const rm = await import('./runner-manager.js');
        await rm.assignProject(runnerId, {
          projectId: cpResult.value.id,
          localPath: cpResult.value.path,
        });
      } catch (e) {
        log.warn('Failed to auto-assign created project to runner', {
          namespace: 'data-handler',
          runnerId,
          projectId: cpResult.value.id,
          error: errorMessage(e),
        });
      }
      return {
        type: 'data:create_project_response',
        project: cpResult.value,
      };
    } else {
      return {
        type: 'data:create_project_response',
        error: cpResult.error.message,
        errorType: cpResult.error.type,
      };
    }
  },
  'data:create_thread': async ({ ownerId, runnerId, input }) => {
    const tRepo = repos.threads();
    // The thread is always owned by the runner's user (the ownership guard
    // already refuses a mismatching payload.userId).
    // It also runs on the runner that creates it, so that runner is recorded
    // (never a payload value). Threads a runner creates on its own (spawned by
    // an agent, ingested) get no later registration, and without `runnerId`
    // the runner's restart recovery (`markAndListStaleThreads`) skipped them:
    // they stayed `running` with no agent behind them.
    // SAFETY: the runner's thread row, stored as sent as it always was: the input
    // check says it is a JSON record, and its fields are not described yet.
    const row = { ...input.payload, userId: ownerId, runnerId } as NewThreadRow;
    row.parentThreadId = await statedParent(row, runnerId, ownerId);
    row.agentTemplateCopy = await templateCopy(row.agentTemplateId, ownerId);
    await tRepo.createThread(row);
    return { type: 'data:ack', success: true };
  },
  'data:delete_thread': async ({ input }) => {
    const tRepo = repos.threads();
    await tRepo.deleteThread(input.threadId);
    await forgetThreadMessages(input.threadId);
    forgetThreadOwnership(input.threadId);
    return { type: 'data:ack', success: true };
  },
  'data:enqueue_message': async ({ input }) => {
    // SAFETY: the runner's queue entry, stored as sent as it always was: the input
    // check says it is a JSON record, and its fields are not described yet.
    const entry = input.payload as Parameters<typeof messageQueueRepo.enqueue>[1];
    const queued = await messageQueueRepo.enqueue(input.threadId, entry);
    return { type: 'data:enqueue_message_response', queued };
  },
  'data:dequeue_message': async ({ input }) => {
    const dequeued = await messageQueueRepo.dequeue(input.threadId);
    return { type: 'data:dequeue_message_response', dequeued };
  },
  'data:peek_message': async ({ input }) => {
    const peeked = await messageQueueRepo.peek(input.threadId);
    return { type: 'data:peek_message_response', peeked };
  },
  'data:queue_count': async ({ input }) => {
    const count = await messageQueueRepo.queueCount(input.threadId);
    return { type: 'data:queue_count_response', count };
  },
  'data:list_queue': async ({ input }) => {
    const items = await messageQueueRepo.listQueue(input.threadId);
    return { type: 'data:list_queue_response', items };
  },
  'data:cancel_queued_message': async ({ input }) => {
    // The ownership guard already verified message → thread → runnerUserId.
    // Resolve threadId here so cancel can scope by (messageId, threadId).
    const q = await dbGet<{ threadId: string }>(
      db
        .select({ threadId: schema.messageQueue.threadId })
        .from(schema.messageQueue)
        .where(eq(schema.messageQueue.id, input.messageId)),
    );
    if (!q)
      return {
        type: 'data:cancel_queued_message_response',
        success: false,
      };
    const success = await messageQueueRepo.cancel(input.messageId, q.threadId);
    return { type: 'data:cancel_queued_message_response', success };
  },
  'data:update_queued_message': async ({ input }) => {
    const q = await dbGet<{ threadId: string }>(
      db
        .select({ threadId: schema.messageQueue.threadId })
        .from(schema.messageQueue)
        .where(eq(schema.messageQueue.id, input.messageId)),
    );
    if (!q) return { type: 'data:update_queued_message_response', updated: null };
    const updated = await messageQueueRepo.update(input.messageId, q.threadId, input.content);
    return { type: 'data:update_queued_message_response', updated };
  },
  'data:save_thread_event': async ({ input }) => {
    const { saveThreadEvent } = await import('./thread-event-repository.js');
    await saveThreadEvent(input.payload.threadId, input.payload.eventType, input.payload.data);
    return { type: 'data:ack', success: true };
  },
  'data:get_profile': async ({ ownerId }) => {
    const { getProfile } = await import('./profile-service.js');
    const profile = await getProfile(ownerId);
    return { type: 'data:get_profile_response', profile: profile ?? null };
  },
  'data:get_provider_key': async ({ runnerId, ownerId, input }) => {
    // Server-only keys (the LLM proxy's credential) never go to a runner.
    const { PROVIDER_KEY_REGISTRY } = await import('@funny/shared/models');
    if (PROVIDER_KEY_REGISTRY.some((k) => k.id === input.provider && k.serverOnly)) {
      log.warn('Runner asked for a server-only provider key', {
        namespace: 'data-scope',
        runnerId,
        provider: input.provider,
      });
      return { type: 'data:get_provider_key_response', key: null };
    }
    const { getProviderKey } = await import('./profile-service.js');
    const key = await getProviderKey(ownerId, input.provider);
    return { type: 'data:get_provider_key_response', key: key ?? null };
  },
  'data:get_github_token': async ({ runnerId, ownerId, input }) => {
    // Project override first (project-runner-binding), then the user's PAT.
    const { resolveProjectGithubToken } = await import('./runner-scope.js');
    const { getProviderKey } = await import('./profile-service.js');
    const token =
      (await resolveProjectGithubToken(
        runnerId,
        isString(input.projectId) ? input.projectId : null,
      )) ?? (await getProviderKey(ownerId, 'github'));
    return { type: 'data:get_github_token_response', token: token ?? null };
  },
  'data:get_github_app_token': async ({ input }) => {
    // Data scope already limited this to the sandbox runner of `input.threadId`.
    const { sandboxTokenService } = await import('./github-app/sandbox-tokens.js');
    const issued = await sandboxTokenService().issueFor(String(input.threadId));
    return issued.isOk()
      ? {
          type: 'data:get_github_app_token_response',
          token: issued.value.token,
          expiresAt: issued.value.expiresAt,
          repo: issued.value.repo,
        }
      : {
          type: 'data:get_github_app_token_response',
          error: issued.error.kind,
          message: issued.error.message,
        };
  },
  'data:get_project_secrets': async ({ runnerId, ownerId, input }) => {
    // Data scope checked the runner may serve the thread's project (or is the
    // thread's sandbox); the service adds that it is the thread owner's.
    const { projectSecretsService } = await import('./project-secrets.js');
    const resolved = await projectSecretsService().resolveThreadSecrets({
      threadId: String(input.threadId),
      runnerId,
      runnerOwnerId: ownerId,
    });
    return resolved.isOk()
      ? { type: 'data:get_project_secrets_response', secrets: resolved.value }
      : {
          type: 'data:get_project_secrets_response',
          error: resolved.error.kind,
          message: resolved.error.message,
          ...(resolved.error.kind === 'undecryptable' && {
            secretName: resolved.error.secretName,
          }),
        };
  },
  ...FACTORY_DATA_HANDLERS,
  ...ISSUE_DATA_HANDLERS,
  ...THREAD_TOOL_DATA_HANDLERS,
  ...SPAWN_THREAD_DATA_HANDLERS,
  ...AUTOMATION_DATA_HANDLERS,
  ...SECRET_REQUEST_DATA_HANDLERS,
  ...ARTIFACT_DATA_HANDLERS,
  ...CODE_TOUR_DATA_HANDLERS,
  'data:get_minimax_api_key': async ({ ownerId }) => {
    const { getProviderKey } = await import('./profile-service.js');
    const key = await getProviderKey(ownerId, 'minimax');
    return { type: 'data:get_minimax_api_key_response', key: key ?? null };
  },
  'data:update_profile': async ({ ownerId, input }) => {
    const { upsertProfile } = await import('./profile-service.js');
    const updatedProfile = await upsertProfile(ownerId, input.payload);
    return {
      type: 'data:update_profile_response',
      profile: updatedProfile,
    };
  },
  'data:resolve_agent_execution_profile': async ({ ownerId, input }) => {
    const { resolveEffectiveProfile } = await import('./agent-execution-profile-repository.js');
    const resolved = await resolveEffectiveProfile(input.projectId, ownerId);
    return {
      type: 'data:resolve_agent_execution_profile_response',
      ...resolved,
    };
  },
  'data:get_builtin_providers': async ({ runnerUserId }) => {
    // Owner-scoped: the runner asks for its owning user's stored selection.
    // The ownership guard already required a non-null runnerUserId.
    if (!runnerUserId) {
      return { type: 'data:get_builtin_providers_response', active: null };
    }
    const { getBuiltinProviderSettings } = await import('./profile-service.js');
    const active = await getBuiltinProviderSettings(runnerUserId);
    return { type: 'data:get_builtin_providers_response', active };
  },
  'data:set_builtin_providers': async ({ runnerUserId, input }) => {
    if (!runnerUserId) {
      return {
        type: 'data:ack',
        success: false,
        error: 'runner has no owning user',
      };
    }
    const { setBuiltinProviderSettings } = await import('./profile-service.js');
    const active = Array.isArray(input.active)
      ? input.active.filter((x: unknown): x is string => isString(x))
      : null;
    await setBuiltinProviderSettings(runnerUserId, active);
    return { type: 'data:ack', success: true };
  },
  'data:mark_and_list_stale_threads': async ({ runnerId }) => {
    const threadRepo = repos.threads();
    const staleThreads = await threadRepo.markAndListStaleThreads(runnerId);
    return {
      type: 'data:mark_and_list_stale_threads_response',
      threads: staleThreads,
    };
  },

  ...WATCHER_JOB_DATA_HANDLERS,

  // ── Background activities (track-background-activities) ──────
  'data:activity_start': async ({ runnerId, ownerId, input }) => {
    const result = await startActivityFromRunner({
      runnerId,
      ownerId,
      payload: input.payload ?? {},
    });
    return result.ok
      ? { type: 'data:activity_start_response', ok: true, applied: result.applied }
      : { type: 'data:ack', success: false, error: result.error };
  },
  'data:activity_update': async ({ runnerId, input }) => {
    const result = await updateActivityFromRunner({
      runnerId,
      id: input.payload?.id,
      patch: input.payload?.patch,
    });
    return result.ok
      ? { type: 'data:activity_update_response', ok: true, applied: result.applied }
      : { type: 'data:ack', success: false, error: result.error };
  },
  'data:activity_reconcile': async ({ runnerId, input }) => {
    const changed = await reconcileRunnerActivities(
      runnerId,
      liveActivityIdsSchema.parse(input.payload?.liveIds),
    );
    return { type: 'data:activity_reconcile_response', ok: true, interrupted: changed.length };
  },

  // ── Durable permission rules ────────────────────────────────
  'data:create_permission_rule': async ({ runnerId, runnerUserId, input }) => {
    const { createRule } = await import('./permission-rules-service.js');
    const result = await createRule({
      ...input.payload,
      projectPath: await ruleScopePath(runnerId, input.payload.projectPath),
      // SAFETY: the decision is stored as sent, as it always was; the input check
      // says it is a non-empty string, not which decisions exist.
      decision: input.payload.decision as CreateRuleInput['decision'],
      userId: runnerUserId!,
    });
    if (result.isErr()) throw result.error;
    return {
      type: 'data:create_permission_rule_response',
      rule: result.value,
    };
  },
  'data:find_permission_rule': async ({ runnerId, runnerUserId, input }) => {
    const { findMatch } = await import('./permission-rules-service.js');
    const result = await findMatch({
      ...input.payload,
      projectPath: await ruleScopePath(runnerId, input.payload.projectPath),
      userId: runnerUserId!,
    });
    if (result.isErr()) throw result.error;
    return {
      type: 'data:find_permission_rule_response',
      rule: result.value,
    };
  },
  'data:list_permission_rules': async ({ runnerId, runnerUserId, input }) => {
    const { listRules } = await import('./permission-rules-service.js');
    const result = await listRules({
      ...input.payload,
      projectPath: await ruleScopePath(runnerId, input.payload.projectPath),
      userId: runnerUserId!,
    });
    if (result.isErr()) throw result.error;
    return {
      type: 'data:list_permission_rules_response',
      rules: result.value,
    };
  },
} satisfies DataOperationHandlers;

/**
 * Execute an already-authorized data message. `data` is the request the gRPC
 * operations handler checked against its operation's input schema, the same
 * object the guards read. Unknown types are logged and answered with `undefined`.
 */
export async function executeDataMessage(
  runnerId: string,
  runnerUserId: string | null,
  data: any,
  session: { sessionCurrent: () => boolean } = { sessionCurrent: () => true },
): Promise<any> {
  const type = data.type;
  // Declared operations only: a prototype name like `toString` is not one.
  if (!isString(type) || !isDataOperationName(type)) {
    log.warn('Unknown data message type from runner', {
      namespace: 'data-handler',
      runnerId,
      type: data.type,
    });
    return undefined;
  }
  // SAFETY: the handler under `type` is that operation's, and `data` is a request
  // of that type, so the handler reads the input it declares. Seen together the
  // handlers have no common input, which is why the table is read as one handler.
  const handler = DATA_MESSAGE_HANDLERS[type] as DataOperationHandler<DataOperationName>;
  return handler({
    runnerId,
    runnerUserId,
    ownerId: runnerUserId ?? '',
    sessionCurrent: session.sessionCurrent,
    input: data,
  });
}
