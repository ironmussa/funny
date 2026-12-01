import { z } from 'zod';

import { defineDataOperation, returns, type DataAck, type Row } from './define.js';
import { id, optionalText, text, threadLookup } from './fields.js';
import { readAsPayload, readThreadId, sendInputThreadId, sendPayload } from './wire.js';

const nullableText = z.string().nullable();

export const MESSAGE_OPERATIONS = [
  defineDataOperation({
    name: 'data:insert_message',
    kind: 'insertMessage',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({
      threadId: id,
      payload: z.object({
        threadId: id,
        role: id,
        content: text,
        images: nullableText,
        model: nullableText,
        permissionMode: nullableText,
        effort: nullableText,
        author: nullableText,
        timestamp: nullableText,
      }),
    }),
    output: returns<{ type: 'data:insert_message_response'; messageId: string }>(),
    // Callers name the images `images`; the wire field is `imagesJson`. A null
    // optional field is left out.
    toWire: sendPayload,
    wireFields: (value) => ({
      threadId: value.threadId,
      role: value.role,
      content: value.content,
      imagesJson: value.imagesJson ?? value.images ?? undefined,
      model: value.model ?? undefined,
      permissionMode: value.permissionMode ?? undefined,
      effort: value.effort ?? undefined,
      author: value.author ?? undefined,
      timestamp: value.timestamp ?? undefined,
    }),
    fromWire: (value) => ({
      threadId: value.threadId,
      payload: {
        threadId: value.threadId,
        role: value.role,
        // Proto3 omits non-optional scalar fields when they contain their
        // default value. An empty assistant placeholder is valid application
        // data, so restore the wire default instead of leaking `undefined`
        // into the persistence boundary.
        content: value.content ?? '',
        images: value.imagesJson ?? null,
        model: value.model ?? null,
        permissionMode: value.permissionMode ?? null,
        effort: value.effort ?? null,
        author: value.author ?? null,
        timestamp: value.timestamp ?? null,
      },
    }),
  }),
  defineDataOperation({
    name: 'data:update_message',
    kind: 'updateMessage',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({ payload: z.object({ messageId: id, content: text }) }),
    output: returns<DataAck>(),
    toWire: sendPayload,
    fromWire: readAsPayload,
  }),
  defineDataOperation({
    name: 'data:insert_tool_call',
    kind: 'insertToolCall',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({
      payload: z.object({
        messageId: id,
        name: id,
        input: text,
        author: optionalText,
        parentToolCallId: optionalText,
      }),
    }),
    output: returns<{ type: 'data:insert_tool_call_response'; toolCallId: string }>(),
    toWire: sendPayload,
    fromWire: readAsPayload,
  }),
  defineDataOperation({
    name: 'data:get_tool_call',
    kind: 'getToolCall',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    notFound: 'toolCall',
    input: z.object({ toolCallId: text }),
    output: returns<{ type: 'data:get_tool_call_response'; toolCall: Row | null }>(),
    toWire: (input) => ({ toolCallId: input.toolCallId }),
    fromWire: (value) => ({ toolCallId: value.toolCallId }),
  }),
  defineDataOperation({
    name: 'data:find_tool_call',
    kind: 'findToolCall',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    notFound: 'toolCall',
    input: z.object({ payload: z.object({ messageId: text, name: text, input: text }) }),
    output: returns<{ type: 'data:find_tool_call_response'; toolCall: Row | null }>(),
    toWire: sendPayload,
    fromWire: readAsPayload,
  }),
  defineDataOperation({
    name: 'data:update_tool_call_output',
    kind: 'updateToolCallOutput',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({ payload: z.object({ toolCallId: id, output: text }) }),
    output: returns<DataAck>(),
    toWire: sendPayload,
    fromWire: readAsPayload,
  }),
  defineDataOperation({
    name: 'data:find_last_unanswered_interactive_tool_call',
    kind: 'findLastUnansweredInteractiveToolCall',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: threadLookup,
    output: returns<{
      type: 'data:find_last_unanswered_interactive_tool_call_response';
      toolCall: Row | null;
    }>(),
    toWire: sendInputThreadId,
    fromWire: readThreadId,
  }),
] as const;
