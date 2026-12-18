/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * How a flow run ends (openspec factory-run-settlement): a pure decision over
 * the flow's result and the run's facts. `factory-flow-runs-settle.ts`
 * performs the outcome it names (writes, notification, log).
 */

import { IN_FLIGHT_STATES, type FactoryRunState } from '../runs/index.js';

/** What decides a flow run's end. */
export interface SettleFacts {
  /** How the flow ended; `cancelled` when it was stopped or shut down. */
  result: 'completed' | 'failed' | 'cancelled';
  /** The run's state. */
  state: FactoryRunState;
  hasIssue: boolean;
  prOpen: boolean;
  /** An agent thread was recorded on the run, or a retry reopened it. */
  agentsRan: boolean;
}

/** How a flow run ends; each kind is one branch of the table in the design (D2). */
export type Settlement =
  /** Stopped, or the run already left flight (held, ended, stopped, merged, on hold): nothing to write. */
  | { kind: 'none' }
  /** A step parked the run for a person, then the flow failed: note the step, notify. */
  | { kind: 'parked-by-step' }
  /** No agent ever ran: dropped (a sent run goes back in line). */
  | { kind: 'dropped-unstarted' }
  /** Failed with its pull request open: parked at the failed step. */
  | { kind: 'parked-at-step' }
  | { kind: 'failed' }
  /** Completed without an issue and without a pull request. */
  | { kind: 'done' }
  /** Completed: it waits for the member. */
  | { kind: 'parked-ready' };

export type SettlementKind = Settlement['kind'];

/** The states whose run a flow's end still settles: in flight, or parked by one of its steps. */
const SETTLED_FROM: ReadonlySet<FactoryRunState> = new Set<FactoryRunState>([
  ...IN_FLIGHT_STATES,
  'waiting_human',
]);

/** How a flow run ends, from its facts. Pure. */
export function settlementOf(facts: SettleFacts): Settlement {
  if (facts.result === 'cancelled') return { kind: 'none' };
  // Held by triage, ended by a step, or taken out of flight by another writer, which owns its end.
  if (!SETTLED_FROM.has(facts.state)) return { kind: 'none' };
  if (facts.result === 'completed') {
    // A run without an issue that opened no pull request has nothing left to follow.
    return facts.hasIssue || facts.prOpen ? { kind: 'parked-ready' } : { kind: 'done' };
  }
  // A step parked it for a person (a gate a member rejected may come before any agent).
  if (facts.state === 'waiting_human') return { kind: 'parked-by-step' };
  if (!facts.agentsRan) return { kind: 'dropped-unstarted' };
  if (facts.prOpen) return { kind: 'parked-at-step' };
  return { kind: 'failed' };
}

/** How a flow's end is logged. */
export interface FlowEndLog {
  level: 'info' | 'warn';
  message: string;
  /** The flow's last error: why the run failed (`error`), or only why it waits (`reason`). */
  fields: { error?: string; reason?: string };
}

/**
 * The log line of a flow's end. A flow stops with an error whenever a step
 * does not let it go on, and most of those are waits: a run held for another
 * run's files, parked for a member's approval. Only a settlement that fails
 * the run reads as a failure, so a search for failed runs finds those alone.
 * Pure.
 */
export function flowEndLog(
  result: SettleFacts['result'],
  settlement: SettlementKind,
  error: string | undefined,
): FlowEndLog {
  if (result !== 'failed') return { level: 'info', message: 'Issue factory run ended', fields: {} };
  switch (settlement) {
    case 'none':
      return {
        level: 'info',
        message: 'Issue factory run left its flow',
        fields: { reason: error },
      };
    case 'parked-by-step':
      return {
        level: 'info',
        message: 'Issue factory run parked by a step',
        fields: { reason: error },
      };
    default:
      return { level: 'warn', message: 'Issue factory run failed', fields: { error } };
  }
}
