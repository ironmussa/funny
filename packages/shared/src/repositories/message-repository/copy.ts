/**
 * `copyThreadPrefix`: the server-side copy behind a fork. The messages of a
 * thread through one user message's turn, and their tool calls, are copied
 * into another thread in one transaction, so a fork is a few statements
 * instead of one runner request per row.
 */

import { asc, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';

import type { RepoDeps } from '../deps.js';
import { fetchToolCallsForMessages, type ToolCallRow } from './rows.js';

/** Rows per INSERT, well under SQLite's bound-parameter limit. */
const INSERT_CHUNK = 100;

export interface CopyThreadPrefixInput {
  sourceThreadId: string;
  targetThreadId: string;
  /** The user message the fork is made at. */
  messageId: string;
  /** Copy that message alone, not the agent's answer to it. */
  excludeResponse?: boolean;
}

/** One copied message: its source id, its id in the target, and its role. */
export interface CopiedMessage {
  sourceId: string;
  newId: string;
  role: string;
}

export type CopyThreadPrefixResult =
  | { ok: true; messages: CopiedMessage[] }
  | { ok: false; error: 'message-not-found' | 'not-user-message' };

function chunks<T>(rows: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) out.push(rows.slice(i, i + INSERT_CHUNK));
  return out;
}

export async function copyThreadPrefix(
  deps: RepoDeps,
  input: CopyThreadPrefixInput,
): Promise<CopyThreadPrefixResult> {
  const { db, schema, dbAll, dbRun } = deps;
  const source = await dbAll(
    db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.threadId, input.sourceThreadId))
      .orderBy(asc(schema.messages.timestamp)),
  );
  const targetIdx = source.findIndex((m) => m.id === input.messageId);
  if (targetIdx < 0) return { ok: false, error: 'message-not-found' };
  if (source[targetIdx].role !== 'user') return { ok: false, error: 'not-user-message' };

  // The message's turn ends where the next user message starts.
  const nextUserIdx = source.findIndex((m, i) => i > targetIdx && m.role === 'user');
  const end = input.excludeResponse ? targetIdx + 1 : nextUserIdx < 0 ? source.length : nextUserIdx;
  const copied = source.slice(0, end);

  const newMessageIds = new Map(copied.map((m) => [m.id, nanoid()]));
  const toolCalls = await fetchToolCallsForMessages(
    deps,
    copied.map((m) => m.id),
  );
  const newToolCallIds = new Map(toolCalls.map((tc) => [tc.id, nanoid()]));
  const toolCallsByMessage = new Map<string, ToolCallRow[]>();
  for (const tc of toolCalls) {
    const list = toolCallsByMessage.get(tc.messageId) ?? [];
    list.push(tc);
    toolCallsByMessage.set(tc.messageId, list);
  }

  // Messages keep their timestamps (their order); a message's tool calls are
  // inserted in their source order, which is the order they are read in.
  const messageRows = copied.map((m) => ({
    ...m,
    id: newMessageIds.get(m.id) ?? nanoid(),
    threadId: input.targetThreadId,
  }));
  const toolCallRows = copied.flatMap((m) =>
    (toolCallsByMessage.get(m.id) ?? []).map((tc) => ({
      ...tc,
      id: newToolCallIds.get(tc.id) ?? nanoid(),
      messageId: newMessageIds.get(m.id) ?? '',
      parentToolCallId: tc.parentToolCallId
        ? (newToolCallIds.get(tc.parentToolCallId) ?? null)
        : null,
    })),
  );

  await db.transaction(async (tx) => {
    for (const rows of chunks(messageRows)) await dbRun(tx.insert(schema.messages).values(rows));
    for (const rows of chunks(toolCallRows)) await dbRun(tx.insert(schema.toolCalls).values(rows));
  });

  return {
    ok: true,
    messages: copied.map((m) => ({
      sourceId: m.id,
      newId: newMessageIds.get(m.id) ?? '',
      role: m.role,
    })),
  };
}
