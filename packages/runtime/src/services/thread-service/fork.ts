/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 * @domain emits: thread:created
 *
 * Fork a thread at a specific user message, natively in funny: the prefix of
 * DB messages and tool calls through that message's turn (its agent answer,
 * up to the next user message) is mirrored into a new idle thread. No
 * provider session is forked — the provider SDKs
 * locate transcripts by their own config dir / storage layout, which funny
 * cannot reliably reach (e.g. a Claude profile with a custom
 * CLAUDE_CONFIG_DIR). Instead the fork is marked for context recovery, so its
 * first follow-up starts a fresh session seeded with the copied transcript —
 * the same path used after interruptions and model/provider changes. The
 * source's Git checkpoints are re-pointed at the copied messages, so the fork
 * can still rewind to the turns it inherited.
 *
 * The server copies the rows itself (`data:copy_thread_messages`, one
 * transaction). Only a server that predates that operation gets the old copy:
 * the runner reads the transcript and writes every row back, one data-channel
 * request each, so it copies them concurrently (bounded). Messages keep their
 * source timestamps, which is what orders them; tool calls have no order
 * column, so a message's tool calls are inserted one after another.
 */

import { Effect } from 'effect';
import { nanoid } from 'nanoid';
import { ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { log } from '../../lib/logger.js';
import { metric, startSpan } from '../../lib/telemetry.js';
import { isString } from '../../lib/value-guards.js';
import { copyGitCheckpoint } from '../git-checkpoints.js';
import { sendRemoteData } from '../remote-data-channel.js';
import type { RuntimeThreadInsert } from '../server-interfaces.js';
import { getServices } from '../service-registry.js';
import { canDoGitOps, isReadOnlyThread } from '../thread-context.js';
import { threadEventBus } from '../thread-event-bus.js';
import * as tm from '../thread-manager.js';
import { ThreadServiceError } from './helpers.js';

/** Copy requests in flight at once (messages, tool calls, checkpoints). */
const COPY_CONCURRENCY = 8;

export interface ForkThreadParams {
  sourceThreadId: string;
  messageId: string;
  userId: string;
  title?: string;
  /**
   * Copy the agent's answer to the fork message too (default). Fork-and-rewind
   * passes false: it restores the code to before that answer.
   */
  includeResponse?: boolean;
}

export function forkThread(
  params: ForkThreadParams,
): ResultAsync<Awaited<ReturnType<typeof forkThreadImpl>>, ThreadServiceError> {
  return ResultAsync.fromPromise(forkThreadImpl(params), (err) =>
    err instanceof ThreadServiceError ? err : new ThreadServiceError(String(err), 500),
  );
}

/** Run `fn` over `items`, at most COPY_CONCURRENCY at a time, results in order. */
function runConcurrently<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  return Effect.runPromise(
    Effect.forEach(items, (item) => Effect.promise(() => fn(item)), {
      concurrency: COPY_CONCURRENCY,
    }),
  );
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: Error) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Copy `messages` and their tool calls into `threadId`; returns the new
 * message ids in order. A tool call's parent may sit in an earlier message,
 * copied by another task, so each source tool call gets a promise of its new
 * id that a child awaits. Messages start in order, so a parent's task has
 * always started before its child waits on it.
 */
async function copyMessages(threadId: string, messages: any[]): Promise<string[]> {
  const position = new Map<string, number>();
  const newToolCallIds = new Map<string, Deferred<string>>();
  for (const m of messages) {
    for (const tc of Array.isArray(m.toolCalls) ? m.toolCalls : []) {
      position.set(tc.id, position.size);
      const pending = deferred<string>();
      // A failed copy fails the fork through its own task; never unhandled here.
      pending.promise.catch(() => undefined);
      newToolCallIds.set(tc.id, pending);
    }
  }

  const copyToolCall = async (messageId: string, tc: any): Promise<void> => {
    const pending = newToolCallIds.get(tc.id)!;
    try {
      // Only a parent copied before this call is remapped; anything else
      // (missing, or later in the transcript) is dropped as before.
      const parent =
        tc.parentToolCallId &&
        (position.get(tc.parentToolCallId) ?? Infinity) < position.get(tc.id)!
          ? await newToolCallIds.get(tc.parentToolCallId)!.promise
          : null;
      const id = await tm.insertToolCall({
        messageId,
        name: tc.name,
        input: tc.input ?? '',
        author: tc.author ?? null,
        parentToolCallId: parent,
      });
      pending.resolve(id);
      if (isString(tc.output) && tc.output.length > 0) {
        await tm.updateToolCallOutput(id, tc.output);
      }
    } catch (err) {
      pending.reject(err instanceof Error ? err : new Error(String(err)));
      throw err;
    }
  };

  return runConcurrently(messages, async (m) => {
    const newMsgId = await tm.insertMessage({
      threadId,
      role: m.role,
      content: m.content,
      images: m.images ? JSON.stringify(m.images) : null,
      model: m.model ?? null,
      permissionMode: m.permissionMode ?? null,
      author: m.author ?? null,
      timestamp: m.timestamp ?? null,
    });
    const outputs: Promise<void>[] = [];
    for (const tc of Array.isArray(m.toolCalls) ? m.toolCalls : []) {
      // Inserted in sequence (their order); the output write runs alongside.
      const copied = copyToolCall(newMsgId, tc);
      outputs.push(copied);
      await newToolCallIds.get(tc.id)!.promise.catch(() => undefined);
    }
    await Promise.all(outputs);
    return newMsgId;
  });
}

