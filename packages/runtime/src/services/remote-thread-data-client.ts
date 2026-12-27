import type { Message } from '@bufbuild/protobuf';
import { errorMessage } from '@funny/shared/errors';
import type { DataOperationName } from '@funny/shared/runner-data-operations';
import type { DataInsertMessage, DataInsertToolCall } from '@funny/shared/runner-protocol';
import type { SearchThreads } from '@funny/shared/runner-v2/operations';

import { log } from '../lib/logger.js';
import { isNumber, isString } from '../lib/value-guards.js';
import { sendRemoteData } from './remote-data-channel.js';
import type {
  EnqueueMessageInput,
  RuntimeThreadInsert,
  RuntimeThreadUpdate,
  ServerCallOptions,
  ThreadEventData,
} from './server-interfaces.js';

export type RemoteDataRequest = <Body extends object>(
  eventType: DataOperationName,
  payload: Body,
  options?: ServerCallOptions,
) => Promise<any>;

/** Filters of a message search (`runner.v2.SearchThreads`). */
type RemoteThreadSearch = Omit<SearchThreads, keyof Message>;

interface RemoteThreadMessageMatch {
  threadId: string;
  threadTitle: string;
  messageId: string;
  role: string;
  author: string | null;
  timestamp: string;
  snippet: string;
}

/** Cohesive remote client for threads, messages, tool calls, and message queues. */
export class RemoteThreadDataClient {
  private readonly threadCache = new Map<string, { value: any; expiry: number }>();
  private readonly threadInflight = new Map<string, Promise<any>>();
  private readonly pendingMessageUpdates = new Map<
    string,
    { content: string; timer: ReturnType<typeof setTimeout> }
  >();

  constructor(
    private readonly request: RemoteDataRequest,
    private readonly now: () => number = Date.now,
  ) {}

  async insertMessage(
    data: DataInsertMessage['payload'],
    options?: ServerCallOptions,
  ): Promise<string> {
    return (await this.request('data:insert_message', { payload: data }, options)).messageId;
  }

  async insertToolCall(
    data: DataInsertToolCall['payload'],
    options?: ServerCallOptions,
  ): Promise<string> {
    return (await this.request('data:insert_tool_call', { payload: data }, options)).toolCallId;
  }

  async updateThread(threadId: string, updates: RuntimeThreadUpdate): Promise<void> {
    this.invalidateThread(threadId);
    await this.request('data:update_thread', { payload: { threadId, updates } });
  }

  async updateMessage(
    messageId: string,
    data: string | { content: string; images?: string | null },
  ): Promise<void> {
    const content = isString(data) ? data : data.content;
    const existing = this.pendingMessageUpdates.get(messageId);
    if (existing) clearTimeout(existing.timer);
    const timer = setTimeout(() => {
      const pending = this.pendingMessageUpdates.get(messageId);
      if (!pending) return;
      this.pendingMessageUpdates.delete(messageId);
      this.emitMessageUpdate(messageId, pending.content);
    }, 100);
    this.pendingMessageUpdates.set(messageId, { content, timer });
  }

  flushMessageUpdates(): void {
    for (const [messageId, pending] of this.pendingMessageUpdates) {
      clearTimeout(pending.timer);
      this.emitMessageUpdate(messageId, pending.content);
    }
    this.pendingMessageUpdates.clear();
  }

  async deleteMessagesAfter(threadId: string, anchorMessageId: string): Promise<number> {
    const response = await this.request('data:delete_messages_after', {
      payload: { threadId, anchorMessageId },
    });
    return response.deletedCount ?? 0;
  }

  async saveThreadEvent(threadId: string, type: string, data: ThreadEventData): Promise<void> {
    await this.request('data:save_thread_event', {
      payload: { threadId, eventType: type, data },
    });
  }

  async updateToolCallOutput(
    toolCallId: string,
    output: string,
    options?: ServerCallOptions,
  ): Promise<void> {
    await this.request(
      'data:update_tool_call_output',
      { payload: { toolCallId, output } },
      options,
    );
  }

  async getThread(threadId: string): Promise<any> {
    const cached = this.threadCache.get(threadId);
    if (cached) {
      if (this.now() < cached.expiry) return cached.value;
      // An expired entry is dropped, so a thread read once is not kept forever.
      this.threadCache.delete(threadId);
    }
    const inflight = this.threadInflight.get(threadId);
    if (inflight) return inflight;
    const promise = this.request('data:get_thread', { threadId })
      .then((response) => {
        const thread = response?.thread ?? null;
        this.threadCache.set(threadId, { value: thread, expiry: this.now() + 3_000 });
        return thread;
      })
      .finally(() => this.threadInflight.delete(threadId));
    this.threadInflight.set(threadId, promise);
    return promise;
  }

