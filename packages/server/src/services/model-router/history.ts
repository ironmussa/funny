/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: supporting
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * What the router reads of a thread, and the chosen model on the message that
 * asked for it, which shows it to the user. How each turn went is in
 * `turn-log.ts`.
 */
import type { AutoModelLevel, AutoModelLevels } from '@funny/shared/contracts/auto-model';
import { parseStoredJson } from '@funny/shared/json-validation';
import { AUTO_MODEL } from '@funny/shared/models';
import { and, desc, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';

import { db, dbAll, dbGet, dbRun } from '../../db/index.js';
import * as schema from '../../db/schema.js';
import { levelOfModel } from './policy.js';
import type { RoutingMessage } from './protocol.js';
import { isFailedOutput } from './tool-output.js';
import { lastTurn } from './turn-log.js';

/** The calls Switchyard's signals look at, and room for the ones it skips. */
const RECENT_CALLS = 20;
/** Its start tells how a call went; whole outputs can be megabytes. */
const KEPT_TEXT = 2_000;

const toolInput = z.record(z.string(), z.json());

export interface RecentCall {
  id: string;
  name: string;
  input: string | null;
  output: string | null;
}

/** A long input was cut, so it may not parse: the call still counts. */
function parsedInput(input: string | null): z.infer<typeof toolInput> {
  const parsed = parseStoredJson(toolInput, input ?? '{}');
  return parsed.ok ? parsed.value : {};
}

/** The thread's last tool calls and the prompt, as Switchyard's messages. */
export function toRoutingMessages(calls: readonly RecentCall[], prompt: string): RoutingMessage[] {
  const messages = calls.flatMap(({ id, name, input, output }): RoutingMessage[] => [
    {
      role: 'assistant',
      content: [
        {
          type: 'tool_call',
          id,
          name,
          arguments: parsedInput(input),
        },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool_result',
          tool_call_id: id,
          content: [{ type: 'text', text: output ?? '' }],
          is_error: isFailedOutput(output),
        },
      ],
    },
  ]);
  return [...messages, { role: 'user', content: [{ type: 'text', text: prompt }] }];
}

/** The agent's last finished tool calls, oldest first, without its sub-agents'. */
export async function recentToolCalls(threadId: string): Promise<RecentCall[]> {
  const { messages, toolCalls } = schema;
  const rows = await dbAll(
    db
      .select({
        id: toolCalls.id,
        name: toolCalls.name,
        input: sql<string | null>`substr(${toolCalls.input}, 1, ${KEPT_TEXT})`,
        output: sql<string | null>`substr(${toolCalls.output}, 1, ${KEPT_TEXT})`,
      })
      .from(toolCalls)
      .innerJoin(messages, eq(toolCalls.messageId, messages.id))
      .where(
        and(
          eq(messages.threadId, threadId),
          isNull(toolCalls.parentToolCallId),
          isNotNull(toolCalls.output),
        ),
      )
      .orderBy(desc(messages.timestamp))
      .limit(RECENT_CALLS),
  );
  return rows.reverse();
}

/** What a choice needs of the thread itself. */
export interface RoutedThread {
  userId: string;
  provider: string;
  cost: number;
}

export async function routedThread(threadId: string): Promise<RoutedThread | undefined> {
  const { threads } = schema;
  return dbGet(
    db
      .select({ userId: threads.userId, provider: threads.provider, cost: threads.cost })
      .from(threads)
      .where(eq(threads.id, threadId)),
  );
}

/**
 * The level of the last turn: the one chosen for it, or the one of the model
 * the user picked by hand since, which ran on the thread's `provider`.
 * Undefined on a thread's first turn.
 */
export async function previousLevel(
  threadId: string,
  levels: AutoModelLevels,
  provider: string,
): Promise<AutoModelLevel | undefined> {
  const { messages } = schema;
  const [turn, message] = await Promise.all([
    lastTurn(threadId),
    dbGet(
      db
        .select({ id: messages.id, model: messages.model, timestamp: messages.timestamp })
        .from(messages)
        .where(
          and(
            eq(messages.threadId, threadId),
            eq(messages.role, 'user'),
            isNotNull(messages.model),
            ne(messages.model, AUTO_MODEL),
          ),
        )
        .orderBy(desc(messages.timestamp))
        .limit(1),
    ),
  ]);
  const isNewest =
    !message || turn?.messageId === message.id || (turn && turn.startedAt >= message.timestamp);
  if (turn && isNewest) return turn.level;
  return message?.model ? levelOfModel({ provider, model: message.model }, levels) : undefined;
}

/**
 * Put the chosen model on the newest user message, when it asked for the
 * automatic one. Answers that message's id, or null when there was nothing to mark.
 */
export async function recordRoutedModel(threadId: string, model: string): Promise<string | null> {
  const { messages } = schema;
  const newest = await dbGet(
    db
      .select({ id: messages.id, model: messages.model })
      .from(messages)
      .where(and(eq(messages.threadId, threadId), eq(messages.role, 'user')))
      .orderBy(desc(messages.timestamp))
      .limit(1),
  );
  if (newest?.model !== AUTO_MODEL) return null;
  await dbRun(
    db
      .update(messages)
      .set({ model })
      .where(and(eq(messages.id, newest.id), eq(messages.model, AUTO_MODEL))),
  );
  return newest.id;
}
