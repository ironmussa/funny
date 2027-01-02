/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * Accepting a message one thread's agent sends to another thread of its owner
 * (openspec thread-to-thread-messages). Every decision comes from the stored
 * rows: the sender is the thread the asking runner runs, the owner is that
 * thread's owner, and the receiver must be another thread of the same owner.
 * A refusal is an answer the agent reads, never a transport error.
 */

import {
  THREAD_MESSAGE_MODES,
  type ThreadMessageLimits,
  type ThreadMessageMode,
} from '@funny/shared/contracts/thread-messages';
import { eq } from 'drizzle-orm';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import type { AppDatabase } from '../../db/index.js';
import { threads } from '../../db/schema.js';
import type { ThreadMessageRecord, ThreadMessageStore } from './thread-message-store.js';

export type ThreadMessageError =
  | { kind: 'not-found'; message: string }
  | { kind: 'refused'; message: string }
  | { kind: 'storage'; message: string };

export interface SendThreadMessageInput {
  runnerId: string;
  /** The asking runner's owner, from the runner's session. */
  runnerOwnerId: string | null;
  /** The thread the agent runs in. */
  fromThreadId: string;
  /** A thread id or a funny link to one. */
  target: string;
  content: string;
  /** How many thread-to-thread hops led to the sending turn, + 1. */
  chainDepth: number;
  /** How it reaches a receiver whose turn is open; absent: `queue`. */
  mode?: string;
}

/** The mode an agent asked for (none is `queue`), or null when there is no such mode. */
export function threadMessageMode(mode: string | undefined): ThreadMessageMode | null {
  if (!mode) return 'queue';
  return THREAD_MESSAGE_MODES.find((known) => known === mode) ?? null;
}

interface ThreadRow {
  id: string;
  userId: string;
  title: string;
  archived: number;
  readOnly: number;
  provider: string;
  createdBy: string | null;
  runtime: string;
  acceptsThreadMessages: number;
  source: string;
  parentThreadId: string | null;
}

export interface ThreadMessageServiceDeps {
  db: AppDatabase;
  store: ThreadMessageStore;
  /** May `runnerId` (owned by `ownerId`) act on `threadId`? (`canRunnerActOnThread`) */
  canRunnerActOnThread: (
    runnerId: string,
    ownerId: string | null,
    threadId: string,
  ) => Promise<boolean>;
  /** The thread a sandbox runner is bound to, or null for any other runner. */
  sandboxThreadOfRunner: (runnerId: string) => Promise<string | null>;
  /** The owner's own limits (`getThreadMessageLimits`), read at each message. */
  limitsOf: (ownerId: string) => Promise<ThreadMessageLimits>;
  now: () => Date;
}

const notFound = (): ThreadMessageError => ({
  kind: 'not-found',
  message: 'No thread of your owner has that id.',
});
const refused = (message: string): ThreadMessageError => ({ kind: 'refused', message });

/**
 * The thread id a target names: a bare id, or the last id segment of a funny
 * link (`…/threads/<id>`, `…/scratch/<id>`), without its query or hash.
 */
