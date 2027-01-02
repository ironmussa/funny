import { failure, type PulsePort } from '@funny/api';
import { err, ok } from 'neverthrow';

import {
  getOrCreatePulseThread,
  getPulseCounts,
  getPulseSettings,
  listPulseIndex,
  markPulseItemsSeen,
  upsertPulseSettings,
} from '../../services/pulse/index.js';
import type { BrowserEvent } from '../../services/runner-ports.js';
import type { RunnerPorts } from '../../services/runner-thread-launcher.js';

export function createPulsePort(
  runnerPorts: RunnerPorts | undefined,
  browserEvents?: { toUser(userId: string, event: BrowserEvent): void },
): PulsePort {
  return {
    async state(userId, query) {
      const [settings, counts, items] = await Promise.all([
        getPulseSettings(userId),
        getPulseCounts(userId),
        listPulseIndex(userId, query),
      ]);
      return ok({
        threadId: settings.threadId,
        paused: settings.paused,
        counts,
        items,
      });
    },

    async ensureThread(userId) {
      if (!runnerPorts) {
        return err(failure(502, 'No online runner available to start Pulse', 'runner-unavailable'));
      }
      const result = await getOrCreatePulseThread(userId, runnerPorts);
      if (!result.threadId) {
        return err(
          failure(
            502,
            result.error ?? 'No online runner available to start Pulse',
            'runner-unavailable',
          ),
        );
      }
      return ok({ threadId: result.threadId });
    },

    async markSeen(userId, input) {
      const marked = await markPulseItemsSeen(userId, input);
      const [counts, settings] = await Promise.all([
        getPulseCounts(userId),
        getPulseSettings(userId),
      ]);
      browserEvents?.toUser(userId, {
        type: 'pulse:updated',
        threadId: settings.threadId ?? 'pulse',
        data: counts,
      });
      return ok({ marked });
    },

    async setPaused(userId, paused) {
      await upsertPulseSettings(userId, { paused });
      return ok({ paused });
    },
  };
}
