/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 *
 * What a message from another thread does in the receiving thread (openspec
 * thread-to-thread-messages, thread-message-steer): start a turn, wait in the
 * queue and why, or redirect or cut the open turn when its sender asked for it.
 * It never answers the receiver's question or plan, and never cuts a turn whose
 * thinking must not be cut (`followUpNeverCutsTurn`, with the effort the live
 * process runs at: the message brings none).
 */

import type {
  ThreadMessageDelivery,
  ThreadMessageMode,
  ThreadMessageOutcome,
  ThreadMessageQueueReason,
} from '@funny/shared/contracts/thread-messages';
import { errorMessage } from '@funny/shared/errors';

import { log } from '../../lib/logger.js';
import {
  checkpointLatestMessage,
  isAgentRunning,
  isAgentStarting,
  isTurnOpen,
  openTurn,
  steerOpenTurn,
  type OpenTurn,
} from '../agent-runner-control.js';
import { invalidateThreadCache } from '../remote-thread-data-client.js';
import type { RuntimeThreadRecord } from '../server-interfaces.js';
import * as tm from '../thread-manager.js';
import { deepenTurnChain } from '../thread-message-chain.js';

type ThreadMessagePlan =
  | { kind: 'start' }
  | { kind: 'steer' }
  /** `effort`: what the turn runs at, kept by the one that replaces it. */
  | { kind: 'interrupt'; effort?: string }
  | { kind: 'queue'; reason: ThreadMessageQueueReason };

/** What is left to do with a message that did not redirect the turn. */
type UnsteeredPlan = Exclude<ThreadMessagePlan, { kind: 'steer' }>;

/** The receiver, as the message finds it. */
interface ReceiverState {
  /** The stored status is `waiting`. */
  waiting: boolean;
  starting: boolean;
  /** A turn is open, or its end is still being recorded. */
  turnOpen: boolean;
  /** The open turn as its live process has it; null when that cannot be asked. */
  turn: OpenTurn | null;
  /** A background command holds the thread. */
  jobRunning: boolean;
}

type QueuePlan = Extract<ThreadMessagePlan, { kind: 'queue' }>;
const queue = (reason: ThreadMessageQueueReason): QueuePlan => ({ kind: 'queue', reason });

function planOpenTurn(mode: ThreadMessageMode, turn: OpenTurn | null): ThreadMessagePlan {
  if (mode === 'queue' || !turn) return queue('turn');
  if (turn.awaitsUser) return queue('waiting');
  if (turn.neverCut) return queue('thinking');
  return mode === 'steer' ? { kind: 'steer' } : { kind: 'interrupt', effort: turn.effort };
}

function planThreadMessage(mode: ThreadMessageMode, receiver: ReceiverState): ThreadMessagePlan {
  if (receiver.waiting) return queue('waiting');
  // No process yet to steer or cut: a second start would kill the first one's.
  if (receiver.starting) return queue('starting');
  if (receiver.turnOpen) return planOpenTurn(mode, receiver.turn);
  // The agent is idle while its command runs: nothing to cut, and the command
  // goes on. A message that may wait lets it read the command's result first.
  return receiver.jobRunning && mode === 'queue' ? queue('command') : { kind: 'start' };
}

/** Statuses of a thread whose run ended: a live process is only warm. */
const ENDED = new Set(['stopped', 'completed', 'failed']);

function receiverState(
  thread: { id: string; status?: string | null },
  jobRunning: boolean,
): ReceiverState {
  const { id, status } = thread;
  // The turn delivered its result and the thread is still `running`: with no
  // command holding it, that end is being recorded and drains the queue.
  const ending = !jobRunning && isAgentRunning(id) && !ENDED.has(status ?? '');
  return {
    waiting: status === 'waiting',
    starting: isAgentStarting(id),
    turnOpen: isTurnOpen(id) || ending,
    turn: openTurn(id),
    jobRunning,
  };
}

/**
 * Redirect the open turn with `prompt`. Null when the live agent took it, else
 * what to do with the message instead: it was not sent.
 */
async function steerOrReplan(
  threadId: string,
  prompt: string,
  replan: () => Promise<ThreadMessagePlan>,
): Promise<UnsteeredPlan | null> {
  const steered = await steerOpenTurn(threadId, prompt);
  if (steered.isOk()) return null;
  if (steered.error !== 'no-live-turn') return { kind: 'queue', reason: steered.error };
  // The turn ended meanwhile: the receiver may be idle now. Asked once.
  const next = await replan();
  return next.kind === 'steer' ? { kind: 'queue', reason: 'turn' } : next;
}

/** What the thread that sent the message is told. */
function outcomeOfPlan(plan: UnsteeredPlan | { kind: 'steered' }): ThreadMessageOutcome {
  switch (plan.kind) {
    case 'queue':
      return { kind: 'queued', reason: plan.reason };
    case 'interrupt':
      return { kind: 'interrupted' };
    case 'start':
      return { kind: 'started' };
    case 'steered':
      return plan;
  }
}

interface ThreadMessageDecision {
  willQueue: boolean;
  /** Never the user's steer: a turn this message redirects has it already. */
  steer: false;
  cut?: { effort?: string };
  delivery: ThreadMessageOutcome;
}

function decided(plan: UnsteeredPlan | { kind: 'steered' }): ThreadMessageDecision {
  return {
    willQueue: plan.kind === 'queue',
    steer: false,
    cut: plan.kind === 'interrupt' ? plan : undefined,
    delivery: outcomeOfPlan(plan),
  };
}

/**
 * What the message does in `thread`, having redirected the open turn when that
 * is what it does (`steered`). `waitsForJob`: does a background command hold it?
 */
export async function deliverFromThread(
  message: ThreadMessageDelivery,
  thread: RuntimeThreadRecord,
  prompt: string,
  waitsForJob: (thread: RuntimeThreadRecord) => Promise<boolean>,
): Promise<ThreadMessageDecision> {
  const planNow = async (now: RuntimeThreadRecord) =>
    planThreadMessage(message.mode ?? 'queue', receiverState(now, await waitsForJob(now)));
  const plan = await planNow(thread);
  if (plan.kind !== 'steer') return decided(plan);
  const instead = await steerOrReplan(thread.id, prompt, async () => {
    invalidateThreadCache(thread.id);
    return planNow((await tm.getThread(thread.id)) ?? thread);
  });
  return decided(instead ?? { kind: 'steered' });
}

/**
 * Save a message that redirected the turn. The agent already has it, so nothing
 * here fails the delivery: it would be sent again. Saved after the cut turn's
 * last output and before the model's first answer to it.
 */
export async function saveSteered(
  threadId: string,
  message: ThreadMessageDelivery | undefined,
  persist: () => Promise<void>,
): Promise<void> {
  if (message) deepenTurnChain(threadId, message);
  try {
    await persist();
    await checkpointLatestMessage(threadId);
  } catch (error) {
    log.error('A message that redirected a turn could not be saved', {
      namespace: 'thread-service',
      threadId,
      error: errorMessage(error),
    });
  }
}