/** One copied message: its id in the source, its id in the fork, its role. */
interface CopiedMessage {
  sourceId: string;
  newId: string;
  role: string;
}

const copiedAnswer = z.object({
  messages: z.array(z.object({ sourceId: z.string(), newId: z.string(), role: z.string() })),
});
const refusedAnswer = z.object({ error: z.string() });

/** What an older server answers to an operation it does not declare. */
const UNKNOWN_OPERATION = 'operation is not allowed';

function copyRefusal(error: string): ThreadServiceError {
  if (error === 'message-not-found')
    return new ThreadServiceError('Message not found in thread', 404);
  if (error === 'not-user-message') {
    return new ThreadServiceError('Can only fork at a user message', 400);
  }
  if (error === 'source-not-found') return new ThreadServiceError('Thread not found', 404);
  return new ThreadServiceError(`Fork copy refused: ${error}`, 500);
}

/** The server copies the transcript; null when it predates the operation. */
async function copyOnServer(
  params: ForkThreadParams,
  forkId: string,
): Promise<CopiedMessage[] | null> {
  let response: unknown;
  try {
    response = await sendRemoteData('data:copy_thread_messages', {
      threadId: forkId,
      sourceThreadId: params.sourceThreadId,
      messageId: params.messageId,
      excludeResponse: params.includeResponse === false,
    });
  } catch (err) {
    if (err instanceof Error && err.message.includes(UNKNOWN_OPERATION)) return null;
    throw err;
  }
  const copied = copiedAnswer.safeParse(response);
  if (copied.success) return copied.data.messages;
  const refused = refusedAnswer.safeParse(response);
  throw copyRefusal(refused.success ? refused.data.error : 'unexpected answer');
}

/** The old copy, for a server without `data:copy_thread_messages`. */
async function copyOnRunner(params: ForkThreadParams, forkId: string): Promise<CopiedMessage[]> {
  const detail = await tm.getThreadWithMessages(params.sourceThreadId);
  const dbMessages: any[] = detail?.messages ?? [];
  const targetIdx = dbMessages.findIndex((m) => m.id === params.messageId);
  if (targetIdx < 0) throw copyRefusal('message-not-found');
  if (dbMessages[targetIdx].role !== 'user') throw copyRefusal('not-user-message');

  // The fork message's whole turn, up to the next user message, unless the
  // caller restores the code to before that turn.
  const nextUserIdx = dbMessages.findIndex((m, i) => i > targetIdx && m.role === 'user');
  const copyEnd =
    params.includeResponse === false
      ? targetIdx + 1
      : nextUserIdx < 0
        ? dbMessages.length
        : nextUserIdx;
  const messagesToCopy = dbMessages.slice(0, copyEnd);
  const newIds = await copyMessages(forkId, messagesToCopy);
  return messagesToCopy.map((m, i) => ({
    sourceId: String(m.id),
    newId: newIds[i],
    role: String(m.role),
  }));
}

function errorText(err: Error | string): string {
  return err instanceof Error ? err.message : err;
}

/** Remove a fork whose copy failed, so no empty fork is left behind. */
async function removeFailedFork(forkId: string): Promise<void> {
  try {
    await getServices().threads.deleteThread(forkId);
  } catch (err) {
    log.warn('Failed to remove a fork whose copy failed', {
      namespace: 'thread-fork',
      threadId: forkId,
      error: errorText(err instanceof Error ? err : String(err)),
    });
  }
}

