/**
 * @domain subdomain: Issue Factory
 * @domain type: domain-service
 * @domain layer: domain
 *
 * How a held gate outcome is resolved (openspec factory-gate-outcomes, D3):
 * a pure function of the stored record and what just happened to its run.
 * The writer applies it with a compare-and-set from `open` to `resolved`.
 */

import type {
  FactoryGate,
  FactoryGateOutcomeRecord,
  FactoryGateResolver,
} from '@funny/shared/contracts/factory-gate-outcomes';

/** What happened to a run that may get it past a held gate. */
export type GateEvent =
  /** The same gate decided again and let the run through, on `sha`. */
  | { kind: 'passed'; gate: FactoryGate; sha: string | null }
  /** A member acted on the run (approve, retry, take-over) for these gates, carrying on with `sha`. */
  | { kind: 'person'; gates: readonly FactoryGate[]; sha: string | null }
  /** A queued run that waited was admitted. */
  | { kind: 'admitted' }
  /** The run merged `sha`: whatever still held it, it got past. */
  | { kind: 'merged'; sha: string | null };

export interface GateResolution {
  resolvedBy: FactoryGateResolver;
  carriedSha: string | null;
}

/** The resolution `event` brings to `record`, or null when it brings none. */
export function resolveGate(
  record: Pick<FactoryGateOutcomeRecord, 'gate' | 'headSha' | 'state'>,
  event: GateEvent,
): GateResolution | null {
  if (record.state !== 'open') return null;
  switch (event.kind) {
    case 'passed':
      if (event.gate !== record.gate) return null;
      // A new commit got it through: the agent changed the code. The same one: it passed by itself.
      return {
        resolvedBy:
          event.sha !== null && record.headSha !== null && event.sha !== record.headSha
            ? 'agent'
            : 'automatic',
        carriedSha: event.sha,
      };
    case 'person':
      return event.gates.includes(record.gate)
        ? { resolvedBy: 'person', carriedSha: event.sha }
        : null;
    case 'admitted':
      return record.gate === 'admission' ? { resolvedBy: 'automatic', carriedSha: null } : null;
    case 'merged':
      return { resolvedBy: 'automatic', carriedSha: event.sha };
  }
}
