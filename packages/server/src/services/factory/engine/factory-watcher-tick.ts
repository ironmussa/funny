/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: application-service
 * @domain layer: application
 *
 * One poll of a factory: never overlapped by the next one, never rejecting,
 * and saying in the log which part of it is slow. A tick that hangs used to
 * leave only "tick skipped" lines.
 */

import { errorMessage } from '@funny/shared/errors';

import { log } from '../../../lib/logger.js';
import type { FactoryWatcherContext } from './factory-watcher-state.js';

/** A tick longer than this is logged with the part it was in last. */
const SLOW_TICK_MS = 60_000;

type Ticking = Pick<FactoryWatcherContext, 'busy' | 'tickPhases'>;

/** Note that the factory's tick enters `phase`. Only the tick itself may call it. */
export function enterTickPhase(
  w: Pick<FactoryWatcherContext, 'tickPhases'>,
  id: string,
  phase: string,
): void {
  const now = Date.now();
  w.tickPhases.set(id, { phase, tickAt: w.tickPhases.get(id)?.tickAt ?? now, phaseAt: now });
}

/**
 * Run `fire` as the factory's tick unless its previous tick still runs. A
 * rejection is logged here; it is never passed on to a timer.
 */
export function runTick(w: Ticking, id: string, fire: () => Promise<void>): Promise<void> {
  if (w.busy.has(id)) {
    const at = w.tickPhases.get(id);
    const now = Date.now();
    log.info('Issue factory tick skipped: the previous tick is still running', {
      namespace: 'factory',
      factoryId: id,
      phase: at?.phase ?? null,
      phaseMs: at ? now - at.phaseAt : null,
      tickMs: at ? now - at.tickAt : null,
    });
    return Promise.resolve();
  }
  w.busy.add(id);
  // A phase noted between two ticks would make this one look a minute older.
  w.tickPhases.delete(id);
  enterTickPhase(w, id, 'read factory');
  return fire()
    .catch((cause: unknown) => {
      log.error('Issue factory tick failed', {
        namespace: 'factory',
        factoryId: id,
        phase: w.tickPhases.get(id)?.phase ?? null,
        error: errorMessage(cause),
      });
    })
    .finally(() => {
      const at = w.tickPhases.get(id);
      const now = Date.now();
      if (at && now - at.tickAt >= SLOW_TICK_MS) {
        log.warn('Issue factory tick was slow', {
          namespace: 'factory',
          factoryId: id,
          tickMs: now - at.tickAt,
          lastPhase: at.phase,
          lastPhaseMs: now - at.phaseAt,
        });
      }
      w.tickPhases.delete(id);
      w.busy.delete(id);
    });
}
