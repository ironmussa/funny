/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * Whether a factory admits new runs, given its enabler's 5-hour account usage
 * (issue #799). At the factory's threshold nothing new starts, so the runs in
 * flight keep what is left of the window instead of being cut by the limit
 * (whose pause is `factory-account-limit.ts`). Computed at each tick from the
 * stored reading, never stored itself: it ends by itself when the window
 * resets, a newer reading is lower, the threshold is raised or the reading gets
 * old. Whatever is not known admits, as before.
 */

import { type FactoryUsageHold, USAGE_HOLD_REASON } from '@funny/shared/contracts/factory';
import { errorMessage } from '@funny/shared/errors';

import { log } from '../../../lib/logger.js';
import { getProjectBinding } from '../../agent-execution-profile-repository.js';
import { type AccountUsageReading, accountUsageOf } from '../runs/index.js';
import type { WatchedFactory } from '../settings/index.js';

/**
 * How old a reading may be and still hold: the window's own length, since an
 * older one describes a window that ended. A shorter age would end the hold
 * before the reset, because a held factory runs nothing that reads the usage.
 */
export const MAX_USAGE_READING_AGE_MS = 5 * 60 * 60 * 1000;

/** The factory's side of the question: whose account, for which project, up to where. */
type UsageHoldFactory = Pick<
  WatchedFactory,
  'projectId' | 'userId' | 'enabled' | 'usageHoldPercent'
>;

/** The hold one reading makes at `now`, or null. */
function holdOf(
  { utilization, resetsAt, readAt }: AccountUsageReading,
  threshold: number,
  now: number,
): FactoryUsageHold | null {
  if (utilization === null || utilization < threshold) return null;
  if (resetsAt !== null && Date.parse(resetsAt) <= now) return null;
  if (now - Date.parse(readAt) > MAX_USAGE_READING_AGE_MS) return null;
  return { utilization, threshold, resetsAt };
}

/** The later of two holds; one with an unknown reset counts as the last to end. */
function later(a: FactoryUsageHold | null, b: FactoryUsageHold | null): FactoryUsageHold | null {
  if (!a || !b) return a ?? b;
  if (a.resetsAt === null || b.resetsAt === null) return a.resetsAt === null ? a : b;
  return a.resetsAt >= b.resetsAt ? a : b;
}

/**
 * The usage that keeps `factory` from admitting new runs, or null (a paused
 * factory starts nothing anyway). Only the login its agents would use counts:
 * the execution profile the enabler bound to the project for that provider,
 * else the default login. Never rejects: a failed read is logged and holds
 * nothing.
 */
export async function accountUsageHold(
  factory: UsageHoldFactory,
  now: number = Date.now(),
): Promise<FactoryUsageHold | null> {
  if (!factory.enabled) return null;
  try {
    const readings = await accountUsageOf(factory.userId);
    if (readings.isErr()) throw new Error(readings.error.message);
    const holding = readings.value.filter(
      (reading) => holdOf(reading, factory.usageHoldPercent, now) !== null,
    );
    if (holding.length === 0) return null;
    const { profile } = await getProjectBinding(factory.projectId, factory.userId);
    return holding
      .filter(
        ({ provider, profileId }) =>
          profileId === (profile?.provider === provider ? profile.id : null),
      )
      .map((reading) => holdOf(reading, factory.usageHoldPercent, now))
      .reduce(later, null);
  } catch (error) {
    log.warn('Issue factory could not read the account usage', {
      namespace: 'factory',
      userId: factory.userId,
      projectId: factory.projectId,
      error: errorMessage(error),
    });
    return null;
  }
}

/** Why the factory admits nothing new while the usage holds it. */
export function usageHoldReason({ utilization, threshold, resetsAt }: FactoryUsageHold): string {
  const until = resetsAt ? `until ${resetsAt}` : 'until it goes down (reset time unknown)';
  return `${USAGE_HOLD_REASON} is at ${Math.floor(utilization)} %, and this factory starts nothing new from ${threshold} %. Runs in progress go on; new ones wait ${until}.`;
}
