/**
 * Row-level reads shared by the message repository's queries: tool calls of
 * a set of messages, message counts, and the user message that opens a
 * section.
 */

import { eq, and, lt, lte, desc, inArray, sql } from 'drizzle-orm';

import {
  COMMAND_OUTPUT_HEAD_CHARS,
  COMMAND_OUTPUT_TAIL_CHARS,
  COMMAND_OUTPUT_TRUNCATE_THRESHOLD,
  COMMAND_TOOL,
  TOOL_OUTPUT_HEAD_CHARS,
  TOOL_OUTPUT_TAIL_CHARS,
  TOOL_OUTPUT_TRUNCATE_THRESHOLD,
} from '../../tool-output.js';
import type { RepoDeps } from '../deps.js';

export type MessageRow = RepoDeps['schema']['messages']['$inferSelect'];
/**
 * A tool call row. When read for a thread view (`truncateOutputs`), an output
 * over its tool's limit (`@funny/shared/tool-output`) comes as its head in `output`, its tail
 * in `outputTail` and its length in `outputLength`; both are null otherwise.
 */
export type ToolCallRow = RepoDeps['schema']['toolCalls']['$inferSelect'] & {
  outputTail?: string | null;
  outputLength?: number | null;
};

/** How tool calls are read: whole (default), or with long outputs cut for a thread view. */
export interface ToolCallReadOptions {
  truncateOutputs?: boolean;
}

/**
 * The output columns of a thread view: a long output's head, tail and length,
 * cut in SQL so the whole text never leaves the database. `length` / `substr`
 * count characters in both SQLite and Postgres.
 */
function truncatedOutputColumns(deps: RepoDeps) {
  const output = deps.schema.toolCalls.output;
  const isCommand = sql`${deps.schema.toolCalls.name} = ${sql.raw(`'${COMMAND_TOOL}'`)}`;
  const limit = (command: number, other: number) =>
    sql`CASE WHEN ${isCommand} THEN ${sql.raw(String(command))} ELSE ${sql.raw(String(other))} END`;
  const threshold = limit(COMMAND_OUTPUT_TRUNCATE_THRESHOLD, TOOL_OUTPUT_TRUNCATE_THRESHOLD);
  const head = limit(COMMAND_OUTPUT_HEAD_CHARS, TOOL_OUTPUT_HEAD_CHARS);
  const beforeTail = limit(COMMAND_OUTPUT_TAIL_CHARS - 1, TOOL_OUTPUT_TAIL_CHARS - 1);
  const isLong = sql`length(${output}) > (${threshold})`;
  return {
    output: sql<
      string | null
    >`CASE WHEN ${isLong} THEN substr(${output}, 1, ${head}) ELSE ${output} END`,
    outputTail: sql<
      string | null
    >`CASE WHEN ${isLong} THEN substr(${output}, length(${output}) - (${beforeTail})) ELSE NULL END`,
    outputLength: sql<number | null>`CASE WHEN ${isLong} THEN length(${output}) ELSE NULL END`,
  };
}

/** Tool calls of the given messages, in one query (none for no ids). */
export async function fetchToolCallsForMessages(
  deps: RepoDeps,
  messageIds: string[],
  opts: ToolCallReadOptions = {},
): Promise<ToolCallRow[]> {
  const { db, schema, dbAll } = deps;
  if (messageIds.length === 0) return [];
  const where =
    messageIds.length === 1
      ? eq(schema.toolCalls.messageId, messageIds[0])
      : inArray(schema.toolCalls.messageId, messageIds);
  if (!opts.truncateOutputs) return dbAll(db.select().from(schema.toolCalls).where(where));

  const rows = await dbAll<ToolCallRow>(
    db
      .select({
        id: schema.toolCalls.id,
        messageId: schema.toolCalls.messageId,
        name: schema.toolCalls.name,
        input: schema.toolCalls.input,
        author: schema.toolCalls.author,
        parentToolCallId: schema.toolCalls.parentToolCallId,
        ...truncatedOutputColumns(deps),
      })
      .from(schema.toolCalls)
      .where(where),
  );
  // Postgres may answer `length` as a string (bigint drivers); keep it a number.
  return rows.map((row) =>
    row.outputLength == null ? row : { ...row, outputLength: Number(row.outputLength) },
  );
}