  async getThreadByExternalRequestId(externalRequestId: string): Promise<any | undefined> {
    return (
      (await this.request('data:get_thread_by_external_request_id', { externalRequestId }))
        ?.thread ?? undefined
    );
  }

  async getThreadBySessionId(sessionId: string): Promise<any | undefined> {
    return (
      (await this.request('data:get_thread_by_session_id', { sessionId }))?.thread ?? undefined
    );
  }

  invalidateThread(threadId: string): void {
    this.threadCache.delete(threadId);
  }

  /** How many thread rows are cached (tests). */
  get cachedThreadCount(): number {
    return this.threadCache.size;
  }

  async getThreadWithMessages(
    threadId: string,
    messageLimit?: number,
    opts: { messageProgress?: number; messageAnchorId?: string } = {},
  ): Promise<any> {
    const response = await this.request('data:get_thread_with_messages', {
      threadId,
      messageLimit: messageLimit ?? undefined,
      messageProgress: opts.messageProgress ?? undefined,
      messageAnchorId: opts.messageAnchorId ?? undefined,
    });
    return response?.thread ?? null;
  }

  async getThreadMessages(opts: {
    threadId: string;
    cursor?: string;
    limit: number;
    direction?: 'before' | 'after';
  }) {
    const response = await this.request('data:get_thread_messages', {
      threadId: opts.threadId,
      limit: opts.limit,
      cursor: opts.cursor ?? undefined,
      direction: opts.direction ?? undefined,
    });
    return {
      messages: Array.isArray(response?.messages) ? response.messages : [],
      hasMore: !!response?.hasMore,
      hasMoreAfter: !!response?.hasMoreAfter,
      total: isNumber(response?.total) ? response.total : undefined,
      windowStart: isNumber(response?.windowStart) ? response.windowStart : undefined,
      leadingUserMessage: response?.leadingUserMessage,
    };
  }

  async searchThreads(opts: RemoteThreadSearch): Promise<RemoteThreadMessageMatch[]> {
    const response = await this.request('data:search_threads', { ...opts });
    return Array.isArray(response?.results) ? response.results : [];
  }

  async getToolCall(toolCallId: string, options?: ServerCallOptions): Promise<any> {
    return (await this.request('data:get_tool_call', { toolCallId }, options))?.toolCall ?? null;
  }
  async findToolCall(
    messageId: string,
    name: string,
    input: string,
    options?: ServerCallOptions,
  ): Promise<any> {
    return (
      (await this.request('data:find_tool_call', { payload: { messageId, name, input } }, options))
        ?.toolCall ?? null
    );
  }
  async findLastUnansweredInteractiveToolCall(threadId: string) {
    return (
      (await this.request('data:find_last_unanswered_interactive_tool_call', { threadId }))
        ?.toolCall ?? undefined
    );
  }
  async createThread(data: RuntimeThreadInsert): Promise<void> {
    await this.request('data:create_thread', { payload: data });
  }
  async deleteThread(threadId: string): Promise<void> {
    this.invalidateThread(threadId);
    await this.request('data:delete_thread', { threadId });
  }
  enqueueMessage(threadId: string, data: EnqueueMessageInput) {
    return this.request('data:enqueue_message', { threadId, payload: data });
  }
  async dequeueMessage(threadId: string) {
    return (await this.request('data:dequeue_message', { threadId }))?.dequeued ?? null;
  }
  async peekMessage(threadId: string) {
    return (await this.request('data:peek_message', { threadId }))?.peeked ?? null;
  }
  async queueCount(threadId: string): Promise<number> {
    return (await this.request('data:queue_count', { threadId }))?.count ?? 0;
  }
  async listQueue(threadId: string): Promise<any[]> {
    return (await this.request('data:list_queue', { threadId }))?.items ?? [];
  }
  async cancelQueuedMessage(messageId: string): Promise<boolean> {
    return (await this.request('data:cancel_queued_message', { messageId }))?.success ?? false;
  }
  async updateQueuedMessage(messageId: string, content: string) {
    return (
      (await this.request('data:update_queued_message', { messageId, content }))?.updated ?? null
    );
  }
  /**
   * The threads a previous runner process left `running`, not marked yet, so
   * asking again after a lost answer finds them all. `marked` says that the
   * server (one from before `listOnly`) already marked them.
   */
  async listStaleThreads(): Promise<{ threads: any[]; marked: boolean }> {
    const answer = await this.request('data:mark_and_list_stale_threads', { listOnly: true });
    return { threads: answer?.threads ?? [], marked: answer?.marked !== false };
  }
  /** Mark these stale threads `interrupted`; never call it with none, which means all. */
  async markStaleThreads(threadIds: string[]): Promise<void> {
    await this.request('data:mark_and_list_stale_threads', { threadIds });
  }

