import type {
  ImageAttachment,
  PermissionMode,
  QueuedMessage,
  Thread,
  ThreadStage,
} from '@funny/shared';
import { SEARCH_QUERY_MAX_LENGTH } from '@funny/shared/contracts/threads';
import type { ToolPolicyId } from '@funny/shared/tool-policy';
import type { WorktreeState } from '@funny/shared/worktree-state';

import { THREAD_MESSAGE_PAGE_SIZE } from '@/lib/thread-message-page';

import { request } from './_core';
import { trpc, trpcCall } from './_trpc';

const procedures = trpc.threads;

/** A per-thread share grant with the invited user's display fields. */
/**
 * Thread share level (unified-rbac-grants). Three explicit levels:
 *   `view`    — read only
 *   `comment` — read + post comments
 *   `steer`   — read + comment + read-only git + send follow-ups (edit)
 */
export type ShareLevel = 'view' | 'comment' | 'steer';

/** `POST /threads/:id/message`, as the runner answers it (thread-service `messaging.ts`). */
export interface SendMessageResponse {
  ok: boolean;
  handledLocally?: 'shell_escape';
  /** The thread was busy: the message was queued instead of started. */
  queued?: boolean;
  /** Messages now in the thread's queue (with `queued`). */
  queuedCount?: number;
  queuedMessageId?: string;
}

export interface ThreadShareGrant {
  threadId: string;
  sharedWithUserId: string;
  sharedByUserId: string;
  /** Defaults to `view` for grants created before the steer feature. */
  level: ShareLevel;
  createdAt: string;
  user: { id: string; name: string; image: string | null; username: string | null } | null;
}

/** Agent options a written message carries. */
interface MessageOptions {
  provider?: string;
  model?: string;
  permissionMode?: string;
  effort?: string;
  fileReferences?: { path: string }[];
}

