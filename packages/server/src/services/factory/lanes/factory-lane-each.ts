/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: application-service
 * @domain layer: application
 *
 * The watcher's loop over a factory's lanes: each active lane a step is for,
 * one at a time, a failure of one logged and the next one still stepped.
 */
import { log } from '../../../lib/logger.js';
import type { FactoryLanesRepository, FactoryLaneView } from './factory-lanes.js';

export async function stepEachActiveLane(
  lanes: Pick<FactoryLanesRepository, 'list'>,
  factoryId: string,
  /** Whether the step is for this active lane. */
  wants: (lane: FactoryLaneView) => boolean,
  step: (lane: FactoryLaneView) => Promise<void>,
  /** What the log says when a lane's step fails. */
  failure: string,
): Promise<void> {
  const listed = await lanes.list(factoryId);
  if (listed.isErr()) return;
  for (const lane of listed.value) {
    if (lane.state !== 'active' || !wants(lane)) continue;
    await step(lane).catch((cause: unknown) => {
      log.warn(failure, {
        namespace: 'factory',
        factoryId,
        lane: lane.name,
        error: cause instanceof Error ? cause.message : String(cause),
      });
    });
  }
}
