/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * Waiting for an agent step's thread to finish, for the issue factory and for
 * workflow runs (change
 * factory-flow-execution, tasks 3.1 / 3.4). The source of truth is the thread's
 * persisted status in the server DB, which the runner writes. A waiter re-reads
 * it when the runner's terminal signal arrives (`signalThreadTerminal`, called
 * from `notifyTerminalStatusPersisted`) and on a slow poll, so a signal lost to a
 * restart or a race costs at most one poll interval.
 *
 * A thread that no longer exists, or that has run for longer than `staleMs`
 * without finishing, fails its step instead of holding the run forever.
 *
 * A runner interruption is not an outcome (`interrupted`: the runner, or the
 * server, restarted under a running agent). The waiter keeps waiting, however
 * long the runner is away, and reads the turn that the resume runs. The runner
 * resumes its interrupted threads when it starts (`funny:auto-resume`); when
 * it did not within `WAKE_GRACE_MS`, the wait's `resume` hook sends the
 * thread a follow-up on its owner's runner, retried at every look while that
 * runner cannot take it. The stale limit counts from the thread's latest
 * (re)start, never across a time it spent interrupted. The one way out is a
 * crash loop: `MAX_RUNNER_INTERRUPTIONS` interruptions in a row with no agent
 * message between them fail the step (`RUNNER_CRASH_LOOP_REASON`), since
 * resuming again would likely take the runner down again. The count is read
 * from the thread's stored messages (the resume prompts since the agent's last
 * message), so it survives a server restart.
 *
 * A finished turn is not always a finished agent: an agent that started a
 * background job or scheduled a watcher ends its turn and is woken later. A
 * `completed` thread with such a wake outstanding still counts as running
 * (`awaitsWake`), so the flow does not move on (and remove the checkout) under
 * an agent that is about to continue. So does one with a message it has not
 * answered yet (`awaitsInput`): one still in the thread's queue, or a user
 * message newer than its last finish (the queue just handed it over). A
 * follow-up sent while the agent was running waits in that queue, and the end
 * of the running turn is not the end of the follow-up (#449).
 *
 * The other way round, a finished agent is not always a finished turn: the
 * Claude CLI holds the turn open while a shell job it put in the background
 * still runs, and a job that never ends (a bare `wait` inside the read-only
 * sandbox waits for the sandbox's own proxies) keeps the thread `running` after
 * the agent wrote its answer. A waiter created with `quietAnswerMs` reports such
 * a thread as `idle` once its newest message is an answer (text, no tool call)
 * that nothing followed for that long; the caller decides what to do with it.
 *
 * A turn cut by the provider account's usage limit is not an outcome either
 * (openspec factory-account-limit-pause, D2): its thread ends `failed` with
 * `errorReason: 'account_limit'` on its stored result. With the wait's
 * `accountLimit` hooks, the waiter notes the limit (the hooks open or extend
 * the account's pause and say so on the run), waits until the hooks let it go
 * on (the pause lifted, or this run is the pause's probe), and then sends the
 * thread `ACCOUNT_LIMIT_CONTINUE_PROMPT` and waits for that turn. A continued
 * turn that runs `probeWindowMs`, or finishes, without the limit got past it
 * (`passed`). A restarted server's wait finds the same failed thread and
 * waits again, so nothing here depends on memory across a restart.
 *
 * A failed turn's reason is the error its runner stored for that turn
 * (`dbReadFailure`). The runner writes the status before it sends the event
 * with the error, so a failed thread without one is read a few times more
 * before the step says that no cause was reported.
 */

import { refusedConnectionsIn, type RefusedConnection } from '@funny/core/agents';
import { AUTO_RESUME_MESSAGE_AUTHOR } from '@funny/shared';
import { sleep as interruptibleSleep } from '@funny/shared/async';
import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, desc, eq, gt, gte, inArray, like, ne, or } from 'drizzle-orm';
import type { Result } from 'neverthrow';
import { z } from 'zod';

import { db } from '../../db/index.js';
import {
  jobs,
  messageQueue,
  messages,
  threadEvents,
  threads,
  toolCalls,
  watchers,
} from '../../db/schema.js';
import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';

export type ThreadOutcome = {
  status:
    | 'completed'
    | 'failed'
    | 'stopped'
    /** Never from `createThreadWaits`: a runner interruption is waited through. */
    | 'interrupted'
    | 'missing'
    | 'stale'
    | 'cancelled'
    /** Still running, but its agent answered and went quiet (`quietAnswerMs`). */
    | 'idle';
  /** The agent's last message, for a completed or idle thread. */
  output?: string;
  /** Why the step failed, when the thread itself did not say. */
  reason?: string;
};

/** The outcome of a wait whose run was stopped. */
const CANCELLED: ThreadOutcome = { status: 'cancelled', reason: 'The run was stopped.' };

/** The statuses that end a step's turn. `interrupted` is not one: the thread is resumed. */
const TERMINAL = new Set(['completed', 'failed', 'stopped']);

/** Interruptions in a row, with no agent message between them, that fail the step. */
const MAX_RUNNER_INTERRUPTIONS = 3;

/** Why a step whose agent keeps taking its runner down fails. */
export const RUNNER_CRASH_LOOP_REASON = `The runner was interrupted ${MAX_RUNNER_INTERRUPTIONS} times in a row without progress from the agent; resuming again would likely repeat it.`;

/**
 * The follow-up the factory sends to resume a thread its runner interrupted
 * and did not resume. Fixed text: the waiter counts it, like the runner's own
 * `funny:auto-resume` prompt, as one resume (`dbReadInterruptions`).
 */
export const FACTORY_RESUME_PROMPT =
  'The runner was interrupted while you were working on this step. Continue where you left off.';

/**
 * The follow-up that continues a thread the account usage limit cut, once the
 * limit lifted. Fixed text: the agent checks its working tree before it goes on.
 */
export const ACCOUNT_LIMIT_CONTINUE_PROMPT =
  'Your account usage limit interrupted you while you were working on this step, and it has reset. Check the state of your working tree, then continue where you left off.';

/** How long a continued turn runs without the limit before the limit counts as lifted. */
const PROBE_WINDOW_MS = 90 * 1000;

/** How far the runner's clock may be behind the server's when a resume is matched to its interruption. */
const RESUME_CLOCK_SLACK_MS = 60 * 1000;

/** How many times, and how far apart, a failed turn without an error is read again. */
const FAILURE_REREADS = 5;
const FAILURE_REREAD_MS = 1000;

/**
 * A failed turn nothing explains. It starts as every plain failure does:
 * `scripts/factory-failures.ts` groups runs by those words.
 */
const NO_CAUSE_REASON =
  'The agent thread ended failed and no cause was reported. Open the thread to see what happened, then retry the run.';

/** How often a waiter re-reads the thread without a signal. */
const POLL_MS = 30 * 1000;
/** A thread running this long is treated as lost. */
const THREAD_STALE_MS = 24 * 60 * 60 * 1000;

export interface ThreadRecord {
  status: string;
  createdAt: string;
  /** When its agent last finished; reset when a follow-up runs it again. */
  completedAt?: string | null;
}

/**
 * Waiting on a follow-up: the thread's `completedAt` before it was sent. The
 * run it starts counts as finished only once `completedAt` differs — a
 * compare, not a clock check, so the runner's clock does not matter.
 */
export interface WaitAfter {
  completedAt: string | null;
  /** When the follow-up was sent: the stale limit counts from here. */
  sentAt: string;
}

/** Something that wakes a thread's agent after its turn ended: a job or a watcher. */
export interface WakeSource {
  /** Still due: a running job, a pending watcher. */
  live: boolean;
  /** When it last changed: for one that ended, when its wake was due to start. */
  updatedAt: string;
}

/** How long after a job ended (or a watcher fired) its wake may take to start the agent. */
export const WAKE_GRACE_MS = 2 * 60 * 1000;

/**
 * Whether a finished thread is about to run again: a wake source is still due,
 * or one ended after the thread's last finish less than `graceMs` ago (its wake
 * is starting). The grace bounds a wake that failed to start the agent.
 */
function awaitsWake(
  thread: Pick<ThreadRecord, 'completedAt'>,
  sources: WakeSource[],
  now: number,
  graceMs = WAKE_GRACE_MS,
): boolean {
  const finishedAt = thread.completedAt ? Date.parse(thread.completedAt) : 0;
  return sources.some((source) => {
    if (source.live) return true;
    const at = Date.parse(source.updatedAt);
    return at > finishedAt && now - at < graceMs;
  });
}

/**
 * Whether a finished thread has a message it has not answered: still queued,
 * or written after its last finish. Held at most `graceMs` after that finish:
 * a queued message starts the agent within seconds once the turn ends, so one
 * that never does (a queue that failed to drain) does not hold the run forever.
 */
function awaitsInput(
  thread: Pick<ThreadRecord, 'completedAt'>,
  pendingInput: boolean,
  now: number,
  graceMs = WAKE_GRACE_MS,
): boolean {
  if (!pendingInput || !thread.completedAt) return false;
  return now - Date.parse(thread.completedAt) < graceMs;
}

/** The thread's newest message, for the quiet-answer check. */
export interface ThreadActivity {
  messageId: string;
  /** When it was written. */
  at: string;
  /** An assistant message with text and no tool call: an answer, not a step. */
  answered: boolean;
}

/** How long a read-only role's answer may sit in a thread that does not finish. */
export const ROLE_QUIET_ANSWER_MS = 10 * 60 * 1000;

/** An answer other than `before`, written before `since` (ms) with nothing after it. */
function wentQuiet(activity: ThreadActivity | null, before: string | null, since: number): boolean {
  if (!activity?.answered || activity.messageId === before) return false;
  return Date.parse(activity.at) < since;
}

export interface ThreadWaitsDeps {
  readThread?: (threadId: string) => Promise<ThreadRecord | null>;
  /** The thread's jobs and watchers that wake its agent; none by default in tests. */
  readWakeSources?: (threadId: string) => Promise<WakeSource[]>;
  /** Whether the thread has a message its agent has not answered since `completedAt`. */
  readPendingInput?: (threadId: string, completedAt: string) => Promise<boolean>;
  readOutput?: (threadId: string) => Promise<string>;
  /** Why the thread's last turn failed, when its runner said; `since`: when its follow-up was sent. */
  readFailure?: (threadId: string, since?: string) => Promise<string | null>;
  /** The thread's newest message; read only when `quietAnswerMs` is set. */
  readActivity?: (threadId: string) => Promise<ThreadActivity | null>;
  /** The thread's resumes since its agent's last message (the crash-loop count). */
  readInterruptions?: (threadId: string) => Promise<InterruptionHistory>;
  /** The account usage limit the thread's last turn ended on, or null. */
  readAccountLimit?: (threadId: string) => Promise<ThreadAccountLimit | null>;
  /** How long a continued turn runs without the limit before the limit counts as lifted. */
  probeWindowMs?: number;
  /** Report a running thread whose answer went quiet for this long as `idle`; off when unset. */
  quietAnswerMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  pollMs?: number;
  staleMs?: number;
  /** How long an interrupted thread waits for its runner's resume before the factory resumes it. */
  resumeGraceMs?: number;
}

/** The runner interruptions of a thread since its agent's last message. */
export interface InterruptionHistory {
  /** Resume prompts (the runner's and the factory's) written after the agent's last message. */
  resumesSinceProgress: number;
  /** When the newest of those was written; null: none. */
  lastResumeAt: string | null;
}

/** What a wait does about its thread's runner interruptions; without it, it only waits. */
export interface InterruptionHooks {
  /** Resume the thread with a follow-up on its owner's runner (never another runner). */
  resume(threadId: string): Promise<Result<void, string>>;
  /** The run says (true) or stops saying (false) that it waits for the runner. */
  waitingForRunner?(waiting: boolean): Promise<void>;
  /** Stop the thread whose interruptions failed the step (a crash loop the runner resumed). */
  stop?(threadId: string): Promise<void>;
  /** Wait through the account usage limit instead of failing (factory-account-limit-pause). */
  accountLimit?: AccountLimitHooks;
}

/** The account usage limit a thread's last turn ended on (its stored `agent:result`). */
export interface ThreadAccountLimit {
  /** The thread's agent provider: whose login hit the limit. */
  provider: string;
  /** When the provider said it resets (ISO 8601), or null when unknown. */
  resetsAt: string | null;
  window: string | null;
}

/**
 * What a wait does about an account usage limit (openspec
 * factory-account-limit-pause); without them a limit fails the step as any
 * failed turn does.
 */
export interface AccountLimitHooks {
  /** The turn ended on the limit: open or extend the account's pause, say it on the run. */
  hit(limit: ThreadAccountLimit): Promise<void>;
  /** Whether the thread may go on now: the pause lifted, or this run is its probe. */
  mayContinue(limit: ThreadAccountLimit): Promise<boolean>;
  /** Send `ACCOUNT_LIMIT_CONTINUE_PROMPT` on the owner's runner, and stop saying it on the run. */
  continue(threadId: string): Promise<Result<void, string>>;
  /** A continued turn got past the limit: lift the pause when this run is its probe. */
  passed(limit: ThreadAccountLimit): Promise<void>;
}

/** One wait's memory across its looks. */
interface WaitState {
  after?: WaitAfter;
  /** The newest message at the first look of a follow-up wait (`undefined`: not looked yet). */
  before?: string | null;
  hooks?: InterruptionHooks;
  /** What the run last said about the runner: unset until the wait first said it. */
  shownWaiting?: boolean;
  /** When this wait last sent a resume (ms): a resume the runner has not stored yet. */
  resumedAt?: number;
  /** Resume failures logged: a runner away for days logs its first one only. */
  resumeFailures?: number;
  /** The limit the thread's turn ended on, and that turn's finish: noted once per turn. */
  limit?: { seen: ThreadAccountLimit; turn: string };
  /** A continued turn not judged yet: when it was sent, and since when it runs (ms). */
  continued?: { sentAt: number; runningSince?: number };
  /** Continue failures logged: the first is the news. */
  continueFailures?: number;
}

const waiters = new Map<string, Set<() => void>>();

/** Wake every waiter of `threadId`: its terminal status was just persisted. */
export function signalThreadTerminal(threadId: string): void {
  for (const wake of waiters.get(threadId) ?? []) wake();
}

/** Whether a flow is waiting on the thread in this process (tests, diagnostics). */
export function isWaitingOn(threadId: string): boolean {
  return (waiters.get(threadId)?.size ?? 0) > 0;
}

async function dbReadThread(threadId: string): Promise<ThreadRecord | null> {
  const [row] = await db
    .select({
      status: threads.status,
      createdAt: threads.createdAt,
      completedAt: threads.completedAt,
    })
    .from(threads)
    .where(eq(threads.id, threadId));
  return row ?? null;
}

/** A job that ended wakes the agent; a cancelled one does not. */
const JOB_WAKES = ['running', 'exited', 'failed', 'killed'];
/** A watcher wakes the agent while pending, and when it fires. */
const WATCHER_WAKES = ['pending', 'fired'];

async function dbReadWakeSources(threadId: string): Promise<WakeSource[]> {
  const [jobRows, watcherRows] = await Promise.all([
    db
      .select({ status: jobs.status, kind: jobs.kind, updatedAt: jobs.updatedAt })
      .from(jobs)
      // An agent task (the agent CLI's own background task) wakes nothing of
      // funny's: the agent's process waits for it and ends with it.
      .where(
        and(
          eq(jobs.threadId, threadId),
          inArray(jobs.status, JOB_WAKES),
          ne(jobs.kind, 'agent_task'),
        ),
      ),
    db
      .select({ status: watchers.status, updatedAt: watchers.updatedAt })
      .from(watchers)
      .where(and(eq(watchers.threadId, threadId), inArray(watchers.status, WATCHER_WAKES))),
  ]);
  return [
    // A service (an emulator, a dev server) runs until stopped: only its end is a wake.
    ...jobRows.map((row) => ({
      live: row.status === 'running' && row.kind !== 'service',
      updatedAt: row.updatedAt,
    })),
    ...watcherRows.map((row) => ({ live: row.status === 'pending', updatedAt: row.updatedAt })),
  ];
}

async function dbReadPendingInput(threadId: string, completedAt: string): Promise<boolean> {
  const [queued] = await db
    .select({ id: messageQueue.id })
    .from(messageQueue)
    .where(eq(messageQueue.threadId, threadId))
    .limit(1);
  if (queued) return true;
  const [newer] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.threadId, threadId),
        eq(messages.role, 'user'),
        gt(messages.timestamp, completedAt),
      ),
    )
    .limit(1);
  return !!newer;
}

