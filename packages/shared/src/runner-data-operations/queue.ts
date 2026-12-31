import { z } from 'zod';

import { defineDataOperation, returns, type AgentToolAnswer, type Row } from './define.js';
import { id, struct, text, threadCommand, threadLookup } from './fields.js';
import { decodeStruct } from './struct-codec.js';
import { readThreadId, sendInputThreadId } from './wire.js';

export const QUEUE_OPERATIONS = [
  defineDataOperation({
    name: 'data:enqueue_message',
    kind: 'enqueueMessage',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({ threadId: id, payload: struct }),
    output: returns<{ type: 'data:enqueue_message_response'; queued: Row }>(),
    toWire: (input, payload) => ({ threadId: input.threadId, message: payload }),
    fromWire: (value) => ({ threadId: value.threadId, payload: decodeStruct(value.message) }),
  }),
  defineDataOperation({
    name: 'data:dequeue_message',
    kind: 'dequeueMessage',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: threadCommand,
    output: returns<{ type: 'data:dequeue_message_response'; dequeued: Row | null }>(),
    toWire: sendInputThreadId,
    fromWire: readThreadId,
  }),
  defineDataOperation({
    name: 'data:peek_message',
    kind: 'peekMessage',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: threadLookup,
    output: returns<{ type: 'data:peek_message_response'; peeked: Row | null }>(),
    toWire: sendInputThreadId,
    fromWire: readThreadId,
  }),
  defineDataOperation({
    name: 'data:queue_count',
    kind: 'queueCount',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: threadLookup,
    output: returns<{ type: 'data:queue_count_response'; count: number }>(),
    toWire: sendInputThreadId,
    fromWire: readThreadId,
  }),
  defineDataOperation({
    name: 'data:list_queue',
    kind: 'listQueue',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: threadLookup,
    output: returns<{ type: 'data:list_queue_response'; items: Row[] }>(),
    toWire: sendInputThreadId,
    fromWire: readThreadId,
  }),
  defineDataOperation({
    name: 'data:cancel_queued_message',
    kind: 'cancelQueuedMessage',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({ messageId: id }),
    output: returns<{ type: 'data:cancel_queued_message_response'; success: boolean }>(),
    toWire: (input) => ({ messageId: input.messageId }),
    fromWire: (value) => ({ messageId: value.messageId }),
  }),
  defineDataOperation({
    name: 'data:update_queued_message',
    kind: 'updateQueuedMessage',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({ messageId: id, content: text }),
    output: returns<{ type: 'data:update_queued_message_response'; updated: Row | null }>(),
    toWire: (input) => ({ messageId: input.messageId, content: input.content }),
    fromWire: (value) => ({ messageId: value.messageId, content: value.content }),
  }),
  // An agent removes one message from the queue of a thread of its owner
  // (`funny_remove_queued_message`). The sender is `threadId`; the service checks
  // the runner runs it, takes the owner from its row, and removes the message
  // from `target`'s queue (a thread id or a funny link). Never from a sandbox:
  // what runs there is readable and steerable by others.
  defineDataOperation({
    name: 'data:remove_queued_message',
    kind: 'removeQueuedMessage',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    // An empty target or message id is refused by the service, with an answer
    // the agent reads.
    input: z.object({ threadId: id, target: text, messageId: text }),
    output: returns<
      AgentToolAnswer<
        'data:remove_queued_message_response',
        {
          threadId: string;
          title: string;
          /** The removed text, so that it is not lost. */
          content: string;
          imageCount: number;
          queuedCount: number;
        }
      >
    >(),
    toWire: (input) => ({
      threadId: input.threadId,
      target: input.target,
      messageId: input.messageId,
    }),
    fromWire: (value) => ({
      threadId: value.threadId,
      target: value.target,
      messageId: value.messageId,
    }),
  }),
] as const;
