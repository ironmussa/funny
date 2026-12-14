/**
 * @domain subdomain: Issue Factory
 * @domain type: domain-service
 * @domain layer: domain
 *
 * The per-gate audit summary of a factory's gate outcomes (openspec
 * factory-gate-outcomes, D7): pure arithmetic over the stored records. What a
 * gate cost and what it caught: how often it held the run, who got the run
 * past it, and whether a person approved the same commit unchanged.
 */

import {
  FACTORY_GATES,
  HOLDING_GATE_OUTCOMES,
  type FactoryGate,
  type FactoryGateOutcomeRecord,
} from '@funny/shared/contracts/factory-gate-outcomes';
import { median } from '@funny/shared/lib/median';

export interface GateSummary {
  gate: FactoryGate;
  decisions: number;
  /** Decisions that held the run or sent it back. */
  held: number;
  /** Of those: the agent changed the code. */
  byAgent: number;
  /** A person let the same commit through: the gate added only waiting. */
  byPersonUnchanged: number;
  /** A person let it through after a change. */
  byPersonChanged: number;
  /** It got past by itself (a re-run, an admission, the merge). */
  automatic: number;
  /** Still held: the run stopped, failed or still waits. */
  open: number;
  /** Median time a held decision kept the run, in ms (resolved ones); null without any. */
  medianHeldMs: number | null;
  /** What the deciding agent threads cost, in USD. */
  costUsd: number;
}

/** One summary per gate that decided at least once, in the gates' order. */
export function summarizeGateOutcomes(records: readonly FactoryGateOutcomeRecord[]): GateSummary[] {
  return FACTORY_GATES.flatMap((gate) => {
    const mine = records.filter((record) => record.gate === gate);
    if (mine.length === 0) return [];
    const held = mine.filter((record) => HOLDING_GATE_OUTCOMES.has(record.outcome));
    const by = (resolver: FactoryGateOutcomeRecord['resolvedBy']) =>
      held.filter((record) => record.state === 'resolved' && record.resolvedBy === resolver);
    const people = by('person');
    const unchanged = people.filter((record) => record.carriedSha === record.headSha);
    const heldMs = held.flatMap((record) =>
      record.state === 'resolved' && record.resolvedAt
        ? [Date.parse(record.resolvedAt) - Date.parse(record.decidedAt)]
        : [],
    );
    return [
      {
        gate,
        decisions: mine.length,
        held: held.length,
        byAgent: by('agent').length,
        byPersonUnchanged: unchanged.length,
        byPersonChanged: people.length - unchanged.length,
        automatic: by('automatic').length,
        open: held.filter((record) => record.state === 'open').length,
        medianHeldMs: median(heldMs),
        costUsd: mine.reduce((sum, record) => sum + (record.costUsd ?? 0), 0),
      },
    ];
  });
}