async function dbReadActivity(threadId: string): Promise<ThreadActivity | null> {
  const [row] = await db
    .select({
      id: messages.id,
      role: messages.role,
      content: messages.content,
      at: messages.timestamp,
    })
    .from(messages)
    .where(eq(messages.threadId, threadId))
    .orderBy(desc(messages.timestamp))
    .limit(1);
  if (!row) return null;
  const [call] = await db
    .select({ id: toolCalls.id })
    .from(toolCalls)
    .where(eq(toolCalls.messageId, row.id))
    .limit(1);
  const answered = row.role === 'assistant' && row.content.trim().length > 0 && !call;
  return { messageId: row.id, at: row.at, answered };
}

/**
 * The thread's resume prompts written after its agent's last message: the
 * runner's (`funny:auto-resume`) and the factory's (`FACTORY_RESUME_PROMPT`).
 */
async function dbReadInterruptions(threadId: string): Promise<InterruptionHistory> {
  const progress = await newestAssistantMessage(threadId);
  const resumes = await db
    .select({ at: messages.timestamp })
    .from(messages)
    .where(
      and(
        eq(messages.threadId, threadId),
        eq(messages.role, 'user'),
        or(
          eq(messages.author, AUTO_RESUME_MESSAGE_AUTHOR),
          eq(messages.content, FACTORY_RESUME_PROMPT),
        ),
        progress ? gt(messages.timestamp, progress.timestamp) : undefined,
      ),
    )
    .orderBy(desc(messages.timestamp));
  return { resumesSinceProgress: resumes.length, lastResumeAt: resumes[0]?.at ?? null };
}

