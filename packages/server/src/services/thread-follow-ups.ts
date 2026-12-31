/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * A follow-up the server sends to a thread on its owner's behalf: the issue
 * factory's later steps, and messages from another thread
 * (thread-to-thread-messages). It goes to the thread's runner through
 * `sendToThreadRunner` (never another user's runner) as the runner's
 * `POST /api/threads/:id/message`, and wakes a sandbox stopped while idle once.
 */

import { withToolOverride } from '@funny/shared/tool-policy';
import { err, type Result } from 'neverthrow';

import type { RunnerPorts } from './runner-thread-launcher.js';
import { sendToThreadRunner } from './thread-runner-requests.js';
import type { SandboxWaker } from './thread-sandboxes/sandbox-lifecycle.js';

export interface FollowUpError {
  message: string;
  /** The runner received the follow-up and refused it (as opposed to not being reached). */
  answered: boolean;
  /** The runner's machine-readable reason for refusing it (`worktree-missing`), when it gave one. */
  code?: string;
}

/** A follow-up the thread's runner took, or the sandbox keeps until it is up. */
export interface FollowUpReceipt {
  /** The runner's answer; null when it was not asked. */
  body: string | null;
  /** No sandbox machine is free: the follow-up waits for one. */
  waitsForMachine: boolean;
}

/** `postThreadFollowUpForReceipt`, for a caller that only needs to know it was taken. */
export async function postThreadFollowUp<Body extends { content: string }>(
  ports: RunnerPorts,
  userId: string,
  threadId: string,
  body: Body,
  waker: SandboxWaker | null,
): Promise<Result<void, FollowUpError>> {
  const sent = await postThreadFollowUpForReceipt(ports, userId, threadId, body, waker);
  return sent.map(() => undefined);
}

/**
 * POST `body` as a follow-up to `threadId`, signed as `userId`. A sandbox that
 * is asleep is woken once with `waker` and the follow-up sent again; one that
 * has to wait for a machine keeps the follow-up until it is up.
 */
export async function postThreadFollowUpForReceipt<Body extends { content: string }>(
  ports: RunnerPorts,
  userId: string,
  threadId: string,
  body: Body,
  waker: SandboxWaker | null,
): Promise<Result<FollowUpReceipt, FollowUpError>> {
  const path = `/api/threads/${threadId}/message`;
  const post = async () =>
    (
      await sendToThreadRunner(ports, userId, {
        method: 'POST',
        path,
        // A trusted sender's tool lists reach the runner as `toolOverride`.
        body: withToolOverride(body),
      })
    )
      .map((answer): FollowUpReceipt => ({ body: answer, waitsForMachine: false }))
      .mapErr((e) => ({
        message: e.message,
        answered: e.answered,
        code: e.code,
        sandboxAsleep: e.sandboxAsleep,
      }));
  const sent = await post();
  if (sent.isOk() || !sent.error.sandboxAsleep) {
    return sent.mapErr(({ message, answered, code }) => ({ message, answered, code }));
  }
  if (!waker) return err({ message: sent.error.message, answered: false });
  const woken = await waker.wake(threadId, userId, { fromPerson: false });
  if (woken.isErr() && woken.error.kind === 'waiting') {
    // No machine is free: the message waits with the sandbox (factory-sandbox-capacity).
    return (await waker.leaveMessage(threadId, userId, withToolOverride(body)))
      .map((): FollowUpReceipt => ({ body: null, waitsForMachine: true }))
      .mapErr((e) => ({
        message: `the message could not wait for the sandbox: ${e.message}`,
        answered: false,
      }));
  }
  if (woken.isErr()) {
    return err({
      message: `the sandbox could not be woken: ${woken.error.message}`,
      answered: false,
    });
  }
  return (await post()).mapErr(({ message, answered, code }) => ({ message, answered, code }));
}
