/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: supporting
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * The record of every turn the router chose a model for (`auto_model_turns`):
 * what it chose and how the turn ended. The next turn reads its level, and it is
 * what the thresholds and the table of levels can later be tuned with.
 */
import { AUTO_MODEL_LEVELS, type AutoModelLevel } from '@funny/shared/contracts/auto-model';
import { and, asc, desc, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { z } from 'zod';

import { db, dbAll, dbGet, dbRun } from '../../db/index.js';
import * as schema from '../../db/schema.js';
import { isFailedOutput } from './tool-output.js';

/**
 * Why a level was chosen: what the judge said; the message said nothing to
 * judge, the thread was on the strongest level or its agent was stuck; or nobody
 * could judge it.
 */
export type ChoiceReason =
  | 'judged'
  | 'continuation'
  | 'on-top'
  | 'stuck'
  | 'not-installed'
  | 'engine-failed';

/** Who judged a message and what they said of it alone. */
export interface Judgement {
  judgeModel: string;
  judgeVersion: string;
  judgeLevel: AutoModelLevel;
  judgeMs: number;
  /** The local classifier's score. */
  difficulty?: number;
}

/**
 * A turn's states. `replaced`: another turn started before this one was seen to
 * end, as when the agent asked something and the user answered.
 */
const turnState = z.enum(['running', 'completed', 'failed', 'stopped', 'interrupted', 'replaced']);
type TurnState = z.infer<typeof turnState>;

const NEXT_STATES: Record<TurnState, readonly TurnState[]> = {
  running: ['completed', 'failed', 'stopped', 'interrupted', 'replaced'],
  completed: [],
  failed: [],
  stopped: [],
  interrupted: [],
  replaced: [],
};

/** The states a turn can move to `next` from. */
const statesBefore = (next: TurnState): TurnState[] =>
  turnState.options.filter((state) => NEXT_STATES[state].includes(next));

const endState = turnState.exclude(['running', 'replaced']);
const storedLevel = z.enum(AUTO_MODEL_LEVELS);

export interface LoggedTurn {
  messageId: string | null;
  startedAt: string;
  level: AutoModelLevel;
  provider: string;
  model: string;
}

/** The newest turn the router chose a model for. */
export async function lastTurn(threadId: string): Promise<LoggedTurn | undefined> {
  const { autoModelTurns: turns } = schema;
  const row = await dbGet(
    db
      .select()
      .from(turns)
      .where(eq(turns.threadId, threadId))
      .orderBy(desc(turns.startedAt))
      .limit(1),
  );
  const level = storedLevel.safeParse(row?.level);
  return row && level.success ? { ...row, level: level.data } : undefined;
}

export interface NewTurn extends Partial<Judgement> {
  threadId: string;
  messageId: string | null;
  userId: string;
  provider: string;
  model: string;
  level: AutoModelLevel;
  reason: ChoiceReason;
  previousLevel?: AutoModelLevel;
  costBefore: number;
}

/** Record a turn that starts. One still open is over: its thread runs this one now. */
export async function startTurn(turn: NewTurn): Promise<void> {
  const { autoModelTurns: turns } = schema;
  const startedAt = new Date().toISOString();
  await dbRun(
    db
      .update(turns)
      .set({ state: 'replaced', endedAt: startedAt })
      .where(
        and(eq(turns.threadId, turn.threadId), inArray(turns.state, statesBefore('replaced'))),
      ),
  );
  await dbRun(db.insert(turns).values({ ...turn, id: nanoid(), state: 'running', startedAt }));
}

/** What funny shows a provider's own failure as: not a call of the agent, and the turn's state says it. */
const PROVIDER_ERROR = 'ProviderError';
const CHECK_TOOLS = ['funny_run_checks', 'mcp__funny__funny_run_checks'];
/** The first line of a check's summary (`runtime/services/checks/summary.ts`). */
const CHECK_RESULT = /\b(PASSED|FAILED|TIMED OUT) \(exit /;
/** Enough of an output to tell how the call went. */
const OUTPUT_START = 200;

/** What the agent's own tool calls since `startedAt` say about the turn. */
async function toolOutcome(threadId: string, startedAt: string) {
  const { messages, toolCalls } = schema;
  const calls = await dbAll(
    db
      .select({
        name: toolCalls.name,
        output: sql<string | null>`substr(${toolCalls.output}, 1, ${OUTPUT_START})`,
      })
      .from(toolCalls)
      .innerJoin(messages, eq(toolCalls.messageId, messages.id))
      .where(
        and(
          eq(messages.threadId, threadId),
          gte(messages.timestamp, startedAt),
          ne(toolCalls.name, PROVIDER_ERROR),
        ),
      )
      .orderBy(asc(messages.timestamp)),
  );
  const lastCheck = calls
    .filter((call) => CHECK_TOOLS.includes(call.name))
    .map((call) => CHECK_RESULT.exec(call.output ?? '')?.[1])
    .reverse()
    .find((result) => result !== undefined);
  const checks = lastCheck === undefined ? null : lastCheck === 'PASSED' ? 'passed' : 'failed';
  return {
    toolCalls: calls.length,
    failedToolCalls: calls.filter((call) => isFailedOutput(call.output)).length,
    checks,
  };
}

/**
 * Close the thread's open turn, if the router chose its model. A turn that
 * started after `endedAt`, when the status was stored, is not the one that ended.
 */
export async function endTurn(
  threadId: string,
  status: string,
  endedAt = new Date().toISOString(),
): Promise<void> {
  const ended = endState.safeParse(status);
  if (!ended.success) return;
  const { autoModelTurns: turns, threads } = schema;
  const open = await dbGet(
    db
      .select({
        id: turns.id,
        startedAt: turns.startedAt,
        costBefore: turns.costBefore,
        cost: threads.cost,
      })
      .from(turns)
      .innerJoin(threads, eq(turns.threadId, threads.id))
      .where(
        and(
          eq(turns.threadId, threadId),
          eq(turns.state, 'running'),
          lte(turns.startedAt, endedAt),
        ),
      )
      .orderBy(desc(turns.startedAt))
      .limit(1),
  );
  if (!open) return;
  const outcome = await toolOutcome(threadId, open.startedAt);
  await dbRun(
    db
      .update(turns)
      .set({
        ...outcome,
        state: ended.data,
        endedAt,
        cost: Math.max(0, open.cost - open.costBefore),
      })
      .where(and(eq(turns.id, open.id), inArray(turns.state, statesBefore(ended.data)))),
  );
}