/**
 * Whether a commit pushed to the run's branch by someone else may be fetched
 * and run for this thread: only where it runs isolated in a sandbox. On a host
 * runner that commit's setup and tests would run as the enabler.
 */
export async function runsPushedCommits(threadId: string): Promise<boolean> {
  const [row] = await db
    .select({ runtime: threads.runtime })
    .from(threads)
    .where(eq(threads.id, threadId));
  return row?.runtime === 'sandbox';
}

/** The thread's newest assistant message: its text and when it was written. */
async function newestAssistantMessage(
  threadId: string,
): Promise<{ content: string; timestamp: string } | undefined> {
  const [row] = await db
    .select({ content: messages.content, timestamp: messages.timestamp })
    .from(messages)
    .where(and(eq(messages.threadId, threadId), eq(messages.role, 'assistant')))
    .orderBy(desc(messages.timestamp))
    .limit(1);
  return row;
}

/** The thread's last assistant message, or null when it has none. */
export async function lastThreadMessage(threadId: string): Promise<string | null> {
  return (await newestAssistantMessage(threadId))?.content ?? null;
}

const AGENT_ERROR_SCHEMA = z.object({ error: z.string() });

/** The `error` of the thread's newest `eventType` event, stored at `since` or later; null without one. */
async function newestEventError(
  threadId: string,
  eventType: string,
  since?: string,
): Promise<string | null> {
  const [row] = await db
    .select({ data: threadEvents.data })
    .from(threadEvents)
    .where(
      and(
        eq(threadEvents.threadId, threadId),
        eq(threadEvents.eventType, eventType),
        since ? gte(threadEvents.createdAt, since) : undefined,
      ),
    )
    .orderBy(desc(threadEvents.createdAt))
    .limit(1);
  if (!row) return null;
  const parsed = parseStoredJson(AGENT_ERROR_SCHEMA, row.data, 'thread_events.data');
  return parsed.ok ? parsed.value.error : null;
}

