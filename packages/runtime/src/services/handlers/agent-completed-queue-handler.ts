/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: core
 * @domain type: handler
 * @domain layer: application
 * @domain consumes: agent:completed
 * @domain depends: MessageQueue, AgentRunner
 *
 * Drains the message queue when an agent completes, fails, or is stopped, or
 * when the thread's background commands end without starting it. If there's a
 * queued message, it auto-starts the agent with the next one, in the thread's
 * working directory (project, worktree or scratch directory).
 *
 * While one of the thread's background commands (`funny_run_command`) runs, the
 * queue waits: the thread stays `running` until the command ends and its agent
 * has read the result (openspec `job-check-ins`,
 * `thread-running-while-command-holds`). The command's end wakes the agent, and
 * that turn's completion drains the queue. A message the owner sends now does
 * not wait for it, and leaves even a paused queue: the server decides what a
 * dequeue gives (`message-queue-repository.ts`).
 */

import { deliveryAuthor } from '@funny/shared/contracts/thread-messages';
import { DEFAULT_MODEL, DEFAULT_PROVIDER, DEFAULT_PERMISSION_MODE } from '@funny/shared/models';
import { Result } from 'neverthrow';

import { isAgentRunning, isTurnOpen } from '../agent-runner-control.js';
import { resolveThreadCwd } from '../thread-context.js';
import type {
  AgentCompletedEvent,
  FollowUpQueuedEvent,
  JobsSettledEvent,
  QueueRunEvent,
} from '../thread-event-bus.js';
import {
  queuedThreadMessage,
  startTurnChain,
  threadMessagePrompt,
} from '../thread-message-chain.js';
import { withWakeHeld } from '../thread-service/rewind-claims.js';
import type { EventHandler, HandlerServiceContext } from './types.js';

type Ctx = HandlerServiceContext;
type Thread = NonNullable<Awaited<ReturnType<Ctx['getThread']>>>;
type Queued = NonNullable<Awaited<ReturnType<Ctx['dequeueMessage']>>>;

/**
 * The thread's working directory, or null (logged) when it cannot be resolved:
 * the queue is then left intact, the message not lost, only not sent yet.
 */
async function drainCwd(thread: Thread, ctx: Ctx): Promise<string | null> {
  // Drain whatever was queued, whatever the project's follow-up mode: a
  // non-queue project still queues a send that forced it (`forceQueue`) or
  // that would have cut a heavy-thinking turn, and a scratch thread has no
  // project at all (#194). An empty queue makes this a no-op.
  const project = thread.projectId ? await ctx.getProject(thread.projectId) : null;
  const cwdResult = Result.fromThrowable(
    () =>
      resolveThreadCwd(
        {
          id: thread.id,
          userId: thread.userId,
          isScratch: !!thread.isScratch,
          mode: thread.mode === 'worktree' ? 'worktree' : 'local',
          worktreePath: thread.worktreePath ?? undefined,
        },
        project ?? null,
      ),
    // scratchPathFor throws on a malformed id; treat it like any other miss.
    (e) => ({ message: e instanceof Error ? e.message : String(e) }),
  )().andThen((r) => r);
  if (cwdResult.isOk()) return cwdResult.value;
  ctx.log(`Not draining queue for thread ${thread.id}: ${cwdResult.error.message}`);
  return null;
}

/** A turn opened while the drain prepared: the message goes back on the queue. */
class TurnAlreadyOpen extends Error {
  constructor(threadId: string) {
    super(`a turn of thread ${threadId} opened while the queue drained`);
  }
}

/** A message from another thread, saved as written by it. */
function savedAs(threadId: string, next: Queued, author: string) {
  return { threadId, role: 'user' as const, content: next.content, author };
}

/**
 * Start the agent with a dequeued message. A message from another thread
 * (thread-to-thread-messages) is saved as written by that thread, and the agent
 * reads who sent it. Throws when the agent did not start.
 */
