/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * What every wake of the server's own shares: the factory's run wake (openspec
 * project-orchestrator-tools, D7) and an orchestrator's crew wake (openspec
 * orchestrator-crew-wake). Which events a wake tells, and when, is each one's.
 */
import type { ServerMessageSource } from '@funny/shared/contracts/thread-messages';
import type { Result, ResultAsync } from 'neverthrow';

import type { RunnerPorts } from './runner-thread-launcher.js';
import { postThreadFollowUp, type FollowUpError } from './thread-follow-ups.js';

/** Why a wake was not delivered, with the runner's machine-readable reason when it gave one. */
export type WakeFailure = Pick<FollowUpError, 'message' | 'code'>;

/** One wake, with its claim as its store writes it. */
export interface ClaimedWake<Claim, Failure> {
  /** A compare-and-set on what was read; null when another process won. */
  claim: () => ResultAsync<Claim | null, unknown>;
  send: (claim: Claim) => Promise<Result<void, Failure>>;
  /** Undoes the claim, so that a later pass delivers the same events, or ends what none can. */
  putBack: (claim: Claim, failure: Failure) => ResultAsync<unknown, unknown>;
}

export type ClaimedWakeOutcome<Failure> =
  | { kind: 'delivered' | 'lost' }
  | { kind: 'failed'; error: Failure };

/**
 * Claims a wake before it is sent, so it is delivered once across server
 * processes, and puts the claim back when the delivery failed.
 */
export async function deliverClaimedWake<Claim, Failure>(
  wake: ClaimedWake<Claim, Failure>,
): Promise<ClaimedWakeOutcome<Failure>> {
  const claim = (await wake.claim()).unwrapOr(null);
  if (claim === null) return { kind: 'lost' };
  const sent = await wake.send(claim);
  if (sent.isOk()) return { kind: 'delivered' };
  await wake.putBack(claim, sent.error);
  return { kind: 'failed', error: sent.error };
}

/**
 * Sends a wake to a thread on its owner's runner (never another's), saved with
 * `source` as its author. The browser route refuses this field.
 */
export async function postServerWake(
  ports: RunnerPorts,
  wake: {
    userId: string;
    threadId: string;
    content: string;
    source: ServerMessageSource;
    disallowedTools?: readonly string[];
  },
): Promise<Result<void, WakeFailure>> {
  return postThreadFollowUp(
    ports,
    wake.userId,
    wake.threadId,
    {
      content: wake.content,
      ...(wake.disallowedTools && wake.disallowedTools.length > 0
        ? { disallowedTools: [...wake.disallowedTools] }
        : null),
      threadMessage: {
        id: `${wake.source}-wake-${crypto.randomUUID()}`,
        fromThreadId: wake.threadId,
        fromTitle: wake.source,
        chainDepth: 0,
        source: wake.source,
      },
    },
    null,
  );
}