/**
 * The last error the thread's agent reported (`agent:error`) since `since`, or
 * null: what a failed turn says that its outcome does not.
 */
export async function lastAgentError(threadId: string, since: string): Promise<string | null> {
  return newestEventError(threadId, 'agent:error', since);
}

/**
 * The connections the sandbox refused the thread's commands since `since`
 * (openspec factory-definition-and-measurement, D3): read from the tool
 * results that carry Claude Code's `<sandbox_violations>` block. Each host
 * and port once, in the order first refused.
 */
export async function refusedConnectionsSince(
  threadId: string,
  since: string,
): Promise<RefusedConnection[]> {
  const rows = await db
    .select({ output: toolCalls.output })
    .from(toolCalls)
    .innerJoin(messages, eq(toolCalls.messageId, messages.id))
    .where(
      and(
        eq(messages.threadId, threadId),
        gte(messages.timestamp, since),
        like(toolCalls.output, '%<sandbox_violations>%'),
      ),
    )
    .orderBy(messages.timestamp);
  const seen = new Map<string, RefusedConnection>();
  for (const row of rows) {
    for (const refused of refusedConnectionsIn(row.output ?? '')) {
      const key = `${refused.host}:${refused.port ?? ''}`;
      if (!seen.has(key)) seen.set(key, refused);
    }
  }
  return [...seen.values()];
}