  private emitMessageUpdate(messageId: string, content: string): void {
    void this.request('data:update_message', { payload: { messageId, content } }).catch((error) => {
      log.warn('Failed to persist debounced message update over gRPC', {
        namespace: 'runner',
        messageId,
        error: errorMessage(error),
      });
    });
  }
}

const remoteThreadDataClient = new RemoteThreadDataClient(sendRemoteData);

export const remoteInsertMessage =
  remoteThreadDataClient.insertMessage.bind(remoteThreadDataClient);
export const remoteInsertToolCall =
  remoteThreadDataClient.insertToolCall.bind(remoteThreadDataClient);
export const remoteUpdateThread = remoteThreadDataClient.updateThread.bind(remoteThreadDataClient);
export const remoteUpdateMessage =
  remoteThreadDataClient.updateMessage.bind(remoteThreadDataClient);
export const flushPendingMessageUpdates =
  remoteThreadDataClient.flushMessageUpdates.bind(remoteThreadDataClient);
export const remoteDeleteMessagesAfter =
  remoteThreadDataClient.deleteMessagesAfter.bind(remoteThreadDataClient);
export const remoteSaveThreadEvent =
  remoteThreadDataClient.saveThreadEvent.bind(remoteThreadDataClient);
export const remoteUpdateToolCallOutput =
  remoteThreadDataClient.updateToolCallOutput.bind(remoteThreadDataClient);
export const remoteGetThread = remoteThreadDataClient.getThread.bind(remoteThreadDataClient);
export const remoteGetThreadByExternalRequestId =
  remoteThreadDataClient.getThreadByExternalRequestId.bind(remoteThreadDataClient);
export const remoteGetThreadBySessionId =
  remoteThreadDataClient.getThreadBySessionId.bind(remoteThreadDataClient);
export const invalidateThreadCache =
  remoteThreadDataClient.invalidateThread.bind(remoteThreadDataClient);
export const remoteGetThreadWithMessages =
  remoteThreadDataClient.getThreadWithMessages.bind(remoteThreadDataClient);
export const remoteGetThreadMessages =
  remoteThreadDataClient.getThreadMessages.bind(remoteThreadDataClient);
export const remoteSearchThreads =
  remoteThreadDataClient.searchThreads.bind(remoteThreadDataClient);
export const remoteGetToolCall = remoteThreadDataClient.getToolCall.bind(remoteThreadDataClient);
export const remoteFindToolCall = remoteThreadDataClient.findToolCall.bind(remoteThreadDataClient);
export const remoteFindLastUnansweredInteractiveToolCall =
  remoteThreadDataClient.findLastUnansweredInteractiveToolCall.bind(remoteThreadDataClient);
export const remoteCreateThread = remoteThreadDataClient.createThread.bind(remoteThreadDataClient);
export const remoteDeleteThread = remoteThreadDataClient.deleteThread.bind(remoteThreadDataClient);
export const remoteEnqueueMessage =
  remoteThreadDataClient.enqueueMessage.bind(remoteThreadDataClient);
export const remoteDequeueMessage =
  remoteThreadDataClient.dequeueMessage.bind(remoteThreadDataClient);
export const remotePeekMessage = remoteThreadDataClient.peekMessage.bind(remoteThreadDataClient);
export const remoteQueueCount = remoteThreadDataClient.queueCount.bind(remoteThreadDataClient);
export const remoteListQueue = remoteThreadDataClient.listQueue.bind(remoteThreadDataClient);
export const remoteCancelQueuedMessage =
  remoteThreadDataClient.cancelQueuedMessage.bind(remoteThreadDataClient);
export const remoteUpdateQueuedMessage =
  remoteThreadDataClient.updateQueuedMessage.bind(remoteThreadDataClient);
export const remoteListStaleThreads =
  remoteThreadDataClient.listStaleThreads.bind(remoteThreadDataClient);
export const remoteMarkStaleThreads =
  remoteThreadDataClient.markStaleThreads.bind(remoteThreadDataClient);