/** Enrich raw message rows with parsed images and their tool calls */
export async function enrichMessages(
  deps: RepoDeps,
  messages: MessageRow[],
  allToolCalls?: ToolCallRow[],
  opts: ToolCallReadOptions = {},
) {
  const toolCalls =
    allToolCalls ??
    (await fetchToolCallsForMessages(
      deps,
      messages.map((m) => m.id),
      opts,
    ));

  // Group once instead of filtering every tool call per message (O(m × t)
  // on long threads). Insertion order keeps each message's calls in order.
  const toolCallsByMessage = new Map<string, typeof toolCalls>();
  for (const tc of toolCalls) {
    const group = toolCallsByMessage.get(tc.messageId);
    if (group) group.push(tc);
    else toolCallsByMessage.set(tc.messageId, [tc]);
  }
  return messages.map((msg) => ({
    ...msg,
    images: msg.images ? JSON.parse(msg.images) : undefined,
    toolCalls: toolCallsByMessage.get(msg.id) ?? [],
  }));
}

export type EnrichedMessage = Awaited<ReturnType<typeof enrichMessages>>[number];

/** One message's stored images (JSON text), only when the message belongs to `threadId`. */
export async function getMessageImages(
  deps: RepoDeps,
  threadId: string,
  messageId: string,
): Promise<string | null> {
  const { db, schema, dbGet } = deps;
  const row = await dbGet(
    db
      .select({ images: schema.messages.images })
      .from(schema.messages)
      .where(and(eq(schema.messages.id, messageId), eq(schema.messages.threadId, threadId))),
  );
  return row?.images ?? null;
}

/** Count all messages belonging to a thread. Cheap COUNT(*) over the
 *  threadId index, used for paginated-window metadata. */
export async function countThreadMessages(deps: RepoDeps, threadId: string): Promise<number> {
  const { db, schema, dbGet } = deps;
  const row = await dbGet(
    db
      .select({ count: sql<number>`count(*)` })
      .from(schema.messages)
      .where(eq(schema.messages.threadId, threadId)),
  );
  return Number(row?.count ?? 0);
}

/** Newest messages whose tool calls the mark covers: the largest page a client loads. */
const TOOL_CALL_MARK_MESSAGES = 200;

/**
 * A mark of the tool calls of a thread's newest messages: how many there are,
 * how many have an output, and the size of those outputs. It changes when one
 * is added or answered under any of those messages, which a message count does
 * not show. `octet_length` exists in SQLite and Postgres and does not read the
 * text.
 */
export async function toolCallMark(deps: RepoDeps, threadId: string): Promise<string> {
  const { db, schema, dbGet } = deps;
  const { toolCalls, messages } = schema;
  const newest = db
    .select({ id: messages.id })
    .from(messages)
    .where(eq(messages.threadId, threadId))
    .orderBy(desc(messages.timestamp))
    .limit(TOOL_CALL_MARK_MESSAGES);
  const row = await dbGet(
    db
      .select({
        calls: sql<number>`count(*)`,
        answered: sql<number>`count(${toolCalls.output})`,
        size: sql<number>`coalesce(sum(octet_length(${toolCalls.output})), 0)`,
      })
      .from(toolCalls)
      .where(inArray(toolCalls.messageId, newest)),
  );
  return `${row?.calls ?? 0}:${row?.answered ?? 0}:${row?.size ?? 0}`;
}

export async function countMessagesBefore(
  deps: RepoDeps,
  threadId: string,
  timestamp: string,
): Promise<number> {
  const { db, schema, dbGet } = deps;
  const row = await dbGet(
    db
      .select({ count: sql<number>`count(*)` })
      .from(schema.messages)
      .where(and(eq(schema.messages.threadId, threadId), lt(schema.messages.timestamp, timestamp))),
  );
  return Number(row?.count ?? 0);
}

export async function findLeadingUserMessage(
  deps: RepoDeps,
  threadId: string,
  firstMessage: MessageRow,
): Promise<MessageRow | undefined> {
  if (firstMessage.role === 'user') {
    return undefined;
  }

  const { db, schema, dbGet } = deps;
  const sectionUser = await dbGet(
    db
      .select()
      .from(schema.messages)
      .where(
        and(
          eq(schema.messages.threadId, threadId),
          eq(schema.messages.role, 'user'),
          lte(schema.messages.timestamp, firstMessage.timestamp),
        ),
      )
      .orderBy(desc(schema.messages.timestamp))
      .limit(1),
  );

  return sectionUser ?? undefined;
}
