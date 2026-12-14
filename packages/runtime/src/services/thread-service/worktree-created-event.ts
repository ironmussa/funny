/**
 * @domain subdomain: Thread Management
 * @domain type: app-service
 * @domain layer: application
 *
 * The `worktree:created` thread event: the worktree a new worktree thread was
 * given (or why it could not be), with its setup steps as they ended. The
 * live `worktree:setup` steps only live in the browser's memory; this event
 * keeps the card in the conversation after the setup and across reloads.
 */

import type { WorktreeCreatedEventData, WorktreeCreatedStep } from '@funny/shared';
import type { DomainError } from '@funny/shared/errors';
import type { Result } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { getServices } from '../service-registry.js';
import { wsBroker } from '../ws-broker.js';

const EVENT_TYPE = 'worktree:created';

/** Longest step error kept on the event (stderr of a failed command can be huge). */
const MAX_STEP_ERROR_CHARS = 4000;

/** Records each setup step's last state, in the order the steps first appeared. */
export function worktreeStepLog() {
  const steps = new Map<string, WorktreeCreatedStep>();
  return {
    observe: (step: string, label: string, status: string, error?: string) => {
      const entry: WorktreeCreatedStep = {
        label,
        // SAFETY: SetupProgressFn reports only the GitProgressStep statuses.
        status: status as WorktreeCreatedStep['status'],
      };
      if (error) entry.error = error.slice(0, MAX_STEP_ERROR_CHARS);
      steps.set(step, entry);
    },
    list: (): WorktreeCreatedStep[] => [...steps.values()],
  };
}

/**
 * Store the event and send it to the owner's browser. Never fails: a thread
 * whose card could not be stored still gets its worktree and its agent.
 */
export async function recordWorktreeCreated(
  userId: string,
  threadId: string,
  data: WorktreeCreatedEventData,
): Promise<void> {
  const payload = { ...data, steps: data.steps.map((step) => ({ ...step })) };
  try {
    await getServices().threadEvents.saveThreadEvent(threadId, EVENT_TYPE, payload);
  } catch (error) {
    log.warn('Failed to store the worktree:created event', {
      namespace: 'thread-service',
      threadId,
      error: String(error),
    });
  }
  wsBroker.emitToUser(userId, {
    type: 'thread:event',
    threadId,
    data: {
      event: {
        id: crypto.randomUUID(),
        threadId,
        type: EVENT_TYPE,
        data: JSON.stringify(payload),
        createdAt: new Date().toISOString(),
      },
    },
  });
}

/** Record how a worktree preparation ended (its path, or why it failed). */
export function recordPreparedWorktree(
  userId: string,
  threadId: string,
  worktree: { branch: string; baseBranch?: string; steps: WorktreeCreatedStep[] },
  result: Result<string, DomainError>,
): Promise<void> {
  return recordWorktreeCreated(
    userId,
    threadId,
    result.match(
      (worktreePath) => ({ ok: true, ...worktree, worktreePath }),
      (error) => ({ ok: false, ...worktree, error: error.message }),
    ),
  );
}
