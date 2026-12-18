import { describe, expect, test } from 'bun:test';

import {
  flowEndLog,
  settlementOf,
  type SettleFacts,
  type SettlementKind,
} from '../../../services/factory/engine/factory-run-settlement.js';

const facts = (over: Partial<SettleFacts>): SettleFacts => ({
  result: 'failed',
  state: 'working',
  hasIssue: true,
  prOpen: false,
  agentsRan: true,
  ...over,
});

// One row per line of the design's table (D2), then the stored states only the
// stored read meets (D3).
const ROWS: [string, Partial<SettleFacts>, SettlementKind][] = [
  ['cancelled, in flight', { result: 'cancelled' }, 'none'],
  ['cancelled, parked by a step', { result: 'cancelled', state: 'waiting_human' }, 'none'],
  ['failed, held by triage on its issue', { state: 'needs_info' }, 'none'],
  ['failed, held by triage on its spec', { state: 'needs_spec' }, 'none'],
  ['failed, held for paths', { state: 'requested' }, 'none'],
  ['failed, ended by a step (no change)', { state: 'no_change', prOpen: true }, 'none'],
  ['failed, ended by a step (done)', { state: 'done' }, 'none'],
  ['failed, no agent ran', { agentsRan: false }, 'dropped-unstarted'],
  [
    'failed, no agent ran, pull request open',
    { agentsRan: false, prOpen: true },
    'dropped-unstarted',
  ],
  ['failed, parked by a step', { state: 'waiting_human' }, 'parked-by-step'],
  // A gate a member rejected before any agent ran: their answer is kept, not dropped.
  [
    'failed, parked by a step, no agent ran',
    { state: 'waiting_human', agentsRan: false },
    'parked-by-step',
  ],
  [
    'failed, parked by a step, pull request open',
    { state: 'waiting_human', prOpen: true },
    'parked-by-step',
  ],
  ['failed, pull request open', { state: 'waiting_ci', prOpen: true }, 'parked-at-step'],
  ['failed, otherwise', { state: 'working' }, 'failed'],
  ['failed, otherwise (triaging)', { state: 'triaging' }, 'failed'],
  ['completed, no issue, no pull request', { result: 'completed', hasIssue: false }, 'done'],
  [
    'completed, no issue, pull request open',
    { result: 'completed', hasIssue: false, prOpen: true },
    'parked-ready',
  ],
  ['completed, with an issue', { result: 'completed' }, 'parked-ready'],
  ['completed, parked by a step', { result: 'completed', state: 'waiting_human' }, 'parked-ready'],
  ['failed, stopped', { state: 'stopped', prOpen: true }, 'none'],
  ['failed, merged', { state: 'merged', prOpen: true }, 'none'],
  ['failed, on hold', { state: 'on_hold' }, 'none'],
  ['failed, already failed', { state: 'failed' }, 'none'],
  ['completed, stopped', { result: 'completed', state: 'stopped' }, 'none'],
  ['completed, merged', { result: 'completed', state: 'merged', prOpen: true }, 'none'],
  ['completed, on hold', { result: 'completed', state: 'on_hold' }, 'none'],
];

describe('settlementOf', () => {
  test.each(ROWS)('%s', (_, over, kind) => {
    expect(settlementOf(facts(over)).kind).toBe(kind);
  });
});

describe('how a flow end is logged', () => {
  // On 2026-12-14 every wait read "run ended, outcome: failed, error: Waiting for #594".
  test('a run held for another run is not a failure', () => {
    expect(flowEndLog('failed', 'none', 'triage[triage] failed: Waiting for #594')).toEqual({
      level: 'info',
      message: 'Issue factory run left its flow',
      fields: { reason: 'triage[triage] failed: Waiting for #594' },
    });
  });

  test('a run parked for a member is not a failure', () => {
    expect(flowEndLog('failed', 'parked-by-step', 'Not merged: the change is high risk')).toEqual({
      level: 'info',
      message: 'Issue factory run parked by a step',
      fields: { reason: 'Not merged: the change is high risk' },
    });
  });

  test.each(['failed', 'parked-at-step', 'dropped-unstarted'] as const)(
    'a run that ends %s is a warning with its error',
    (settlement) => {
      expect(flowEndLog('failed', settlement, 'spawn_agent[implement] failed')).toEqual({
        level: 'warn',
        message: 'Issue factory run failed',
        fields: { error: 'spawn_agent[implement] failed' },
      });
    },
  );

  test('a completed flow is an end', () => {
    expect(flowEndLog('completed', 'parked-ready', undefined)).toEqual({
      level: 'info',
      message: 'Issue factory run ended',
      fields: {},
    });
  });
});
