/**
 * Message and tool-call rows (as `messageRepo.enrichMessages` returns them,
 * with parsed images and their tool calls) → the `Message` / `ToolCall` the
 * HTTP contract declares: optional fields are absent instead of null.
 *
 * The repository keeps returning rows because the runner data channel reads
 * them; HTTP responses go through here.
 */

import type {
  AgentModel,
  EffortLevel,
  ImageAttachment,
  Message,
  MessageRole,
  PermissionMode,
  ToolCall,
} from '@funny/shared';

import type { messages, toolCalls } from '../db/schema.js';
import { toImageReferences } from './message-images.js';

/** A tool call row; a thread view's read adds a long output's tail and length (`message-repository/rows.ts`). */
type ToolCallRow = typeof toolCalls.$inferSelect & {
  timestamp?: string | null;
  outputTail?: string | null;
  outputLength?: number | null;
};

/** A long output read truncated: its tail and whole length, else nothing. */
function truncationFields(
  row: ToolCallRow,
): Pick<ToolCall, 'outputTail' | 'outputTruncated' | 'outputLength'> {
  if (row.outputTail == null || row.outputLength == null) return {};
  return { outputTail: row.outputTail, outputTruncated: true, outputLength: row.outputLength };
}

/** A message row after enrichment: images parsed, tool calls attached. */
type EnrichedMessageRow = Omit<typeof messages.$inferSelect, 'images'> & {
  images?: ImageAttachment[] | null;
  toolCalls?: ToolCallRow[];
};

export type MessageWithToolCalls = Message & { toolCalls?: ToolCall[] };

function toToolCall(row: ToolCallRow): ToolCall {
  return {
    id: row.id,
    messageId: row.messageId,
    name: row.name,
    // Tool calls are always written with an input; a legacy row without one
    // reads as "no arguments" so the client still parses the input as an empty object.
    input: row.input ?? '{}',
    output: row.output ?? undefined,
    ...truncationFields(row),
    timestamp: row.timestamp ?? undefined,
    author: row.author ?? undefined,
    parentToolCallId: row.parentToolCallId ?? undefined,
  };
}

/** How a client asked for the messages. */
export interface MessageResponseOptions {
  /** Images as URLs instead of base64 (`message-images.ts`). */
  imageRefs?: boolean;
}

function toImages(row: EnrichedMessageRow, options: MessageResponseOptions) {
  if (!row.images) return undefined;
  return options.imageRefs ? toImageReferences(row, row.images) : row.images;
}

export function toMessage(
  row: EnrichedMessageRow,
  options: MessageResponseOptions = {},
): MessageWithToolCalls {
  // SAFETY: role / model / permissionMode / effort are written by the runtime's
  // message persistence (data:insert_message) from its typed values; the
  // protocol and repository store them as plain text without re-checking.
  return {
    id: row.id,
    threadId: row.threadId,
    role: row.role as MessageRole,
    content: row.content,
    images: toImages(row, options),
    timestamp: row.timestamp,
    model: (row.model ?? undefined) as AgentModel | undefined,
    permissionMode: (row.permissionMode ?? undefined) as PermissionMode | undefined,
    effort: (row.effort ?? undefined) as EffortLevel | undefined,
    author: row.author ?? undefined,
    toolCalls: row.toolCalls?.map(toToolCall),
  };
}

export function toOptionalMessage(
  row: EnrichedMessageRow | null | undefined,
  options: MessageResponseOptions = {},
): MessageWithToolCalls | undefined {
  return row ? toMessage(row, options) : undefined;
}
