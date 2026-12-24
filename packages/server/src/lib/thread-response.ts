/**
 * `threads` rows → the `Thread` the HTTP contract declares
 * (`@funny/shared/contracts/threads`).
 *
 * The repositories return raw rows (integer flags, nullable columns, JSON
 * text) because the runner data channel and the server's own services read
 * them that way. HTTP responses go through here instead, so the client gets
 * booleans, `''` for a scratch thread's project, absent optional fields, and
 * parsed template variables.
 */

import type {
  AgentModel,
  PermissionMode,
  Thread,
  ThreadMode,
  ThreadRuntime,
  ThreadSource,
  ThreadStage,
  ThreadStatus,
  ThreadWithMessages,
} from '@funny/shared';
import { parseStoredJson } from '@funny/shared/json-validation';
import type { ThreadListRow } from '@funny/shared/repositories';
import { storedToolPolicyId, type ToolPolicyId } from '@funny/shared/tool-policy';
import { z } from 'zod';

import type { threads } from '../db/schema.js';
import { log } from './logger.js';
import { type MessageResponseOptions, toMessage, toOptionalMessage } from './message-response.js';

type ThreadRow = typeof threads.$inferSelect;

/**
 * List rows carry every column but the agent's init info (`ThreadListRow`),
 * plus the comment count and the last assistant snippet.
 */
type ListedThreadRow = ThreadListRow & { commentCount?: number; lastAssistantMessage?: string };

const templateVariablesSchema = z.record(z.string(), z.string());

function templateVariables(row: ThreadListRow): Record<string, string> | undefined {
  if (!row.templateVariables) return undefined;
  const parsed = parseStoredJson(
    templateVariablesSchema,
    row.templateVariables,
    'templateVariables',
  );
  if (parsed.ok) return parsed.value;
  log.warn('Dropping unreadable thread template variables', {
    namespace: 'threads',
    threadId: row.id,
    error: parsed.error,
  });
  return undefined;
}

/** The policy a client shows: absent for the Default one, which is every thread's unless chosen. */
function shownToolPolicy(raw: string | null): ToolPolicyId | undefined {
  const id = storedToolPolicyId(raw);
  return id === 'default' ? undefined : id;
}

export function toThread(row: ListedThreadRow): Thread {
  // SAFETY: mode / status / stage / permission_mode / model / source / runtime
  // are written from typed Thread values (runner data:create_thread /
  // data:update_thread, server thread creation); the columns are plain text.
  return {
    id: row.id,
    projectId: row.projectId ?? '',
    isScratch: row.isScratch === 1,
    userId: row.userId,
    title: row.title,
    mode: row.mode as ThreadMode,
    status: row.status as ThreadStatus,
    stage: row.stage as ThreadStage,
    provider: row.provider,
    permissionMode: row.permissionMode as PermissionMode,
    model: row.model as AgentModel,
    branch: row.branch ?? undefined,
    baseBranch: row.baseBranch ?? undefined,
    worktreePath: row.worktreePath ?? undefined,
    sessionId: row.sessionId ?? undefined,
    initialPrompt: row.initialPrompt ?? undefined,
    cost: row.cost,
    archived: row.archived === 1,
    pinned: row.pinned === 1,
    source: row.source as ThreadSource,
    externalRequestId: row.externalRequestId ?? undefined,
    parentThreadId: row.parentThreadId ?? undefined,
    toolPolicy: shownToolPolicy(row.toolPolicy),
    designId: row.designId ?? undefined,
    runtime: row.runtime as ThreadRuntime,
    containerUrl: row.containerUrl ?? undefined,
    containerName: row.containerName ?? undefined,
    commentCount: row.commentCount,
    contextRecoveryReason: row.contextRecoveryReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    completedAt: row.completedAt ?? undefined,
    createdBy: row.createdBy ?? undefined,
    lastAssistantMessage: row.lastAssistantMessage,
    agentTemplateId: row.agentTemplateId ?? undefined,
    agentProfileId: row.agentProfileId,
    agentProfileName: row.agentProfileName,
    agentProfileProvider: row.agentProfileProvider,
    templateVariables: templateVariables(row),
    fileCheckpointingEnabled: row.fileCheckpointingEnabled === 1,
    acceptsThreadMessages: row.acceptsThreadMessages === 1,
  };
}

type MessageRow = Parameters<typeof toMessage>[0];

/** The message window and wait state `getThreadWithMessages` adds to the row. */
type ThreadDetailRow = ThreadRow &
  Pick<
    ThreadWithMessages,
    | 'hasMore'
    | 'hasMoreAfter'
    | 'total'
    | 'windowStart'
    | 'initInfo'
    | 'waitingReason'
    | 'pendingPermission'
  > & {
    messages: MessageRow[];
    lastUserMessage?: MessageRow;
    leadingUserMessage?: MessageRow;
  };

export function toThreadDetail(
  row: ThreadDetailRow,
  options: MessageResponseOptions = {},
): ThreadWithMessages {
  return {
    ...toThread(row),
    messages: row.messages.map((message) => toMessage(message, options)),
    hasMore: row.hasMore,
    hasMoreAfter: row.hasMoreAfter,
    total: row.total,
    windowStart: row.windowStart,
    lastUserMessage: toOptionalMessage(row.lastUserMessage, options),
    leadingUserMessage: toOptionalMessage(row.leadingUserMessage, options),
    initInfo: row.initInfo,
    waitingReason: row.waitingReason,
    pendingPermission: row.pendingPermission,
  };
}
