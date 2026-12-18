/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * How often a run waited for a person, from its gate outcome records
 * (openspec factory-outcomes-over-time, D4): a holding record a person
 * resolved, or one still open on a run that waits for a person, is on hold or
 * has ended. A hold the agent or the factory got past by itself is not one.
 */

import type { FactoryRunState } from '@funny/shared/contracts/factory';
import {
  HOLDING_GATE_OUTCOMES,
  type FactoryGateOutcomeRecord,
} from '@funny/shared/contracts/factory-gate-outcomes';
import {
  FACTORY_RUN_ENDED_STATES,
  FACTORY_RUN_HELD_STATES,
  FACTORY_RUN_PARKED_STATES,
} from '@funny/shared/contracts/factory-run-vocabulary';

/** Where an open hold can only be passed by a person: parked, on hold, or ended. */
const WAITS_FOR_PERSON: ReadonlySet<FactoryRunState> = new Set([
  ...FACTORY_RUN_PARKED_STATES,
  ...FACTORY_RUN_HELD_STATES,
  ...FACTORY_RUN_ENDED_STATES,
]);

export interface PersonWaits {
  /** Whether the run has any gate outcome record (runs from before have none). */
  recorded: boolean;
  /** Times it was held until a person acted. */
  waits: number;
  /** How long each hold a person resolved lasted, in milliseconds. */
  waitMs: number[];
}

export function personWaitsOf(
  run: { state: FactoryRunState },
  records: readonly FactoryGateOutcomeRecord[],
): PersonWaits {
  let waits = 0;
  const waitMs: number[] = [];
  for (const record of records) {
    if (!HOLDING_GATE_OUTCOMES.has(record.outcome)) continue;
    if (record.state === 'resolved' && record.resolvedBy === 'person') {
      waits += 1;
      const lasted = Date.parse(record.resolvedAt ?? '') - Date.parse(record.decidedAt);
      if (Number.isFinite(lasted) && lasted >= 0) waitMs.push(lasted);
    } else if (record.state === 'open' && WAITS_FOR_PERSON.has(run.state)) {
      waits += 1;
    }
  }
  return { recorded: records.length > 0, waits, waitMs };
}