/** The most of a failed turn's error a step's failure carries. */
const MAX_FAILURE_CHARS = 300;

/**
 * When the thread's last turn started: its newest prompt, or the end of a
 * background command, which wakes the agent without one. `sentAt` (the
 * follow-up a wait is for) counts when it is later: that turn may have failed
 * before its prompt was stored. The server's clock writes all three, and the
 * events compared with them.
 */
async function lastTurnStart(threadId: string, sentAt?: string): Promise<string | undefined> {
  const [row] = await db
    .select({ at: messages.timestamp })
    .from(messages)
    .where(
      and(
        eq(messages.threadId, threadId),
        or(eq(messages.role, 'user'), eq(messages.author, 'background')),
      ),
    )
    .orderBy(desc(messages.timestamp))
    .limit(1);
  if (!row || !sentAt) return row?.at ?? sentAt;
  return row.at > sentAt ? row.at : sentAt;
}

/**
 * Why the thread's last turn failed, on one line, or null: the error its
 * runner stored with the result (`agent:result`: a provider's refusal such as
 * a usage limit, an API error), else the one of an agent that ended or could
 * not start (`agent:error`), else its worktree setup's (a failed
 * `worktree:created`, openspec worktree-setup-queue, D5: no agent ran). An
 * agent's error of an earlier turn is never the reason of this one.
 */
async function dbReadFailure(threadId: string, sentAt?: string): Promise<string | null> {
  const since = await lastTurnStart(threadId, sentAt);
  const error =
    oneLine(await newestEventError(threadId, 'agent:result', since)) ??
    oneLine(await newestEventError(threadId, 'agent:error', since)) ??
    // Stored after the thread's first prompt or before it: only a follow-up bounds it.
    oneLine(await newestEventError(threadId, 'worktree:created', sentAt));
  if (!error) return null;
  return error.length > MAX_FAILURE_CHARS ? `${error.slice(0, MAX_FAILURE_CHARS - 1)}…` : error;
}

/** `text` with its whitespace collapsed; null when nothing is left. */
function oneLine(text: string | null): string | null {
  return text?.replace(/\s+/g, ' ').trim() || null;
}

const ACCOUNT_LIMIT_RESULT_SCHEMA = z.object({
  errorReason: z.literal('account_limit'),
  accountLimit: z
    .object({ resetsAt: z.string().optional(), window: z.string().optional() })
    .optional(),
});

/** The account usage limit the thread's newest result says ended its turn, or null. */
async function dbReadAccountLimit(threadId: string): Promise<ThreadAccountLimit | null> {
  const [row] = await db
    .select({ data: threadEvents.data })
    .from(threadEvents)
    .where(and(eq(threadEvents.threadId, threadId), eq(threadEvents.eventType, 'agent:result')))
    .orderBy(desc(threadEvents.createdAt))
    .limit(1);
  if (!row) return null;
  // Any other result is not a limit.
  const parsed = parseStoredJson(ACCOUNT_LIMIT_RESULT_SCHEMA, row.data, 'thread_events.data');
  if (!parsed.ok) return null;
  const [thread] = await db
    .select({ provider: threads.provider })
    .from(threads)
    .where(eq(threads.id, threadId));
  return {
    provider: thread?.provider ?? 'claude',
    resetsAt: parsed.value.accountLimit?.resetsAt ?? null,
    window: parsed.value.accountLimit?.window ?? null,
  };
}

/** How a thread's last turn ended, as a role reads it after the fact. */
export interface LastTurn {
  status: string;
  /** The provider account's usage limit cut it (openspec factory-account-limit-pause). */
  accountLimit: boolean;
}

/** How the thread's last turn ended, or null when the thread is gone. */
export async function readLastTurn(threadId: string): Promise<LastTurn | null> {
  const thread = await dbReadThread(threadId);
  if (!thread) return null;
  const limit = thread.status === 'failed' ? await dbReadAccountLimit(threadId) : null;
  return { status: thread.status, accountLimit: limit !== null };
}

/** Why a thread failed, as `wait` reports it: its agent's error, else its setup's. */
export const threadFailureReason = (threadId: string): Promise<string | null> =>
  dbReadFailure(threadId);

