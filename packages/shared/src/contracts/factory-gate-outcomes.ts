/**
 * What the issue factory records about each decision its gates make on a run,
 * and how the run got past it (openspec factory-gate-outcomes). Read by the
 * gate audit; no gate reads it to decide.
 */

/** The gates a run passes through. */
export const FACTORY_GATES = [
  'triage',
  'spec',
  'admission',
  'ci',
  'review',
  'regression_proof',
  'risk',
  'merge',
  'integrate',
  'pr_comments',
] as const;
export type FactoryGate = (typeof FACTORY_GATES)[number];

/**
 * What a gate decided: let the run through (`pass`), judged it failing
 * (`fail`), held it for something outside the agent (`hold`), sent the change
 * back to the agent (`sent_back`), or let it through on something earlier
 * (`waived`: a proof carried from an earlier commit).
 */
export const FACTORY_GATE_OUTCOMES = ['pass', 'fail', 'hold', 'sent_back', 'waived'] as const;
export type FactoryGateOutcome = (typeof FACTORY_GATE_OUTCOMES)[number];

/** The outcomes that keep the run at the gate until something resolves them. */
export const HOLDING_GATE_OUTCOMES: ReadonlySet<FactoryGateOutcome> = new Set([
  'fail',
  'hold',
  'sent_back',
]);

/** `enforce`: the decision held or let the run through. `shadow` is reserved (not written yet). */
export type FactoryGateMode = 'enforce' | 'shadow';

/** `open` until the run gets past the gate; `resolved` once, by compare-and-set. */
export type FactoryGateState = 'open' | 'resolved';

/** Who got the run past a holding decision. */
export const FACTORY_GATE_RESOLVERS = ['agent', 'person', 'automatic'] as const;
export type FactoryGateResolver = (typeof FACTORY_GATE_RESOLVERS)[number];

/** A stored value read back as one of `values`, or null when it is not one. */
function oneOf<T extends string>(values: readonly T[], value: string | null): T | null {
  return values.find((known) => known === value) ?? null;
}

export interface FactoryGateOutcomeRecord {
  id: string;
  runId: string;
  factoryId: string;
  gate: FactoryGate;
  /** The commit the gate judged, when it judged one. */
  headSha: string | null;
  outcome: FactoryGateOutcome;
  /** A short code: why it held or failed (`red`, `high-risk`, `paths-overlap`, …). */
  reason: string | null;
  mode: FactoryGateMode;
  state: FactoryGateState;
  /** The agent thread that decided, and its cost when it decided. */
  threadId: string | null;
  costUsd: number | null;
  startedAt: string | null;
  decidedAt: string;
  resolvedBy: FactoryGateResolver | null;
  resolvedAt: string | null;
  /** The commit the run carried on with past the gate. */
  carriedSha: string | null;
}

/** A `factory_gate_outcomes` row as stored, its enums as plain text. */
export interface StoredGateOutcome extends Omit<
  FactoryGateOutcomeRecord,
  'gate' | 'outcome' | 'mode' | 'state' | 'resolvedBy'
> {
  gate: string;
  outcome: string;
  mode: string;
  state: string;
  resolvedBy: string | null;
}

/** A stored row as a record; null for one whose gate or outcome this build does not know. */
export function readGateOutcome(row: StoredGateOutcome): FactoryGateOutcomeRecord | null {
  const gate = oneOf(FACTORY_GATES, row.gate);
  const outcome = oneOf(FACTORY_GATE_OUTCOMES, row.outcome);
  if (!gate || !outcome) return null;
  return {
    ...row,
    gate,
    outcome,
    mode: row.mode === 'shadow' ? 'shadow' : 'enforce',
    state: row.state === 'resolved' ? 'resolved' : 'open',
    resolvedBy: oneOf(FACTORY_GATE_RESOLVERS, row.resolvedBy),
  };
}
