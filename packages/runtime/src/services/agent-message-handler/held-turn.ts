/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 * @domain emits: agent:turn-ended
 *
 * A turn that ends without ending its run: a command still holds the thread
 * (openspec `thread-running-while-command-holds`), or a queued follow-up is next.
 */

import type { CLIMessage } from '@funny/core/agents';
import { jobHoldsThread } from '@funny/shared/job-kinds';

import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import type { IThreadManager } from '../server-interfaces.js';
import { getServices } from '../service-registry.js';
import { threadEventBus } from '../thread-event-bus.js';
import type { MessageHandlerContext } from './context.js';
import { decodeUnicodeEscapes, knownStage } from './helpers.js';

const NS = 'agent-message';

/**
 * Whether a command of the thread (`funny_run_command`, not a service) still
 * runs, so this turn's end is not the run's. A failed lookup answers false: the
 * run then ends as before instead of staying `running` with nothing to end it.
 */
export async function heldByCommand(threadId: string): Promise<boolean> {
  try {
    // A command that ended during this turn holds it until its wake runs.
    const { hasPendingWake } = await import('../agent-job-manager.js');
    if (hasPendingWake(threadId)) return true;
    // A service (an emulator, a dev server) runs until stopped, and an agent
    // task ended with this run: neither holds (`jobHoldsThread`).
    const running = await getServices().jobs.listRunningJobs();
    return running.some((job) => job.threadId === threadId && jobHoldsThread(job));
  } catch (err) {
    log.warn('Holding command lookup failed', {
      namespace: NS,
      threadId,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * The end of a held turn. The stored status stays `running` and nothing of a
 * finished run happens: no `completedAt`, no stage move, no changed-files
 * summary, no `agent:completed`. The browser still gets `agent:result` (as
 * `running`, `held`) to close the streamed turn.
 */
export async function endHeldTurn(
  ctx: MessageHandlerContext,
  threadId: string,
  msg: CLIMessage & { type: 'result' },
  thread: Awaited<ReturnType<IThreadManager['getThread']>>,
): Promise<void> {
  log.info('Turn ended while a command holds the thread', {
    namespace: NS,
    threadId,
    projectId: thread?.projectId,
  });
  metric('thread.held_turn', 1, { unit: '1', type: 'sum' });
  await ctx.threadManager.updateThread(threadId, { cost: msg.total_cost_usd });
  // The run's real end emits `agent:completed`, once.
  ctx.state.completedEmitted.delete(threadId);

  if (thread) {
    const project = await ctx.getProject(thread.projectId);
    threadEventBus.emit('agent:turn-ended', {
      threadId,
      projectId: thread.projectId,
      userId: thread.userId,
      worktreePath: thread.worktreePath ?? null,
      cwd: thread.worktreePath ?? project?.path ?? '',
    });
  }

  await ctx.emitWS(threadId, 'agent:result', {
    result: msg.result ? decodeUnicodeEscapes(msg.result) : msg.result,
    cost: msg.total_cost_usd,
    duration: msg.duration_ms,
    status: 'running',
    stage: knownStage(thread?.stage),
    held: true,
  });

  // The command may have stopped holding while this turn was ending (it was
  // cancelled between the caller's check and here): nothing else would end the
  // thread. A command that still holds makes this a no-op.
  await settleIfNoLongerHeld(threadId);
}

/** `settleHeldThread`, loaded late: the job manager reaches back to the runner. */
async function settleIfNoLongerHeld(threadId: string): Promise<void> {
  try {
    const { settleHeldThread } = await import('../agent-job-manager.js');
    await settleHeldThread(threadId, 'turn-ended');
  } catch (err) {
    log.warn('Held thread re-check failed', {
      namespace: NS,
      threadId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Whether funny starts the agent again on its own once this turn ends: a
 * queued follow-up (drained on `agent:completed`) the owner did not pause. Then the turn that just
 * ended is not the end of the run, and its result is marked
 * `continuesAutomatically`. A failed lookup answers false: the result is then
 * announced as before. (A running command is not this case: its thread stays
 * `running`, `endHeldTurn`.)
 */
export async function queuedFollowUpIsNext(threadId: string): Promise<boolean> {
  try {
    const next = await getServices().messageQueue.peek(threadId);
    return !!next && (!next.queuePaused || next.sendNow === 1);
  } catch (err) {
    log.warn('Automatic continuation lookup failed', {
      namespace: NS,
      threadId,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}