export function threadIdOfTarget(target: string): string | null {
  const trimmed = target.trim();
  if (!trimmed) return null;
  const match = /\/(?:threads|scratch)\/([^/?#\s]+)/.exec(trimmed);
  if (match) return decodeURIComponent(match[1]);
  return /^[\w-]+$/.test(trimmed) ? trimmed : null;
}

/** Why a thread cannot receive a message, or null when it can. */
function receiverRefusal(receiver: ThreadRow, fromThreadId: string): string | null {
  if (receiver.id === fromThreadId) return 'A thread cannot send a message to itself.';
  if (receiver.archived) return 'That thread is archived; archived threads do not take messages.';
  if (receiver.readOnly) return 'That thread is read-only; read-only threads do not take messages.';
  if (receiver.provider === 'external' || receiver.createdBy === 'external') {
    return 'That thread is an external session funny does not run; it has no agent to deliver to.';
  }
  return null;
}

/**
 * Did one of the two threads start the other with `funny_spawn_thread`? A
 * parent and the child it spawned talk without the owner's send, both ways:
 * the owner already let the parent start that child with its prompt.
 */
function isSpawnPair(
  a: Pick<ThreadRow, 'id' | 'source' | 'parentThreadId'>,
  b: Pick<ThreadRow, 'id' | 'source' | 'parentThreadId'>,
): boolean {
  const spawnedBy = (child: typeof a, parent: typeof a) =>
    child.source === 'agent-spawn' && child.parentThreadId === parent.id;
  return spawnedBy(a, b) || spawnedBy(b, a);
}

/** Why the message may not be sent in its mode, or null when it may. */
function modeRefusal(
  mode: ThreadMessageMode,
  sender: ThreadRow,
  receiver: ThreadRow,
): string | null {
  // Any other pair: the owner's setting lets messages in, not into a running turn.
  if (mode === 'queue' || isSpawnPair(sender, receiver)) return null;
  return (
    `Only a thread and one it started with funny_spawn_thread may ${mode} each other's turn. ` +
    'Send it with mode "queue": it waits for the running turn.'
  );
}

/**
 * Did `sender` start `receiver` with `funny_spawn_thread`? Such a message is
 * direct only when the sender's runner may act on the child: a child the owner
 * approved on another runner got one prompt approved, not every later one
 * (openspec spawn-thread-on-another-runner).
 */
function isSpawnParent(
  sender: Pick<ThreadRow, 'id'>,
  receiver: Pick<ThreadRow, 'source' | 'parentThreadId'>,
): boolean {
  return receiver.source === 'agent-spawn' && receiver.parentThreadId === sender.id;
}

const HOUR_MS = 60 * 60 * 1000;

export function createThreadMessageService(deps: ThreadMessageServiceDeps) {
  const loadThread = (id: string): ResultAsync<ThreadRow | null, ThreadMessageError> =>
    ResultAsync.fromPromise(
      deps.db
        .select({
          id: threads.id,
          userId: threads.userId,
          title: threads.title,
          archived: threads.archived,
          readOnly: threads.readOnly,
          provider: threads.provider,
          createdBy: threads.createdBy,
          runtime: threads.runtime,
          acceptsThreadMessages: threads.acceptsThreadMessages,
          source: threads.source,
          parentThreadId: threads.parentThreadId,
        })
        .from(threads)
        .where(eq(threads.id, id)),
      (cause) => ({ kind: 'storage' as const, message: String(cause) }),
    ).map((rows) => rows[0] ?? null);

  const loadLimits = (ownerId: string): ResultAsync<ThreadMessageLimits, ThreadMessageError> =>
    ResultAsync.fromPromise(deps.limitsOf(ownerId), (cause) => ({
      kind: 'storage' as const,
      message: String(cause),
    }));

  /** The refusal the limits give, or null when the message fits. */
  const limitRefusal = (
    input: SendThreadMessageInput,
    receiver: Pick<ThreadRow, 'id' | 'userId'>,
    limits: ThreadMessageLimits,
  ): ResultAsync<string | null, ThreadMessageError> => {
    if (input.content.trim().length > limits.length) {
      return okAsync(`The message is longer than ${limits.length} characters.`);
    }
    if (input.chainDepth > limits.chainDepth) {
      return okAsync(
        `This turn was started by a chain of ${input.chainDepth - 1} thread messages; ` +
          `a chain may not be longer than ${limits.chainDepth}. Ask your owner instead.`,
      );
    }
    const since = new Date(deps.now().getTime() - HOUR_MS).toISOString();
    return deps.store
      .listHeld(receiver.userId, receiver.id)
      .andThen((held) => {
        if (held.length >= limits.held) {
          return okAsync<string | null, ThreadMessageError>(
            `That thread already has ${held.length} messages waiting for its owner; ` +
              `wait until the owner sends or discards them.`,
          );
        }
        return deps.store.countSentSince(input.fromThreadId, since).andThen((sent) =>
          sent < limits.perHour
            ? okAsync<string | null, ThreadMessageError>(null)
            : deps.store.oldestSentSince(input.fromThreadId, since).map((oldest) => {
                const at = oldest
                  ? new Date(new Date(oldest).getTime() + HOUR_MS).toISOString()
                  : 'in an hour';
                return `This thread sent ${sent} messages in the last hour, the most it may; it may send again at ${at}.`;
              }),
        );
      })
      .mapErr((error) => ({ kind: 'storage' as const, message: error.message }));
  };

  /**
   * The limits are counted and the message inserted as two steps, so two
   * parallel sends (one turn's parallel tool calls) would both pass a check
   * the second one should fail. Sends run one at a time in this process.
   */
  let sendTail: Promise<unknown> = Promise.resolve();
  const oneSendAtATime = <T, E>(step: () => ResultAsync<T, E>): ResultAsync<T, E> => {
    const run = sendTail.then(() => step());
    sendTail = run.catch(() => undefined);
    return new ResultAsync(run);
  };

  return {
    /**
     * Accept a message: stored `held`, or `delivering` when the sender is not a
     * sandbox thread and the receiver takes messages directly or is the
     * sender's spawn parent, or its spawned child on a runner the sender's own
     * runner reaches (`isSpawnPair`).
     */
    send(input: SendThreadMessageInput): ResultAsync<ThreadMessageRecord, ThreadMessageError> {
      const content = input.content.trim();
      if (!content) return errAsync(refused('The message is empty.'));
      const mode = threadMessageMode(input.mode);
      if (!mode) {
        return errAsync(refused(`Unknown mode. Use one of: ${THREAD_MESSAGE_MODES.join(', ')}.`));
      }
      const targetId = threadIdOfTarget(input.target);
      if (!targetId) return errAsync(notFound());

      return oneSendAtATime(() =>
        ResultAsync.fromSafePromise(
          deps.canRunnerActOnThread(input.runnerId, input.runnerOwnerId, input.fromThreadId),
        )
          .andThen((runs) =>
            runs
              ? loadThread(input.fromThreadId)
              : errAsync<ThreadRow | null, ThreadMessageError>(
                  refused('This runner does not run the sending thread.'),
                ),
          )
          .andThen((sender) =>
            sender
              ? loadThread(targetId).map((receiver) => ({ sender, receiver }))
              : errAsync(refused('This runner does not run the sending thread.')),
          )
          .andThen(({ sender, receiver }) => {
            // Another user's thread, shared or not, is not found.
            if (!receiver || receiver.userId !== sender.userId) return errAsync(notFound());
            const why = receiverRefusal(receiver, sender.id) ?? modeRefusal(mode, sender, receiver);
            if (why) return errAsync(refused(why));
            return loadLimits(sender.userId)
              .andThen((limits) => limitRefusal(input, receiver, limits))
              .andThen((limit) =>
                limit ? errAsync(refused(limit)) : okAsync({ sender, receiver }),
              );
          })
          .andThen(({ sender, receiver }) =>
            ResultAsync.fromSafePromise(
              Promise.all([
                deps.sandboxThreadOfRunner(input.runnerId),
                isSpawnParent(sender, receiver)
                  ? deps.canRunnerActOnThread(input.runnerId, input.runnerOwnerId, receiver.id)
                  : true,
              ]),
            ).andThen(([bound, reaches]) => {
              const fromSandbox = bound !== null || sender.runtime === 'sandbox';
              const direct =
                !fromSandbox &&
                (receiver.acceptsThreadMessages === 1 ||
                  (reaches && isSpawnPair(sender, receiver)));
              return deps.store
                .insert({
                  ownerId: sender.userId,
                  fromThreadId: sender.id,
                  toThreadId: receiver.id,
                  content,
                  chainDepth: Math.max(1, input.chainDepth),
                  state: direct ? 'delivering' : 'held',
                })
                .mapErr((error): ThreadMessageError => error);
            }),
          ),
      );
    },
  };
}

export type ThreadMessageService = ReturnType<typeof createThreadMessageService>;