export const threadsApi = {
  listThreads: (projectId?: string, includeArchived?: boolean, limit?: number, offset?: number) =>
    trpcCall(() =>
      procedures.list.query({ projectId: projectId || undefined, includeArchived, limit, offset }),
    ),
  /** One page of a kanban column: the threads of `projectIds` in `stage`. */
  listStageThreads: (projectIds: string[], stage: ThreadStage, limit: number, offset: number) =>
    trpcCall(() => procedures.list.query({ projectIds, stage, limit, offset })),
  /** The first page of several projects' lists, in one request. */
  listProjectThreadLists: (
    lists: ReadonlyArray<{ projectId: string; limit: number }>,
    includeArchived = false,
  ) => trpcCall(() => procedures.projectLists.query({ lists: [...lists], includeArchived })),
  /** Threads of every project (and scratch) changed in the last `withinMs`, archived included. */
  listRecentThreads: (limit: number) =>
    trpcCall(() => procedures.list.query({ sort: 'updated', includeArchived: true, limit })),
  listThreadsByDesign: (designId: string, limit = 100) =>
    trpcCall(() => procedures.list.query({ designId, limit })),
  searchThreadContent: (
    query: string,
    projectId?: string,
    caseSensitive = false,
    signal?: AbortSignal,
  ) =>
    trpcCall(() =>
      procedures.searchContent.query(
        {
          q: query.slice(0, SEARCH_QUERY_MAX_LENGTH),
          projectId: projectId || undefined,
          caseSensitive: caseSensitive || undefined,
        },
        { signal },
      ),
    ),
  getThread: (
    id: string,
    messageLimit?: number,
    signal?: AbortSignal,
    opts: { messageProgress?: number; messageAnchorId?: string } = {},
  ) =>
    trpcCall(() =>
      procedures.get.query(
        {
          id,
          messageLimit: messageLimit || undefined,
          messageProgress: opts.messageProgress,
          messageAnchorId: opts.messageAnchorId || undefined,
          imageRefs: true,
        },
        { signal },
      ),
    ),
  getThreadMessages: (
    threadId: string,
    cursor: string,
    limit = THREAD_MESSAGE_PAGE_SIZE,
    direction: 'before' | 'after' = 'before',
    signal?: AbortSignal,
  ) =>
    trpcCall(() =>
      procedures.messages.query(
        { id: threadId, cursor, limit, direction, imageRefs: true },
        { signal },
      ),
    ),
  /** The whole output of a tool call the thread view holds truncated. */
  getToolCallOutput: (threadId: string, toolCallId: string) =>
    trpcCall(() => procedures.toolCallOutput.query({ id: threadId, toolCallId })),
  searchThreadMessages: (threadId: string, query: string, limit = 100, caseSensitive = false) =>
    trpcCall(() =>
      procedures.searchMessages.query({
        id: threadId,
        q: query.slice(0, SEARCH_QUERY_MAX_LENGTH),
        limit,
        caseSensitive: caseSensitive || undefined,
      }),
    ),
  getThreadEvents: (threadId: string, signal?: AbortSignal) => {
    return request<{ events: Array<import('@funny/shared').ThreadEvent> }>(
      `/threads/${threadId}/events`,
      { signal },
    );
  },
  getTouchedFiles: (threadId: string, signal?: AbortSignal) => {
    return request<{ files: string[] }>(`/threads/${threadId}/touched-files`, { signal });
  },
  createThread: (data: {
    /** Client-chosen id (openspec `optimistic-thread-create`); the server mints one when absent. */
    id?: string;
    projectId: string;
    title: string;
    mode: string;
    runtime?: string;
    provider?: string;
    model?: string;
    permissionMode?: string;
    effort?: string;
    baseBranch?: string;
    prompt: string;
    images?: ImageAttachment[];
    /** The thread's tool policy when it is not the Default one (openspec `agent-tool-policy`). */
    toolPolicy?: ToolPolicyId;
    fileReferences?: { path: string }[];
    symbolReferences?: {
      path: string;
      name: string;
      kind: string;
      line: number;
      endLine?: number;
    }[];
    /** Ids from `stageUpload`, adopted into the new thread. */
    stagedUploads?: string[];
    worktreePath?: string;
    parentThreadId?: string;
    designId?: string;
    /** With `runtime: 'sandbox'`: the provider connection to run the thread on. */
    /** Without a connection, the server uses the caller's project sandbox. */
    sandbox?: { connectionId?: string; sizeId?: string };
  }) => request<Thread>('/threads', { method: 'POST', body: JSON.stringify(data) }),
  createIdleThread: (data: {
    /** Client-chosen id (openspec `optimistic-thread-create`); the server mints one when absent. */
    id?: string;
    projectId: string;
    title: string;
    mode: string;
    baseBranch?: string;
    prompt?: string;
    stage?: string;
    images?: ImageAttachment[];
    /** Stored as path-only references, read when the thread starts. */
    fileReferences?: { path: string }[];
    stagedUploads?: string[];
    designId?: string;
  }) => request<Thread>('/threads/idle', { method: 'POST', body: JSON.stringify(data) }),
  /**
   * Create a scratch thread — projectless, no git, no worktree.
   * The server enforces projectId=null, mode='local', isScratch=true.
   */
  createScratchThread: (data: {
    /** Client-chosen id (openspec `optimistic-thread-create`); the server mints one when absent. */
    id?: string;
    prompt: string;
    model?: string;
    provider?: string;
    permissionMode?: string;
    title?: string;
    images?: ImageAttachment[];
    fileReferences?: { path: string }[];
    stagedUploads?: string[];
    /** The thread's tool policy when it is not the Default one (openspec `agent-tool-policy`). */
    toolPolicy?: ToolPolicyId;
  }) =>
    request<Thread>('/threads', {
      method: 'POST',
      body: JSON.stringify({
        id: data.id,
        isScratch: true,
        projectId: null,
        mode: 'local',
        prompt: data.prompt,
        title: data.title,
        model: data.model,
        provider: data.provider,
        permissionMode: data.permissionMode,
        images: data.images,
        fileReferences: data.fileReferences,
        stagedUploads: data.stagedUploads,
        toolPolicy: data.toolPolicy,
      }),
    }),
  /** List the current user's scratch threads. */
  listScratchThreads: (limit?: number, offset?: number) =>
    trpcCall(() => procedures.scratch.query({ limit, offset })),
  sendMessage: (
    threadId: string,
    content: string,
    opts?: MessageOptions & {
      symbolReferences?: {
        path: string;
        name: string;
        kind: string;
        line: number;
        endLine?: number;
      }[];
      /** Ids from `stageUpload` — set when the composer had no thread id. */
      stagedUploads?: string[];
      baseBranch?: string;
      forceQueue?: boolean;
    },
    images?: ImageAttachment[],
  ) =>
    request<SendMessageResponse>(`/threads/${threadId}/message`, {
      method: 'POST',
      // Undefined options are dropped by JSON.stringify.
      body: JSON.stringify({ content, images, ...opts }),
    }),
  /**
   * A message written on a sandbox thread whose setup failed: the server
   * provisions a new sandbox and starts the agent with it (thread-sandboxes).
   */
  retrySandboxThread: (
    threadId: string,
    content: string,
    opts?: MessageOptions,
    images?: ImageAttachment[],
  ) =>
    request<Thread>(`/threads/${threadId}/sandbox-retry`, {
      method: 'POST',
      body: JSON.stringify({ content, images, ...opts }),
    }),
  stopThread: (threadId: string) =>
    request<{ ok: boolean }>(`/threads/${threadId}/stop`, { method: 'POST' }),
  updateThreadPermissionMode: (threadId: string, permissionMode: PermissionMode) =>
    trpcCall(() => procedures.setPermissionMode.mutate({ id: threadId, permissionMode })),
  convertToWorktree: (threadId: string, baseBranch?: string) =>
    request<{ ok: boolean }>(`/threads/${threadId}/convert-to-worktree`, {
      method: 'POST',
      body: JSON.stringify({ baseBranch }),
    }),
  // A worktree thread whose checkout is gone (missing-worktree-state); owner only.
  getWorktreeState: (threadId: string) =>
    request<WorktreeState>(`/threads/${encodeURIComponent(threadId)}/worktree-state`),
  restoreWorktree: (threadId: string) =>
    request<WorktreeState>(`/threads/${encodeURIComponent(threadId)}/worktree/restore`, {
      method: 'POST',
    }),
  continueInNewWorktree: (threadId: string) =>
    request<WorktreeState>(`/threads/${encodeURIComponent(threadId)}/worktree/continue`, {
      method: 'POST',
    }),
  settleIntegrated: (threadId: string) =>
    trpcCall(() => procedures.settleIntegrated.mutate({ id: threadId })),
  forkThread: (threadId: string, messageId: string, title?: string) =>
    request<Thread>(`/threads/${threadId}/fork`, {
      method: 'POST',
      body: JSON.stringify({ messageId, title }),
    }),
  rewindCode: (threadId: string, messageId: string) =>
    request<{
      threadId: string;
      /** Rewind no longer forks a provider session: the next turn rebuilds the history. */
      newSessionId: null;
      rewind: {
        canRewind: boolean;
        error?: string;
        filesChanged?: string[];
        insertions?: number;
        deletions?: number;
      };
      deletedMessageCount: number;
    }>(`/threads/${threadId}/rewind`, {
      method: 'POST',
      body: JSON.stringify({ messageId }),
    }),
  forkAndRewind: (threadId: string, messageId: string, title?: string) =>
    request<{
      thread: Thread;
      rewind: {
        canRewind: boolean;
        error?: string;
        filesChanged?: string[];
        insertions?: number;
        deletions?: number;
      };
    }>(`/threads/${threadId}/fork-and-rewind`, {
      method: 'POST',
      body: JSON.stringify({ messageId, title }),
    }),
  approveTool: (
    threadId: string,
    toolName: string,
    approved: boolean,
    options?: { scope?: 'once' | 'always'; pattern?: string; toolInput?: string },
  ) =>
    request<{ ok: boolean }>(`/threads/${threadId}/approve-tool`, {
      method: 'POST',
      body: JSON.stringify({
        toolName,
        approved,
        scope: options?.scope,
        pattern: options?.pattern,
        toolInput: options?.toolInput,
      }),
    }),
  respondPermissionRequest: (
    threadId: string,
    requestId: string,
    decision: import('@funny/shared').PermissionDecision,
  ) =>
    request<{ ok: boolean }>(`/threads/${threadId}/permission-requests/${requestId}/respond`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    }),
  /** `deleteBranch`: the worktree's branch goes too (`threadDeleteQuery`). */
  deleteThread: (threadId: string, options: { deleteBranch?: boolean } = {}) =>
    request<{ ok: boolean }>(
      `/threads/${threadId}${options.deleteBranch ? '?deleteBranch=true' : ''}`,
      { method: 'DELETE' },
    ),
  updateToolCallOutput: (threadId: string, toolCallId: string, output: string) =>
    request<{ ok: boolean }>(`/threads/${threadId}/tool-calls/${toolCallId}`, {
      method: 'PATCH',
      body: JSON.stringify({ output }),
    }),

  // Queue management
  listQueue: (threadId: string) => request<QueuedMessage[]>(`/threads/${threadId}/queue`),
  updateQueuedMessage: (threadId: string, messageId: string, content: string) =>
    request<{ ok: boolean; queuedCount: number; message: QueuedMessage }>(
      `/threads/${threadId}/queue/${messageId}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ content }),
      },
    ),
  cancelQueuedMessage: (threadId: string, messageId: string) =>
    request<{ ok: boolean; queuedCount: number }>(`/threads/${threadId}/queue/${messageId}`, {
      method: 'DELETE',
    }),
  pauseQueue: (threadId: string) => trpcCall(() => procedures.pauseQueue.mutate({ id: threadId })),
  reorderQueue: (threadId: string, messageIds: string[]) =>
    trpcCall(() => procedures.reorderQueue.mutate({ id: threadId, messageIds })),
  clearQueue: (threadId: string) => trpcCall(() => procedures.clearQueue.mutate({ id: threadId })),
  /** Let the queue go on, or send one of its messages now: the thread's runner starts the agent. */
  runQueue: (threadId: string, messageId?: string) =>
    request<{ ok: boolean }>(`/threads/${threadId}/queue/run`, {
      method: 'POST',
      body: JSON.stringify({ messageId }),
    }),
  archiveThread: (threadId: string, archived: boolean) =>
    trpcCall(() => procedures.update.mutate({ id: threadId, data: { archived } })),
  pinThread: (threadId: string, pinned: boolean) =>
    trpcCall(() => procedures.update.mutate({ id: threadId, data: { pinned } })),
  renameThread: (threadId: string, title: string) =>
    trpcCall(() => procedures.update.mutate({ id: threadId, data: { title } })),
  updateThreadStage: (threadId: string, stage: ThreadStage) =>
    trpcCall(() => procedures.update.mutate({ id: threadId, data: { stage } })),

  // Thread comments
  getThreadComments: (threadId: string) =>
    request<import('@funny/shared').ThreadComment[]>(`/threads/${threadId}/comments`),
  createThreadComment: (threadId: string, content: string) =>
    request<import('@funny/shared').ThreadComment>(`/threads/${threadId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),
  deleteThreadComment: (threadId: string, commentId: string) =>
    request(`/threads/${threadId}/comments/${commentId}`, { method: 'DELETE' }),

  // Thread sharing
  listThreadShares: (threadId: string) =>
    request<ThreadShareGrant[]>(`/threads/${threadId}/shares`),
  shareThread: (threadId: string, userId: string, level: ShareLevel = 'view') =>
    request<{
      threadId: string;
      sharedWithUserId: string;
      sharedByUserId: string;
      level: ShareLevel;
    }>(`/threads/${threadId}/shares`, { method: 'POST', body: JSON.stringify({ userId, level }) }),
  unshareThread: (threadId: string, userId: string) =>
    request<{ ok: boolean }>(`/threads/${threadId}/shares/${userId}`, { method: 'DELETE' }),
  listSharedWithMe: () => request<{ threads: Thread[] }>('/threads/shared-with-me'),
  uploadFile: (
    threadId: string,
    body: { provider: string; filename: string; contentBase64: string },
  ) =>
    request<{ path: string; size: number }>(`/threads/${threadId}/upload`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  /**
   * Park an attachment for a thread that does not exist yet. `projectId`
   * routes it to the project's runner (omit for scratch threads); pass the
   * returned `stagedId` as `stagedUploads` when creating the thread.
   */
  stageUpload: (
    body: { provider: string; filename: string; contentBase64: string },
    projectId?: string,
  ) =>
    request<{ stagedId: string; name: string; size: number }>(
      `/uploads/staging${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  listArchivedThreads: (params?: {
    page?: number;
    limit?: number;
    search?: string;
    projectId?: string;
  }) =>
    trpcCall(() =>
      procedures.archived.query({
        page: params?.page || undefined,
        limit: params?.limit || undefined,
        search: params?.search || undefined,
        projectId: params?.projectId || undefined,
      }),
    ),
};
