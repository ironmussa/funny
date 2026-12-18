/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 * @domain emits: agent:turn-ended
 *
 * A turn that ended at the agent's maximum number of turns (`error_max_turns`)
 * is not a failure of the work: funny continues the same session on its own,
 * a few times in a row, instead of ending the run and waiting for the user's
 * Continue. The thread stays `running` meanwhile, like a held turn, so nothing
 * that waits on it (a factory step, a pipeline) sees a failure in between.
 */

import type { CLIMessage } from '@funny/core/agents';
import { AUTO_CONTINUE_MESSAGE_AUTHOR, type AgentModel, type PermissionMode } from '@funny/shared';

import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import { startAgent } from '../agent-runner-control.js';
import type { IThreadManager } from '../server-interfaces.js';
import { resolveThreadCwd } from '../thread-context.js';
import { threadEventBus } from '../thread-event-bus.js';
import type { MessageHandlerContext } from './context.js';
import { decodeUnicodeEscapes, knownStage } from './helpers.js';

const NS = 'agent-message';

/** How many times in a row funny continues a thread past its turn limit before it fails. */
export const MAX_AUTO_CONTINUES = 3;

/** The prompt of a continuation; the UI shows it as a divider, not as a user card. */
export const AUTO_CONTINUE_PROMPT =
  'You reached the maximum number of turns for one run. Continue where you left off.';

/** Continuations in a row per thread; any other end of a turn clears it. */
const continuesInARow = new Map<string, number>();

/** What decides a continuation, all read by `handleResult` from the stored run. */
export interface MaxTurnsEnd {
  /** The status the result would end the run with. */
  finalStatus: string;
  /** A question or permission waits for the user: they answer, not funny. */
  waitingForUser: boolean;
  /** A provider error ended the turn: continuing would hit it again. */
  providerError: boolean;
}

/**
 * Whether this result is a turn limit funny continues past, and counts it.
 * Any other result clears the count, so each run of the user's gets its own.
 */
function takeMaxTurnsContinuation(threadId: string, subtype: string, end: MaxTurnsEnd): boolean {
  const atLimit =
    subtype === 'error_max_turns' &&
    end.finalStatus === 'failed' &&
    !end.waitingForUser &&
    !end.providerError;
  const done = continuesInARow.get(threadId) ?? 0;
  if (!atLimit || done >= MAX_AUTO_CONTINUES) {
    continuesInARow.delete(threadId);
    return false;
  }
  continuesInARow.set(threadId, done + 1);
  return true;
}

/** Forget a thread's count (the continuation could not start). */
export function forgetMaxTurnsContinuation(threadId: string): void {
  continuesInARow.delete(threadId);
}

type StoredThread = NonNullable<Awaited<ReturnType<IThreadManager['getThread']>>>;

/**
 * For a turn that ended at the turn limit (and not past `MAX_AUTO_CONTINUES` in
 * a row): end the turn without ending the run, then start the agent again in
 * the same session with a continuation prompt. Answers false for any other
 * result, or when the continuation could not start: the caller then ends the
 * run as before (failed, for a turn limit).
 */
export async function continueAfterMaxTurns(
  ctx: MessageHandlerContext,
  threadId: string,
  msg: CLIMessage & { type: 'result' },
  thread: StoredThread | undefined,
  end: MaxTurnsEnd,
): Promise<boolean> {
  if (!takeMaxTurnsContinuation(threadId, msg.subtype, end)) return false;
  if (!thread) {
    forgetMaxTurnsContinuation(threadId);
    return false;
  }
  const cwd = await continuationCwd(ctx, thread);
  if (cwd === null) {
    forgetMaxTurnsContinuation(threadId);
    return false;
  }

  log.info('Turn limit reached: continuing the session', {
    namespace: NS,
    threadId,
    projectId: thread.projectId,
    numTurns: String(msg.num_turns ?? 0),
    continuation: String(continuesInARow.get(threadId) ?? 0),
  });
  metric('thread.max_turns_continue', 1, { unit: '1', type: 'sum' });

  await ctx.threadManager.updateThread(threadId, { cost: msg.total_cost_usd });
  // The run's real end emits `agent:completed`, once.
  ctx.state.completedEmitted.delete(threadId);
  threadEventBus.emit('agent:turn-ended', {
    threadId,
    projectId: thread.projectId,
    userId: thread.userId,
    worktreePath: thread.worktreePath ?? null,
    cwd,
  });
  // `held`: the browser closes the streamed turn and keeps the thread running.
  await ctx.emitWS(threadId, 'agent:result', {
    result: msg.result ? decodeUnicodeEscapes(msg.result) : msg.result,
    cost: msg.total_cost_usd,
    duration: msg.duration_ms,
    status: 'running',
    stage: knownStage(thread.stage),
    held: true,
  });

  // The runner's prompt, marked so the UI shows a divider instead of a user card.
  await ctx.threadManager.insertMessage({
    threadId,
    role: 'user',
    content: AUTO_CONTINUE_PROMPT,
    model: thread.model,
    permissionMode: thread.permissionMode,
    author: AUTO_CONTINUE_MESSAGE_AUTHOR,
  });
  const started = await startAgent(
    threadId,
    AUTO_CONTINUE_PROMPT,
    cwd,
    // SAFETY: the thread's model was validated as an AgentModel when the thread
    // was created or a message changed it; the stored row types it as a string.
    thread.model as AgentModel,
    // SAFETY: as for the model, a permission mode stored from a validated request.
    thread.permissionMode as PermissionMode,
    undefined,
    undefined,
    undefined,
    thread.provider,
    undefined,
    true, // skipMessageInsert: the marked message above is the turn's prompt
  );
  if (started.isErr()) {
    log.error('Continuation after the turn limit did not start', {
      namespace: NS,
      threadId,
      error: started.error.message,
    });
    forgetMaxTurnsContinuation(threadId);
    return false;
  }
  return true;
}

/** Where the thread's agent runs, or null (logged) when it cannot be resolved. */
async function continuationCwd(
  ctx: MessageHandlerContext,
  thread: StoredThread,
): Promise<string | null> {
  const project = thread.projectId ? await ctx.getProject(thread.projectId) : undefined;
  const cwd = resolveThreadCwd(
    {
      id: thread.id,
      userId: thread.userId,
      isScratch: !!thread.isScratch,
      mode: thread.mode === 'worktree' ? 'worktree' : 'local',
      worktreePath: thread.worktreePath ?? undefined,
    },
    project ?? null,
  );
  if (cwd.isOk()) return cwd.value;
  log.warn('No working directory to continue the thread in', {
    namespace: NS,
    threadId: thread.id,
    error: cwd.error.message,
  });
  return null;
}