async function forkThreadImpl(params: ForkThreadParams) {
  const span = startSpan('thread.fork', {
    attributes: { threadId: params.sourceThreadId },
  });

  const source = await tm.getThread(params.sourceThreadId);
  if (!source || source.userId !== params.userId) {
    span.end('error', 'thread_not_found');
    throw new ThreadServiceError('Thread not found', 404);
  }
  const pathResult = await getServices().projects.resolveProjectPath(
    source.projectId,
    params.userId,
  );
  if (pathResult.isErr()) {
    span.end('error', pathResult.error.message);
    throw new ThreadServiceError(pathResult.error.message, 400);
  }
  const projectPath = pathResult.value;
  const cwd = source.worktreePath ?? projectPath;

  // Create the new thread row
  const newThreadId = nanoid();
  const now = new Date().toISOString();
  const baseTitle = source.title || 'Conversation';
  const newThread: RuntimeThreadInsert = {
    id: newThreadId,
    projectId: source.projectId,
    userId: source.userId,
    title: params.title?.trim() || `Fork: ${baseTitle}`,
    // SAFETY: `threads.mode` is NOT NULL, so a stored thread always has one.
    mode: source.mode as string,
    runtime: source.runtime ?? 'local',
    provider: source.provider,
    permissionMode: source.permissionMode,
    model: source.model,
    source: 'fork',
    status: 'idle',
    stage: 'review',
    branch: source.branch,
    baseBranch: source.baseBranch,
    worktreePath: source.worktreePath,
    // No provider session to resume: rebuild the copied transcript on the
    // first follow-up so the fork is a functional branch, not just a copy of
    // the source conversation in the UI.
    sessionId: null,
    contextRecoveryReason: 'forked',
    parentThreadId: source.id,
    // The same conversation goes on: it keeps the policy it was created with.
    toolPolicy: source.toolPolicy,
    stageEnvironment: source.stageEnvironment,
    // And a conversation that only reads goes on only reading.
    readOnly: Number(isReadOnlyThread(source)),
    // Set once the source's checkpoints are copied below.
    fileCheckpointingEnabled: 0,
    cost: 0,
    createdAt: now,
    updatedAt: now,
  };
  // The fork row must exist before the server copies into it.
  await tm.createThread(newThread);

  let copied: CopiedMessage[];
  try {
    copied = (await copyOnServer(params, newThreadId)) ?? (await copyOnRunner(params, newThreadId));
  } catch (err) {
    await removeFailedFork(newThreadId);
    span.end('error', errorText(err instanceof Error ? err : String(err)));
    throw err;
  }

  const userMessages = copied.filter((m) => m.role === 'user');
  const checkpointCopies =
    source.fileCheckpointingEnabled && canDoGitOps(source)
      ? await runConcurrently(userMessages, ({ sourceId, newId }) =>
          copyGitCheckpoint({
            cwd,
            from: { threadId: source.id, messageId: sourceId },
            to: { threadId: newThreadId, messageId: newId },
          }).catch((err) => {
            log.warn('Failed to copy Git checkpoint to fork', {
              namespace: 'thread-fork',
              threadId: source.id,
              messageId: sourceId,
              // SAFETY: only `.message` is read, optional-chained; it is undefined when the
              // copy rejects with something that is not Error-like.
              error: (err as Error)?.message,
            });
            return false;
          }),
        )
      : [];
  const copiedCheckpoints = checkpointCopies.filter(Boolean).length;

  if (copiedCheckpoints > 0) {
    newThread.fileCheckpointingEnabled = 1;
    await tm.updateThread(newThreadId, { fileCheckpointingEnabled: 1 });
  }

  threadEventBus.emit('thread:created', {
    threadId: newThreadId,
    projectId: source.projectId,
    userId: source.userId,
    cwd,
    worktreePath: source.worktreePath ?? null,
    stage: 'review' as const,
    status: 'idle',
  });

  log.info('Thread forked', {
    namespace: 'thread-fork',
    threadId: source.id,
    newThreadId,
    sessionId: source.sessionId,
    forkedAtMessageId: params.messageId,
    provider: source.provider ?? 'claude',
    copiedMessageCount: copied.length,
    copiedCheckpoints,
  });
  metric('threads.forked', 1, { unit: '1', type: 'sum' });
  span.end('ok');

  return newThread;
}