async function startQueued(thread: Thread, next: Queued, cwd: string, ctx: Ctx): Promise<void> {
  const threadId = thread.id;
  const model = next.model || thread.model || DEFAULT_MODEL;
  const permissionMode = next.permissionMode || thread.permissionMode || DEFAULT_PERMISSION_MODE;
  const fromThread = queuedThreadMessage(next.threadMessage);
  const author = fromThread ? deliveryAuthor(fromThread) : undefined;
  // A direct send may have started a turn while the drain read the thread, its
  // project and the queue: a second start would reset that turn's run state.
  if (ctx.isTurnOpen(threadId)) throw new TurnAlreadyOpen(threadId);
  if (author)
    await ctx.insertMessage({ ...savedAs(threadId, next, author), model, permissionMode });
  // Checked again with no await before `startAgent`, which takes the turn at once.
  if (ctx.isTurnOpen(threadId)) throw new TurnAlreadyOpen(threadId);
  startTurnChain(threadId, fromThread);
  // skipMessageInsert: false — when sendMessage decided to queue, it
  // intentionally did NOT persist the user message to the messages
  // table (only to the queue). Insert it now so the message lands in
  // the thread with a timestamp matching when the agent actually
  // starts processing it, and with no duplicate vs. the client-side
  // dequeue buffer. A thread message was saved just above.
  const started = await ctx.startAgent(
    threadId,
    fromThread ? threadMessagePrompt(fromThread, next.content) : next.content,
    cwd,
    model,
    permissionMode,
    next.images ? JSON.parse(next.images) : undefined,
    next.disallowedTools ? JSON.parse(next.disallowedTools) : undefined,
    next.allowedTools ? JSON.parse(next.allowedTools) : undefined,
    next.provider || thread.provider || DEFAULT_PROVIDER,
    !!author, // skipMessageInsert
  );
  // A failed start must re-enqueue the message, not report it sent.
  if (started.isErr()) throw new Error(started.error.message);

  await emitDequeued(thread, next, author, ctx);
}

/**
 * Tell the user's browsers the message left the queue, with its content: the
 * client injects it into the thread (optimistic rendering is skipped for queued
 * messages to avoid showing them prematurely).
 */
async function emitDequeued(
  thread: Thread,
  next: Queued,
  author: string | undefined,
  ctx: Ctx,
): Promise<void> {
  const threadId = thread.id;
  const following = await ctx.peekMessage(threadId);
  const queueEvent = {
    type: 'thread:queue_update' as const,
    threadId,
    data: {
      threadId,
      queuedCount: await ctx.queueCount(threadId),
      nextMessage: following?.content?.slice(0, 100),
      paused: following?.queuePaused,
      dequeuedMessage: next.content,
      dequeuedImages: next.images ? JSON.parse(next.images) : undefined,
      dequeuedAuthor: author,
    },
  };
  if (thread.userId) ctx.emitToUser(thread.userId, queueEvent);
  else ctx.broadcast(queueEvent);
}

/**
 * Put a message that could not be started back on the queue, so it is not
 * lost: the user still sees it in the queue widget, in the place it had, and
 * it is retried on the next completion.
 */
async function reEnqueue(threadId: string, next: Queued, ctx: Ctx): Promise<void> {
  try {
    await ctx.enqueueMessage(threadId, {
      content: next.content,
      provider: next.provider ?? undefined,
      model: next.model ?? undefined,
      permissionMode: next.permissionMode ?? undefined,
      images: next.images ?? undefined,
      allowedTools: next.allowedTools ?? undefined,
      disallowedTools: next.disallowedTools ?? undefined,
      fileReferences: next.fileReferences ?? undefined,
      threadMessage: next.threadMessage ?? undefined,
      origin: next.origin === 'wake' ? 'wake' : undefined,
      sortOrder: next.sortOrder,
      sendNow: next.sendNow,
    });
    ctx.log(`Re-enqueued message ${next.id} after failed auto-send`);
  } catch (reEnqueueErr: any) {
    ctx.log(`CRITICAL: Failed to re-enqueue message ${next.id}: ${reEnqueueErr.message}`);
  }
}

/**
 * Threads whose queue is being drained. A stop can end the turn and cancel the
 * thread's command at once; only one of the two drains may send a message.
 */
const draining = new Set<string>();