const dbReadOutput = async (threadId: string): Promise<string> =>
  (await lastThreadMessage(threadId)) ?? '';

/**
 * The interruptions in a row without an agent message: each resume since the
 * agent's last message followed one, and an interruption not resumed yet
 * counts too. `resumedAt` is the wait's own resume, not stored yet.
 */
function interruptionCount(
  thread: ThreadRecord,
  history: InterruptionHistory,
  resumedAt: number | undefined,
): number {
  if (thread.status !== 'interrupted') return history.resumesSinceProgress;
  const interruptedAt = Date.parse(thread.completedAt ?? thread.createdAt);
  const lastResume = history.lastResumeAt ? Date.parse(history.lastResumeAt) : 0;
  const resumed =
    lastResume >= interruptedAt - RESUME_CLOCK_SLACK_MS || (resumedAt ?? 0) >= interruptedAt;
  return history.resumesSinceProgress + (resumed ? 0 : 1);
}

/**
 * Reads the outcome of a thread whose turn ended. A failed turn nothing
 * explains yet is read again for a few seconds: the runner stores the status
 * first, and that write wakes the wait.
 */
function outcomeReader(
  deps: Required<Pick<ThreadWaitsDeps, 'readOutput' | 'readFailure' | 'sleep'>>,
) {
  async function failureOf(
    threadId: string,
    signal: AbortSignal,
    sentAt: string | undefined,
  ): Promise<string | null> {
    let failure = await deps.readFailure(threadId, sentAt);
    for (let read = 0; !failure && read < FAILURE_REREADS; read += 1) {
      await deps.sleep(FAILURE_REREAD_MS, signal).catch(() => undefined);
      if (signal.aborted) return null;
      failure = await deps.readFailure(threadId, sentAt);
    }
    return failure;
  }

  return async function finished(
    threadId: string,
    thread: ThreadRecord,
    signal: AbortSignal,
    after?: WaitAfter,
  ): Promise<ThreadOutcome> {
    // SAFETY: look() calls this only once finishedAfter held, so status is one of TERMINAL's.
    const status = thread.status as ThreadOutcome['status'];
    if (status === 'completed') return { status, output: await deps.readOutput(threadId) };
    if (status !== 'failed') return { status };
    const failure = await failureOf(threadId, signal, after?.sentAt);
    if (signal.aborted) return CANCELLED;
    return { status, reason: failure ? `The agent thread failed: ${failure}` : NO_CAUSE_REASON };
  };
}

