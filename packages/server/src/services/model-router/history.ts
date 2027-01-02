/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: supporting
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * What the router reads of a thread, and the one thing it writes: the chosen
 * model on the message that asked for it. That message is also the record of
 * the decision, so the next turn knows the model this one ran on.
 */
import { parseStoredJson } from '@funny/shared/json-validation';
import { AUTO_MODEL } from '@funny/shared/models';
import { and, desc, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';

import { db, dbAll, dbGet, dbRun } from '../../db/index.js';
import * as schema from '../../db/schema.js';
import { tierOfModel, type Tier } from './policy.js';
import type { RoutingMessage } from './protocol.js';

/** The calls Switchyard's signals look at, and room for the ones it skips. */
const RECENT_CALLS = 20;
/** Its start tells how a call went; whole outputs can be megabytes. */
const KEPT_TEXT = 2_000;

const toolInput = z.record(z.string(), z.json());
const FAILED_OUTPUT = /^\s*(<tool_use_error>|Exit code [1-9]|Error:)/;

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
          is_error: FAILED_OUTPUT.test(output ?? ''),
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

/** The tier of the last turn whose model is known; undefined on a thread's first one. */
export async function previousTier(threadId: string): Promise<Tier | undefined> {
  const { messages } = schema;
  const row = await dbGet(
    db
      .select({ model: messages.model })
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
  );
  return row?.model ? tierOfModel(row.model) : undefined;
}

/** Put the chosen model on the newest user message, when it asked for the automatic one. */
export async function recordRoutedModel(threadId: string, model: string): Promise<boolean> {
  const { messages } = schema;
  const newest = await dbGet(
    db
      .select({ id: messages.id, model: messages.model })
      .from(messages)
      .where(and(eq(messages.threadId, threadId), eq(messages.role, 'user')))
      .orderBy(desc(messages.timestamp))
      .limit(1),
  );
  if (newest?.model !== AUTO_MODEL) return false;
  await dbRun(
    db
      .update(messages)
      .set({ model })
      .where(and(eq(messages.id, newest.id), eq(messages.model, AUTO_MODEL))),
  );
  return true;
}