/** Send the thread's next queued message, unless one of its commands still runs. */
async function drainQueue(threadId: string, ctx: Ctx): Promise<void> {
  if (draining.has(threadId)) return;
  draining.add(threadId);
  try {
    await withWakeHeld(threadId, () => drainQueueOnce(threadId, ctx));
  } finally {
    draining.delete(threadId);
  }
}

/** Whether the queue's first message is one the owner sends now. */
async function sendsNow(threadId: string, ctx: Ctx): Promise<boolean> {
  return (await ctx.peekMessage(threadId))?.sendNow === 1;
}

async function drainQueueOnce(threadId: string, ctx: Ctx): Promise<void> {
  const thread = await ctx.getThread(threadId);
  if (!thread) return;
  if ((await ctx.hasRunningJob(threadId)) && !(await sendsNow(threadId, ctx))) {
    ctx.log(`Not draining queue for thread ${threadId}: a background command is still running`);
    return;
  }
  const cwd = await drainCwd(thread, ctx);
  if (cwd === null) return;

  const next = await ctx.dequeueMessage(threadId);
  if (!next) return;

  ctx.log(`Auto-sending queued message for thread ${threadId} (messageId: ${next.id})`);
  try {
    await startQueued(thread, next, cwd, ctx);
  } catch (err: any) {
    ctx.log(`Failed to auto-send queued message for thread ${threadId}: ${err.message}`);
    await reEnqueue(threadId, next, ctx);
  }
}

export const agentCompletedQueueHandler: EventHandler<'agent:completed'> = {
  name: 'drain-message-queue-on-completion',
  event: 'agent:completed',

  async action(event: AgentCompletedEvent, ctx) {
    await drainQueue(event.threadId, ctx);
  },
};

/**
 * A command stopped holding a thread that had already ended (the user's Stop
 * cancels the thread's commands): no turn will end to drain the queue, so
 * drain it now. A held thread that ends with its command drains through
 * `agent:completed` (`settleHeldThread`).
 */
export const jobsSettledQueueHandler: EventHandler<'thread:jobs-settled'> = {
  name: 'drain-message-queue-on-jobs-settled',
  event: 'thread:jobs-settled',
  // A running agent drains the queue itself when its turn ends.
  filter: (event) => !isAgentRunning(event.threadId),

  async action(event: JobsSettledEvent, ctx) {
    await drainQueue(event.threadId, ctx);
  },
};

/** Statuses of a thread whose run has ended: nothing else will drain its queue. */
const ENDED_STATUSES = new Set(['completed', 'failed', 'stopped', 'interrupted']);

/**
 * A follow-up queued for a turn that ended before the queue write landed: the
 * turn's drain found the queue empty, so drain it now. A thread still running
 * drains at its turn's end, and one waiting on a question keeps the message
 * for the turn its answer starts.
 */
export const followUpQueuedHandler: EventHandler<'thread:follow-up-queued'> = {
  name: 'drain-message-queue-after-a-late-enqueue',
  event: 'thread:follow-up-queued',
  filter: (event) => !isTurnOpen(event.threadId),

  async action(event: FollowUpQueuedEvent, ctx) {
    const thread = await ctx.getThread(event.threadId);
    if (!thread?.status || !ENDED_STATUSES.has(thread.status)) return;
    await drainQueue(event.threadId, ctx);
  },
};

/**
 * The owner resumed the queue, or sends one of its messages now. An open turn
 * drains it when it ends. A resumed queue waits for the answer of a thread that
 * asked something, as every follow-up does; a message sent now does not, but
 * only while it is still queued: the stop that cut the turn may have sent it.
 */
export const queueRunHandler: EventHandler<'thread:queue-run'> = {
  name: 'drain-message-queue-on-owner-request',
  event: 'thread:queue-run',
  filter: (event) => !isTurnOpen(event.threadId),

  async action(event: QueueRunEvent, ctx) {
    const { threadId } = event;
    if (event.sendNow) {
      if (await sendsNow(threadId, ctx)) await drainQueue(threadId, ctx);
      return;
    }
    const thread = await ctx.getThread(threadId);
    if (!thread?.status || !ENDED_STATUSES.has(thread.status)) return;
    await drainQueue(threadId, ctx);
  },
};