export function createThreadWaits(deps: ThreadWaitsDeps = {}) {
  const readThread = deps.readThread ?? dbReadThread;
  const readOutput = deps.readOutput ?? dbReadOutput;
  const readWakeSources = deps.readWakeSources ?? dbReadWakeSources;
  const readPendingInput = deps.readPendingInput ?? dbReadPendingInput;
  const readActivity = deps.readActivity ?? dbReadActivity;
  const readInterruptions = deps.readInterruptions ?? dbReadInterruptions;
  const readAccountLimit = deps.readAccountLimit ?? dbReadAccountLimit;
  const probeWindowMs = deps.probeWindowMs ?? PROBE_WINDOW_MS;
  const quietAnswerMs = deps.quietAnswerMs;
  const sleep = deps.sleep ?? interruptibleSleep;
  const finished = outcomeReader({
    readOutput,
    readFailure: deps.readFailure ?? dbReadFailure,
    sleep,
  });
  const now = deps.now ?? Date.now;
  const pollMs = deps.pollMs ?? POLL_MS;
  const staleMs = deps.staleMs ?? THREAD_STALE_MS;
  const resumeGraceMs = deps.resumeGraceMs ?? WAKE_GRACE_MS;

  /** The outcome once the thread is settled, or null while it still runs. */
  /** Whether the thread's last finish is a run after the one `after` names. */
  const finishedAfter = (thread: ThreadRecord, after?: WaitAfter) =>
    TERMINAL.has(thread.status) &&
    (after === undefined || (thread.completedAt ?? null) !== after.completedAt);

  /**
   * Running for longer than `staleMs` since it started (or was followed up, or
   * resumed after an interruption). An interrupted thread is never stale: the
   * time it spends waiting for its runner does not count.
   */
  function staleOutcome(
    threadId: string,
    thread: ThreadRecord,
    startedAt: string,
    resumedAt: string | null,
  ): ThreadOutcome | null {
    if (thread.status === 'interrupted') return null;
    const since = Math.max(Date.parse(startedAt), resumedAt ? Date.parse(resumedAt) : 0);
    if (now() - since <= staleMs) return null;
    return {
      status: 'stale',
      reason: `The agent thread ${threadId} did not finish within ${Math.round(staleMs / 3_600_000)} h.`,
    };
  }

  /** A completed turn whose agent a background job, a watcher or an unanswered message will wake. */
  async function wakeDue(threadId: string, thread: ThreadRecord): Promise<boolean> {
    if (thread.status !== 'completed') return false;
    if (awaitsWake(thread, await readWakeSources(threadId), now())) return true;
    if (!thread.completedAt) return false;
    return awaitsInput(thread, await readPendingInput(threadId, thread.completedAt), now());
  }

  /**
   * A running thread whose newest message is an answer nothing followed for
   * `quietAnswerMs`. On a follow-up, the message that was newest at the first
   * look is the previous answer and never counts (a compare, not a clock check).
   */
  async function quietAnswer(
    threadId: string,
    thread: ThreadRecord,
    wait: WaitState,
  ): Promise<ThreadOutcome | null> {
    if (quietAnswerMs === undefined || thread.status !== 'running') return null;
    const activity = await readActivity(threadId);
    if (wait.before === undefined) wait.before = wait.after ? (activity?.messageId ?? null) : null;
    if (!wentQuiet(activity, wait.before, now() - quietAnswerMs)) return null;
    return {
      status: 'idle',
      output: await readOutput(threadId),
      reason: `The agent of thread ${threadId} answered, but its turn did not end within ${Math.round(quietAnswerMs / 60_000)} min.`,
    };
  }

  /** Tell the run whether it waits for the runner, when that changed (best effort). */
  async function showWaiting(wait: WaitState, waiting: boolean): Promise<void> {
    // Cleared once at the first look too: a wait before a server restart may have said it.
    if (!wait.hooks?.waitingForRunner || wait.shownWaiting === waiting) return;
    wait.shownWaiting = waiting;
    await wait.hooks.waitingForRunner(waiting).catch((cause: unknown) =>
      log.warn('Issue factory could not record that a run waits for its runner', {
        namespace: 'factory',
        error: errorMessage(cause),
      }),
    );
  }

  /** Send the factory's resume, once its grace passed; a refusal is retried at the next look. */
  async function resumeInterrupted(
    threadId: string,
    thread: ThreadRecord,
    history: InterruptionHistory,
    wait: WaitState,
  ): Promise<void> {
    const hooks = wait.hooks;
    if (!hooks) return;
    // The interruption, the newest resume prompt, and this wait's own resume: the latest is what the grace counts from.
    const quietSince = Math.max(
      Date.parse(thread.completedAt ?? thread.createdAt),
      history.lastResumeAt ? Date.parse(history.lastResumeAt) : 0,
      wait.resumedAt ?? 0,
    );
    if (now() - quietSince < resumeGraceMs) return;
    const sent = await hooks.resume(threadId);
    if (sent.isOk()) {
      wait.resumedAt = now();
      wait.resumeFailures = 0;
      log.info('Issue factory resumed a thread its runner interrupted', {
        namespace: 'factory',
        threadId,
      });
      metric('factory.integration_event', 1, {
        unit: '1',
        attributes: { event: 'runner_interruption_resumed' },
      });
      return;
    }
    wait.resumeFailures = (wait.resumeFailures ?? 0) + 1;
    const details = { namespace: 'factory', threadId, error: sent.error };
    // An offline runner refuses every look: the first refusal is the news.
    if (wait.resumeFailures === 1) {
      log.warn('Issue factory could not resume an interrupted thread yet; it retries', details);
    } else log.debug('Issue factory still cannot resume an interrupted thread', details);
  }

  /**
   * A runner interruption is waited through: the step fails only on a crash
   * loop. Null while the wait goes on; the runner's resumes, and the
   * factory's after the grace, run the thread again.
   */
  async function interruption(
    threadId: string,
    thread: ThreadRecord,
    wait: WaitState,
  ): Promise<{ outcome: ThreadOutcome | null; history: InterruptionHistory }> {
    const history = await readInterruptions(threadId);
    const interrupted = thread.status === 'interrupted';
    const count = interruptionCount(thread, history, wait.resumedAt);
    await showWaiting(wait, interrupted);
    if (count >= MAX_RUNNER_INTERRUPTIONS) {
      return { outcome: await crashLoop(threadId, interrupted, count, wait), history };
    }
    if (interrupted) await resumeInterrupted(threadId, thread, history, wait);
    return { outcome: null, history };
  }

  /** Fail the step of an agent that keeps taking its runner down. */
  async function crashLoop(
    threadId: string,
    interrupted: boolean,
    count: number,
    wait: WaitState,
  ): Promise<ThreadOutcome> {
    log.warn('Issue factory failed a step whose agent keeps interrupting its runner', {
      namespace: 'factory',
      threadId,
      interruptions: count,
    });
    metric('factory.integration_event', 1, {
      unit: '1',
      attributes: { event: 'runner_crash_loop' },
    });
    // The runner resumed it again: stop it, or it takes the runner down once more.
    if (!interrupted) await wait.hooks?.stop?.(threadId);
    await showWaiting(wait, false);
    return { status: 'failed', reason: RUNNER_CRASH_LOOP_REASON };
  }

  /**
   * A failed turn the account usage limit cut, with the wait's hooks: noted
   * once per turn, then continued once the hooks allow it. True while the wait
   * goes on; false for any other finish (the step's outcome).
   */
  async function waitsOnLimit(
    threadId: string,
    thread: ThreadRecord,
    wait: WaitState,
  ): Promise<boolean> {
    const hooks = wait.hooks?.accountLimit;
    if (!hooks || thread.status !== 'failed') return false;
    const seen = await readAccountLimit(threadId);
    if (!seen) return false;
    const turn = thread.completedAt ?? thread.createdAt;
    if (wait.limit?.turn !== turn) {
      wait.limit = { seen, turn };
      wait.continued = undefined;
      log.info('Issue factory step waits for the account usage limit', {
        namespace: 'factory',
        threadId,
        provider: seen.provider,
        resetsAt: seen.resetsAt ?? '',
        window: seen.window ?? '',
      });
      await hooks.hit(seen);
    }
    if (!(await hooks.mayContinue(seen))) return true;
    // Before it is sent: a turn that fails at once must not have failed before it.
    const sentAt = new Date(now()).toISOString();
    const sent = await hooks.continue(threadId);
    if (sent.isErr()) {
      wait.continueFailures = (wait.continueFailures ?? 0) + 1;
      const details = { namespace: 'factory', threadId, error: sent.error };
      if (wait.continueFailures === 1) {
        log.warn('Issue factory could not continue a thread after the account limit yet', details);
      } else log.debug('Issue factory still cannot continue a thread after the limit', details);
      return true;
    }
    wait.continueFailures = 0;
    // The continued turn is what the step waits for now.
    wait.after = { completedAt: thread.completedAt ?? null, sentAt };
    wait.before = undefined;
    wait.continued = { sentAt: now() };
    log.info('Issue factory continued a thread after the account usage limit', {
      namespace: 'factory',
      threadId,
    });
    metric('factory.account_limit', 1, { unit: '1', attributes: { transition: 'continued' } });
    return true;
  }

  /** A continued turn that ran the probe window, or finished, without the limit: it got past it. */
  async function judgeContinued(
    thread: ThreadRecord,
    wait: WaitState,
    finishedTurn: boolean,
  ): Promise<void> {
    const continued = wait.continued;
    const limit = wait.limit;
    const hooks = wait.hooks?.accountLimit;
    if (!continued || !limit || !hooks) return;
    // Not taken by the runner yet: the thread still shows the turn the limit cut.
    if (!finishedTurn) {
      if (thread.status !== 'running') return;
      continued.runningSince ??= now();
      if (now() - continued.runningSince < probeWindowMs) return;
    }
    wait.continued = undefined;
    await hooks.passed(limit.seen);
  }

  async function look(
    threadId: string,
    wait: WaitState,
    signal: AbortSignal,
  ): Promise<ThreadOutcome | null> {
    const thread = await readThread(threadId);
    if (!thread) {
      return { status: 'missing', reason: `The agent thread ${threadId} no longer exists.` };
    }
    if (finishedAfter(thread, wait.after) && !(await wakeDue(threadId, thread))) {
      if (await waitsOnLimit(threadId, thread, wait)) return null;
      await judgeContinued(thread, wait, true);
      await showWaiting(wait, false);
      return finished(threadId, thread, signal, wait.after);
    }
    await judgeContinued(thread, wait, false);
    const { outcome, history } = await interruption(threadId, thread, wait);
    if (outcome) return outcome;
    return (
      (await quietAnswer(threadId, thread, wait)) ??
      staleOutcome(threadId, thread, wait.after?.sentAt ?? thread.createdAt, history.lastResumeAt)
    );
  }

  /** Sleep until the poll interval passes, the thread is signalled, or the run stops. */
  async function nap(threadId: string, signal: AbortSignal): Promise<void> {
    const woken = new AbortController();
    const wake = () => woken.abort();
    signal.addEventListener('abort', wake, { once: true });
    const set = waiters.get(threadId) ?? new Set();
    set.add(wake);
    waiters.set(threadId, set);
    try {
      await sleep(pollMs, woken.signal).catch(() => undefined);
    } finally {
      set.delete(wake);
      if (set.size === 0) waiters.delete(threadId);
      signal.removeEventListener('abort', wake);
    }
  }

  return async function waitThread(
    threadId: string,
    signal: AbortSignal,
    after?: WaitAfter,
    hooks?: InterruptionHooks,
  ): Promise<ThreadOutcome> {
    const wait: WaitState = { after, hooks };
    for (;;) {
      if (signal.aborted) return CANCELLED;
      const outcome = await look(threadId, wait, signal);
      if (outcome) return outcome;
      await nap(threadId, signal);
    }
  };
}

export type WaitThread = (
  threadId: string,
  signal: AbortSignal,
  after?: WaitAfter,
  hooks?: InterruptionHooks,
) => Promise<ThreadOutcome>;

/**
 * A read-only role's wait (triage, review). An answer its agent left in a turn
 * that never ended (`idle`) is its answer: the thread is stopped, so nothing
 * keeps running under the checkout, and the role reads it as finished.
 */
export function roleThreadWait(
  wait: WaitThread,
  stop: ((threadId: string) => Promise<void>) | undefined,
  run: { runId: string; repo: string },
): WaitThread {
  return async (threadId, signal, after, hooks) => {
    const outcome = await wait(threadId, signal, after, hooks);
    if (outcome.status !== 'idle') return outcome;
    log.warn('Issue factory took the answer of a role thread whose turn did not end', {
      namespace: 'factory',
      runId: run.runId,
      threadId,
      reason: outcome.reason,
    });
    metric('factory.integration_event', 1, {
      unit: '1',
      attributes: { event: 'role_turn_unclosed', repo: run.repo },
    });
    await stop?.(threadId);
    return { status: 'completed', output: outcome.output };
  };
}
