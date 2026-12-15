/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * What a run's waits do when the account usage limit cut a thread (openspec
 * factory-account-limit-pause, D2/D3): note the limit on the enabler's account
 * pause, say on the run that it waits, let the thread go on once the pause
 * lifted or the run is its probe, continue it on the enabler's runner, and
 * lift the pause when this run's probe got past the limit. The waiter
 * (`factory-thread-waits.ts`) decides when each is called.
 */

import type { Result } from 'neverthrow';

import { log } from '../../../../lib/logger.js';
import { metric } from '../../../../lib/telemetry.js';
import { type AccountPausesRepository, createFactoryRunsRepository } from '../../runs/index.js';
import {
  ACCOUNT_LIMIT_CONTINUE_PROMPT,
  type AccountLimitHooks,
  type ThreadAccountLimit,
} from '../factory-thread-waits.js';

/** One pause transition, logged and counted (`factory.account_limit`). */
function noteAccountPauseTransition(
  transition: string,
  details: Record<string, string | number | null>,
): void {
  log.info(`Issue factory account-limit pause: ${transition}`, {
    namespace: 'factory',
    transition,
    ...details,
  });
  metric('factory.account_limit', 1, { type: 'sum', attributes: { transition } });
}

export interface AccountLimitHookDeps {
  pauses: AccountPausesRepository;
  runs: Pick<ReturnType<typeof createFactoryRunsRepository>, 'noteAccountLimitWait'>;
  /** A follow-up on the thread owner's runner (never another). */
  send: (threadId: string, content: string) => Promise<Result<void, string>>;
}

export function accountLimitHooks(
  deps: AccountLimitHookDeps,
  scope: { runId: string; userId: string },
): AccountLimitHooks {
  const { pauses, runs, send } = deps;
  const { runId, userId } = scope;
  const keyOf = (limit: ThreadAccountLimit) => ({ userId, provider: limit.provider });
  const warn = (message: string, error: string) =>
    log.warn(message, { namespace: 'factory', runId, error });

  /** Say (a reset, or null when unknown) or stop saying (null) on the run that it waits for the limit. */
  const say = async (wait: { resetsAt: string | null } | null) => {
    const noted = await runs.noteAccountLimitWait(runId, wait);
    if (noted.isErr())
      warn('Issue factory could not record the account-limit wait', noted.error.message);
  };

  return {
    async hit(limit) {
      const key = keyOf(limit);
      const seen = { resetsAt: limit.resetsAt, window: limit.window };
      const pause = await pauses.active(key);
      const probe =
        pause.isOk() && pause.value?.state === 'probing' && pause.value.probeRunId === runId;
      if (probe) {
        const moved = await pauses.probeHitLimit(key, runId, seen);
        if (moved.isOk() && moved.value) {
          noteAccountPauseTransition('probe_hit_limit', { userId, runId, resetsAt: seen.resetsAt });
        }
      } else {
        const noted = await pauses.noteLimit(key, seen);
        if (noted.isErr())
          warn('Issue factory could not note the account usage limit', noted.error.message);
        else if (noted.value !== 'unchanged') {
          noteAccountPauseTransition(noted.value, { userId, runId, resetsAt: seen.resetsAt });
        }
      }
      await say({ resetsAt: limit.resetsAt });
    },

    async mayContinue(limit) {
      const pause = await pauses.active(keyOf(limit));
      // A storage error keeps the run waiting: the next look asks again.
      if (pause.isErr()) return false;
      const open = pause.value;
      return open === null || (open.state === 'probing' && open.probeRunId === runId);
    },

    async continue(threadId) {
      const sent = await send(threadId, ACCOUNT_LIMIT_CONTINUE_PROMPT);
      if (sent.isOk()) await say(null);
      return sent;
    },

    async passed(limit) {
      const lifted = await pauses.probePassed(keyOf(limit), runId);
      if (lifted.isOk() && lifted.value)
        noteAccountPauseTransition('probe_passed', { userId, runId });
    },
  };
}
