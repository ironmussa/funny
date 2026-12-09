/**
 * `copyThreadPrefix`: the server-side copy behind a fork. The messages of a
 * thread through one user message's turn, and their tool calls, are copied
 * into another thread in one transaction, so a fork is a few statements
 * instead of one runner request per row.
 */

import { and, asc, eq, gt, lt, or, type SQL } from 'drizzle-orm';
import { nanoid } from 'nanoid';

import type { RepoDeps } from '../deps.js';
import { fetchToolCallsForMessages, type MessageRow, type ToolCallRow } from './rows.js';
import { writeMessageSearchText } from './search-text.js';

/** Rows per INSERT, well under SQLite's bound-parameter limit. */
const INSERT_CHUNK = 100;
/** Source messages read (with their tool calls) and copied at a time. */
const COPY_PAGE = 200;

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

type Tx = Parameters<Parameters<RepoDeps['db']['transaction']>[0]>[0];

/**
 * The messages the fork copies, as a condition on the source thread: the ones
 * before the fork message, the message itself, and (unless the answer is left
 * out) its turn, which ends where the next user message starts.
 */
async function prefixCondition(
  deps: RepoDeps,
  input: CopyThreadPrefixInput,
): Promise<SQL | { error: 'message-not-found' | 'not-user-message' }> {
  const { db, schema, dbGet } = deps;
  const m = schema.messages;
  const target = await dbGet(
    db
      .select({ id: m.id, role: m.role, timestamp: m.timestamp })
      .from(m)
      .where(and(eq(m.threadId, input.sourceThreadId), eq(m.id, input.messageId)))
      .limit(1),
  );
  if (!target) return { error: 'message-not-found' };
  if (target.role !== 'user') return { error: 'not-user-message' };

  const inSource = eq(m.threadId, input.sourceThreadId);
  if (input.excludeResponse) {
    return and(inSource, or(lt(m.timestamp, target.timestamp), eq(m.id, target.id)))!;
  }
  const nextUser = await dbGet(
    db
      .select({ timestamp: m.timestamp })
      .from(m)
      .where(and(inSource, eq(m.role, 'user'), gt(m.timestamp, target.timestamp)))
      .orderBy(asc(m.timestamp))
      .limit(1),
  );
  return nextUser ? and(inSource, lt(m.timestamp, nextUser.timestamp))! : inSource;
}

/**
 * New ids for every tool call of the copied messages, read as ids only, so a
 * parent in an earlier or later page still maps to its copy.
 */
async function toolCallIdMap(deps: RepoDeps, prefix: SQL): Promise<Map<string, string>> {
  const { db, schema, dbAll } = deps;
  const rows = await dbAll(
    db
      .select({ id: schema.toolCalls.id })
      .from(schema.toolCalls)
      .innerJoin(schema.messages, eq(schema.toolCalls.messageId, schema.messages.id))
      .where(prefix),
  );
  return new Map(rows.map((row) => [row.id, nanoid()]));
}

/** The next page of the prefix, after `after` in (timestamp, id) order. */
async function readPage(
  deps: RepoDeps,
  prefix: SQL,
  after: { timestamp: string; id: string } | null,
): Promise<MessageRow[]> {
  const { db, schema, dbAll } = deps;
  const m = schema.messages;
  const keyset = after
    ? or(
        gt(m.timestamp, after.timestamp),
        and(eq(m.timestamp, after.timestamp), gt(m.id, after.id)),
      )
    : undefined;
  return dbAll(
    db
      .select()
      .from(m)
      .where(keyset ? and(prefix, keyset) : prefix)
      .orderBy(asc(m.timestamp), asc(m.id))
      .limit(COPY_PAGE),
  );
}

/** Insert one page of messages and their tool calls into the target thread. */
async function copyPage(
  deps: RepoDeps,
  tx: Tx,
  page: MessageRow[],
  targetThreadId: string,
  newToolCallIds: Map<string, string>,
): Promise<CopiedMessage[]> {
  const { schema, dbRun } = deps;
  const newMessageIds = new Map(page.map((msg) => [msg.id, nanoid()]));
  const toolCalls = await fetchToolCallsForMessages(
    deps,
    page.map((msg) => msg.id),
  );
  const toolCallsByMessage = new Map<string, ToolCallRow[]>();
  for (const tc of toolCalls) {
    const list = toolCallsByMessage.get(tc.messageId) ?? [];
    list.push(tc);
    toolCallsByMessage.set(tc.messageId, list);
  }

  // Messages keep their timestamps (their order); a message's tool calls are
  // inserted in their source order, which is the order they are read in.
  const messageRows = page.map((msg) => ({
    ...msg,
    id: newMessageIds.get(msg.id) ?? nanoid(),
    threadId: targetThreadId,
  }));
  const toolCallRows = page.flatMap((msg) =>
    (toolCallsByMessage.get(msg.id) ?? []).map((tc) => ({
      ...tc,
      id: newToolCallIds.get(tc.id) ?? nanoid(),
      messageId: newMessageIds.get(msg.id) ?? '',
      parentToolCallId: tc.parentToolCallId
        ? (newToolCallIds.get(tc.parentToolCallId) ?? null)
        : null,
    })),
  );
  for (const rows of chunks(messageRows)) await dbRun(tx.insert(schema.messages).values(rows));
  for (const rows of chunks(toolCallRows)) await dbRun(tx.insert(schema.toolCalls).values(rows));
  await writeMessageSearchText(deps, messageRows, tx);
  return page.map((msg) => ({
    sourceId: msg.id,
    newId: newMessageIds.get(msg.id) ?? '',
    role: msg.role,
  }));
}

/**
 * Copy the fork's prefix of the source thread into the target. Only that
 * prefix is read (the condition is in SQL), a page of messages at a time with
 * their tool calls, so a fork of a long thread never holds the whole thread,
 * nor a second copy of it, in memory.
 */
export async function copyThreadPrefix(
  deps: RepoDeps,
  input: CopyThreadPrefixInput,
): Promise<CopyThreadPrefixResult> {
  const prefix = await prefixCondition(deps, input);
  if ('error' in prefix) return { ok: false, error: prefix.error };
  const newToolCallIds = await toolCallIdMap(deps, prefix);

  const copied: CopiedMessage[] = [];
  await deps.db.transaction(async (tx) => {
    let after: { timestamp: string; id: string } | null = null;
    for (;;) {
      const page = await readPage(deps, prefix, after);
      if (page.length === 0) break;
      copied.push(...(await copyPage(deps, tx, page, input.targetThreadId, newToolCallIds)));
      if (page.length < COPY_PAGE) break;
      const last = page[page.length - 1];
      after = { timestamp: last.timestamp, id: last.id };
    }
  });
  return { ok: true, messages: copied };
}
