import { describe, expect, test } from 'bun:test';

import {
  CI_BLOCKED_CAUSE_TEXT,
  CI_BLOCKED_REASON,
  CI_COMMIT_CHECKED,
} from '../ci-blocked-cause.js';
import {
  FACTORY_RUN_ENDED_STATES,
  FACTORY_RUN_HELD_STATES,
  FACTORY_RUN_IN_FLIGHT_STATES,
  FACTORY_RUN_PARKED_STATES,
  FACTORY_RUN_REASON_TEXT,
  FACTORY_RUN_SETTLED_STATES,
  FACTORY_RUN_STATE_LIST,
  FACTORY_RUN_WAITING_STATES,
  decodeFactoryRunReason,
  encodeFactoryRunReason,
  factoryRunRunsNothing,
  type FactoryRunFixedReasonKind,
  type FactoryRunReason,
  type FactoryRunState,
} from '../contracts/factory-run-vocabulary.js';

const sorted = (states: readonly FactoryRunState[]) => [...states].sort();

describe('the state table', () => {
  test('derives the sets the readers used before it', () => {
    // The server's sets (runs/factory-runs-model.ts before this change).
    expect(sorted(FACTORY_RUN_ENDED_STATES)).toEqual(
      sorted(['merged', 'no_change', 'done', 'failed', 'stopped']),
    );
    expect(sorted(FACTORY_RUN_PARKED_STATES)).toEqual(
      sorted(['waiting_human', 'needs_info', 'needs_spec']),
    );
    expect(FACTORY_RUN_HELD_STATES).toEqual(['on_hold']);
    expect(FACTORY_RUN_WAITING_STATES).toEqual(['requested']);
    // The server's IN_FLIGHT_STATES, and the client's MOVING (factory-run-labels.ts).
    expect(sorted(FACTORY_RUN_IN_FLIGHT_STATES)).toEqual(
      sorted([
        'queued',
        'triaging',
        'working',
        'pr_open',
        'waiting_ci',
        'fixing',
        'reviewing',
        'merging',
      ]),
    );
    // The client's ENDED_FACTORY_STATES: ended, or on hold.
    expect(sorted(FACTORY_RUN_STATE_LIST.filter(factoryRunRunsNothing))).toEqual(
      sorted(['merged', 'no_change', 'done', 'failed', 'stopped', 'on_hold']),
    );
  });

  test('every state is in exactly one phase', () => {
    const phases = [
      ...FACTORY_RUN_WAITING_STATES,
      ...FACTORY_RUN_IN_FLIGHT_STATES,
      ...FACTORY_RUN_PARKED_STATES,
      ...FACTORY_RUN_HELD_STATES,
      ...FACTORY_RUN_ENDED_STATES,
    ];
    expect(sorted(phases)).toEqual(sorted(FACTORY_RUN_STATE_LIST));
  });

  test('settled is ended without a failure', () => {
    expect(sorted(FACTORY_RUN_SETTLED_STATES)).toEqual(
      sorted(['merged', 'done', 'no_change', 'stopped']),
    );
  });
});

describe('the reason codec', () => {
  test('pins the stored text of every fixed reason', () => {
    // Stored rows, SQL comparisons and metric event names use these texts.
    expect(FACTORY_RUN_REASON_TEXT).toEqual({
      'no-review': 'no review',
      'review-failed': 'review failed',
      'high-risk': 'high risk',
      'history-rewritten': 'branch history rewritten',
      'merge-rounds-spent': 'merge rounds spent',
      stacked: 'stacked',
      'merge-queue': 'merge queue',
      'base-moving': 'base keeps moving',
      'no-change': 'no change',
      'not-pushed': 'not pushed',
      'needs-info': 'needs info',
      'no-verdict': 'review gave no verdict',
      'pr-closed': 'Its pull request was closed without a merge.',
    });
  });

  const ciText = `${CI_BLOCKED_REASON}: build (${CI_BLOCKED_CAUSE_TEXT['actions-budget']}) ${CI_COMMIT_CHECKED} abc1234`;
  const reasons: FactoryRunReason[] = [
    ...(Object.keys(FACTORY_RUN_REASON_TEXT) as FactoryRunFixedReasonKind[]).map((kind) => ({
      kind,
    })),
    { kind: 'ci-blocked', text: ciText, commit: 'abc1234', causes: ['actions-budget'] },
    { kind: 'proof-failed-on-head', sha: 'def5678', finding: 'the test passes on the base' },
    { kind: 'message', text: 'implement[agent] failed: the agent crashed' },
  ];

  test.each(reasons.map((reason) => [reason.kind, reason] as const))(
    'round-trips %s',
    (_kind, reason) => {
      expect(decodeFactoryRunReason(encodeFactoryRunReason(reason))).toEqual(reason);
    },
  );

  test('reads the text a parked proof failure was stored with', () => {
    expect(
      decodeFactoryRunReason('Regression proof failed on the new head 0a1b2c3: no regression test'),
    ).toEqual({ kind: 'proof-failed-on-head', sha: '0a1b2c3', finding: 'no regression test' });
  });

  test('reads unknown text as the server’s own message, and nothing as null', () => {
    expect(decodeFactoryRunReason('The flow "x" could not be loaded: gone')).toEqual({
      kind: 'message',
      text: 'The flow "x" could not be loaded: gone',
    });
    expect(decodeFactoryRunReason(null)).toBeNull();
    expect(decodeFactoryRunReason('')).toBeNull();
  });
});
