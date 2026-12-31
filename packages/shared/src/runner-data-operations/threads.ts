import { z } from 'zod';

import type { AgentSettings } from '../contracts/agent-settings.js';
import type { ThreadMessageOutcome } from '../contracts/thread-messages.js';
import type { JsonValue } from '../json.js';
import {
  defineDataOperation,
  returns,
  type AgentToolAnswer,
  type DataAck,
  type Row,
} from './define.js';
import {
  id,
  optionalCount,
  optionalSearchText,
  optionalText,
  struct,
  text,
  threadCommand,
  threadLookup,
} from './fields.js';
import { decodeStruct } from './struct-codec.js';
import {
  readAsThreadPayload,
  readInline,
  readThreadId,
  sendInput,
  sendInputThreadId,
  sendPayload,
} from './wire.js';

/** `MessagePageDirection` on the wire: BEFORE = 1, AFTER = 2. */
function pageDirection(direction: JsonValue | undefined): 'after' | 'before' {
  return direction === 2 || direction === 'MESSAGE_PAGE_DIRECTION_AFTER' ? 'after' : 'before';
}

export const THREAD_OPERATIONS = [
  defineDataOperation({
    name: 'data:get_thread',
    kind: 'getThread',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    notFound: 'thread',
    input: threadLookup,
    output: returns<{ type: 'data:get_thread_response'; thread: Row | null }>(),
    toWire: sendInputThreadId,
    fromWire: readThreadId,
  }),
  defineDataOperation({
    name: 'data:get_thread_by_external_request_id',
    kind: 'getThreadByExternalRequestId',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    notFound: 'thread',
    input: z.object({ externalRequestId: text }),
    output: returns<{
      type: 'data:get_thread_by_external_request_id_response';
      thread: Row | null;
    }>(),
    toWire: (input) => ({ externalRequestId: input.externalRequestId }),
    fromWire: (value) => ({ externalRequestId: value.externalRequestId }),
  }),
  defineDataOperation({
    name: 'data:get_thread_by_session_id',
    kind: 'getThreadByProviderSessionId',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    notFound: 'thread',
    input: z.object({ sessionId: text }),
    output: returns<{ type: 'data:get_thread_by_session_id_response'; thread: Row | null }>(),
    toWire: (input) => ({ providerSessionId: input.sessionId }),
    fromWire: (value) => ({ sessionId: value.providerSessionId }),
  }),
  defineDataOperation({
    name: 'data:get_thread_with_messages',
    kind: 'getThreadWithMessages',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    notFound: 'thread',
    input: z.object({
      threadId: text,
      messageLimit: optionalCount,
      messageProgress: optionalCount,
      messageAnchorId: optionalText,
    }),
    output: returns<{ type: 'data:get_thread_with_messages_response'; thread: Row | null }>(),
    toWire: sendInput,
    fromWire: readInline,
  }),
  defineDataOperation({
    name: 'data:get_thread_messages',
    kind: 'getThreadMessages',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({
      threadId: text,
      cursor: optionalText,
      limit: optionalCount,
      direction: z.enum(['before', 'after']),
    }),
    output: returns<{
      type: 'data:get_thread_messages_response';
      messages: Row[];
      hasMore: boolean;
      hasMoreAfter: boolean;
      total?: number;
      windowStart?: number;
      leadingUserMessage?: Row | null;
    }>(),
    toWire: (input) => ({ ...input, direction: input.direction === 'after' ? 2 : 1 }),
    fromWire: (value) => ({ ...value, direction: pageDirection(value.direction) }),
  }),
  defineDataOperation({
    name: 'data:search_threads',
    kind: 'searchThreads',
    scope: 'list',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({
      query: optionalSearchText,
      author: optionalSearchText,
      since: optionalText,
      until: optionalText,
      projectId: optionalText,
      limit: optionalCount,
      caseSensitive: z.boolean().optional(),
    }),
    output: returns<{ type: 'data:search_threads_response'; results: Row[] }>(),
    toWire: sendInput,
    fromWire: readInline,
  }),
  defineDataOperation({
    name: 'data:create_thread',
    kind: 'createThread',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({ payload: struct }),
    output: returns<DataAck>(),
    toWire: (_input, payload) => ({ thread: payload }),
    fromWire: (value, principalUserId) => ({
      payload: { ...decodeStruct(value.thread), userId: principalUserId },
    }),
  }),
  defineDataOperation({
    name: 'data:update_thread',
    kind: 'updateThread',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({ threadId: id, payload: z.object({ threadId: id, updates: struct }) }),
    output: returns<{ type: 'data:update_thread_response'; ok: true }>(),
    toWire: (_input, payload) => ({ threadId: payload.threadId, updates: payload.updates }),
    fromWire: (value) => ({
      threadId: value.threadId,
      payload: { threadId: value.threadId, updates: decodeStruct(value.updates) },
    }),
  }),
  defineDataOperation({
    name: 'data:delete_thread',
    kind: 'deleteThread',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: threadCommand,
    output: returns<DataAck>(),
    toWire: sendInputThreadId,
    fromWire: readThreadId,
  }),
  defineDataOperation({
    name: 'data:mark_and_list_stale_threads',
    kind: 'markAndListStaleThreads',
    scope: 'user',
    sandbox: 'allowed',
    persistent: false,
    // Both are optional: an older runner sends neither, and an older server
    // ignores them and marks every stale thread.
    input: z.object({
      listOnly: z.boolean().optional(),
      threadIds: z.array(id).optional(),
    }),
    // `marked` is absent from an older server's answer, which always marked.
    output: returns<{
      type: 'data:mark_and_list_stale_threads_response';
      threads: Row[];
      marked?: boolean;
    }>(),
    toWire: sendInput,
    fromWire: readInline,
  }),
  defineDataOperation({
    name: 'data:save_thread_event',
    kind: 'saveThreadEvent',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({
      threadId: id,
      payload: z.object({ threadId: id, eventType: id, data: struct }),
    }),
    output: returns<DataAck>(),
    toWire: sendPayload,
    fromWire: (value) => ({
      threadId: value.threadId,
      payload: { ...value, data: decodeStruct(value.data) },
    }),
  }),
  defineDataOperation({
    name: 'data:insert_comment',
    kind: 'insertComment',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({
      threadId: id,
      payload: z.object({ threadId: id, source: text, content: text }),
    }),
    output: returns<{ type: 'data:insert_comment_response'; commentId: string }>(),
    toWire: sendPayload,
    fromWire: readAsThreadPayload,
  }),
  defineDataOperation({
    name: 'data:delete_messages_after',
    kind: 'deleteMessagesAfter',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({ threadId: id, payload: z.object({ threadId: id, anchorMessageId: id }) }),
    output: returns<{ type: 'data:delete_messages_after_response'; deletedCount: number }>(),
    toWire: sendPayload,
    fromWire: readAsThreadPayload,
  }),
  // A message to another thread of the owner (thread-to-thread-messages). The
  // sender is `threadId`; the service checks the runner runs it and that the
  // target (a thread id or a funny link) is another thread of its owner.
  defineDataOperation({
    name: 'data:send_to_thread',
    kind: 'sendToThread',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    // An empty target or text is refused by the service, with an answer the
    // agent reads. `chainDepth` is absent when proto3 dropped a zero.
    input: z.object({
      threadId: id,
      target: text,
      content: text,
      chainDepth: optionalCount,
      // Absent from a runner of before the modes: `queue`. The service refuses
      // an unknown one.
      mode: optionalText,
    }),
    output: returns<
      AgentToolAnswer<
        'data:send_to_thread_response',
        {
          id: string;
          state: string;
          toThreadId: string;
          /** What the delivery did; absent when held or not confirmed in time. */
          outcome?: ThreadMessageOutcome;
          /** Why a direct message ended up held. */
          failure?: string;
        }
      >
    >(),
    toWire: (input) => ({
      threadId: input.threadId,
      target: input.target,
      content: input.content,
      chainDepth: input.chainDepth,
      mode: input.mode,
    }),
    fromWire: (value) => ({
      threadId: value.threadId,
      target: value.target,
      content: value.content,
      chainDepth: value.chainDepth,
      mode: value.mode,
    }),
  }),
  // An agent moves another thread of its owner to a kanban stage
  // (`funny_thread_set_stage`). The sender is `threadId`; the service checks the
  // runner runs it, takes the owner from its row, and moves `target` (a thread
  // id or a funny link) through the kanban's stage writer. Never from a sandbox:
  // what runs there is readable and steerable by others.
  defineDataOperation({
    name: 'data:set_thread_stage',
    kind: 'setThreadStage',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    // An empty target or an unknown stage is refused by the service, with an
    // answer the agent reads.
    input: z.object({ threadId: id, target: text, stage: text }),
    output:
      returns<
        AgentToolAnswer<
          'data:set_thread_stage_response',
          { threadId: string; title: string; fromStage: string; toStage: string; changed: boolean }
        >
      >(),
    toWire: (input) => ({ threadId: input.threadId, target: input.target, stage: input.stage }),
    fromWire: (value) => ({ threadId: value.threadId, target: value.target, stage: value.stage }),
  }),
  // An agent reads its owner's settings for the thread's project
  // (`funny_settings_get`). The service takes the owner and the project from the
  // thread's row and answers an allowlist (`agentSettingsSchema`), never a
  // credential's value. Never from a sandbox: what runs there is readable and
  // steerable by others.
  defineDataOperation({
    name: 'data:get_settings',
    kind: 'getSettings',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: threadCommand,
    output: returns<AgentToolAnswer<'data:get_settings_response', { settings: AgentSettings }>>(),
    toWire: sendInputThreadId,
    fromWire: readThreadId,
  }),
  // An agent starts a thread in ANOTHER project of its owner
  // (agent-spawn-thread). The service takes the owner from the thread's row,
  // resolves `project` (id or name) among the owner's projects and starts the
  // thread on the runner that serves it; a refusal is an answer the agent reads.
  // Never from a sandbox: what runs there is readable and steerable by others.
  defineDataOperation({
    name: 'data:spawn_thread',
    kind: 'spawnThread',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: z.object({
      threadId: id,
      project: text,
      title: text,
      prompt: text,
      mode: text,
      model: text,
    }),
    output:
      returns<
        AgentToolAnswer<
          'data:spawn_thread_response',
          { threadId: string; projectId: string; projectName: string; mode: string }
        >
      >(),
    toWire: (input) => ({
      threadId: input.threadId,
      project: input.project,
      title: input.title,
      prompt: input.prompt,
      mode: input.mode,
      model: input.model,
    }),
    fromWire: (value) => ({
      threadId: value.threadId,
      project: value.project,
      title: value.title,
      prompt: value.prompt,
      mode: value.mode,
      model: value.model,
    }),
  }),
  // fork: the server copies the source thread's messages into the fork
  // (`threadId`) itself, instead of the runner reading them and writing them
  // back one row at a time. The service checks that the source has the fork's
  // owner and project. `excludeResponse` is absent when proto3 dropped a false.
  defineDataOperation({
    name: 'data:copy_thread_messages',
    kind: 'copyThreadMessages',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: z.object({
      threadId: id,
      sourceThreadId: id,
      messageId: id,
      excludeResponse: z.boolean().optional(),
    }),
    output:
      returns<
        AgentToolAnswer<
          'data:copy_thread_messages_response',
          { messages: Array<{ sourceId: string; newId: string; role: string }> }
        >
      >(),
    toWire: (input) => ({
      threadId: input.threadId,
      sourceThreadId: input.sourceThreadId,
      messageId: input.messageId,
      excludeResponse: input.excludeResponse,
    }),
    fromWire: (value) => ({
      threadId: value.threadId,
      sourceThreadId: value.sourceThreadId,
      messageId: value.messageId,
      excludeResponse: value.excludeResponse,
    }),
  }),
  // A title generated from the thread's first message replaces the one the
  // runner read (`expectedTitle`), and nothing else: the server compares and
  // sets, so a rename made while the model ran is kept (`applied: false`).
  defineDataOperation({
    name: 'data:set_generated_title',
    kind: 'setGeneratedTitle',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: z.object({ threadId: id, expectedTitle: id, title: id }),
    output: returns<{ type: 'data:set_generated_title_response'; applied: boolean }>(),
    toWire: (input) => ({
      threadId: input.threadId,
      expectedTitle: input.expectedTitle,
      title: input.title,
    }),
    fromWire: (value) => ({
      threadId: value.threadId,
      expectedTitle: value.expectedTitle,
      title: value.title,
    }),
  }),
] as const;
