import { describe, expect, test } from 'bun:test';

import {
  CI_BLOCKED_CAUSE_TEXT,
  CI_BLOCKED_REASON,
  CI_COMMIT_CHECKED,
} from '../ci-blocked-cause.js';
import {
  ACCOUNT_LIMIT_WAIT,
  accountLimitReason,
  FACTORY_RUN_ENDED_STATES,
  FACTORY_RUN_HELD_STATES,
  FACTORY_RUN_IN_FLIGHT_STATES,
  FACTORY_RUN_PARKED_STATES,
  FACTORY_RUN_REASON_TEXT,
  FACTORY_RUN_SETTLED_STATES,
  FACTORY_RUN_STATE_LIST,
  FACTORY_RUN_WAITING_STATES,
  HIGH_RISK_HOLD,
  isFactoryRunInDelivery,
  offeredFactoryRunControls,
  type FactoryRunControl,
  type FactoryRunOfferContext,
  type FactoryRunOfferInput,
  decodeFactoryRunReason,
  encodeFactoryRunReason,
  factoryRunRunsNothing,
  type FactoryRunFixedReasonKind,
  type FactoryRunReason,
  type FactoryRunState,
  FACTORY_RUN_SLOT_STATES,
  gateOpenReason,
  gateRejectedReason,
  gateTimedOutReason,
  isFactoryRunAtGate,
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
        'preparing',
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

  test('every in-flight state but preparing holds a slot (worktree-setup-queue)', () => {
    expect(sorted(FACTORY_RUN_SLOT_STATES)).toEqual(
      sorted(FACTORY_RUN_IN_FLIGHT_STATES.filter((state) => state !== 'preparing')),
    );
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
      'proof-impossible': 'only tests changed',
      'proof-runner-offline': 'runner offline for the regression proof',
      'pr-closed': 'Its pull request was closed without a merge.',
      'pr-comments': 'pull request comments',
      'runner-interrupted': 'waiting for the runner',
      preparing: 'preparing the worktree',
      'preparing-ready': 'worktree ready, waiting for a free slot',
    });
  });

  const ciText = `${CI_BLOCKED_REASON}: build (${CI_BLOCKED_CAUSE_TEXT['actions-budget']}) ${CI_COMMIT_CHECKED} abc1234`;
  const reasons: FactoryRunReason[] = [
    ...(Object.keys(FACTORY_RUN_REASON_TEXT) as FactoryRunFixedReasonKind[]).map((kind) => ({
      kind,
    })),
    { kind: 'ci-blocked', text: ciText, commit: 'abc1234', causes: ['actions-budget'] },
    { kind: 'proof-failed-on-head', sha: 'def5678', finding: 'the test passes on the base' },
    { kind: 'account-limit', resetsAt: '2026-12-15T19:40:00.000Z' },
    { kind: 'message', text: 'implement[agent] failed: the agent crashed' },
  ];

  test.each(reasons.map((reason) => [reason.kind, reason] as const))(
    'round-trips %s',
    (_kind, reason) => {
      expect(decodeFactoryRunReason(encodeFactoryRunReason(reason))).toEqual(reason);
    },
  );

  test('stores the account-limit wait with and without its reset time', () => {
    expect(encodeFactoryRunReason(accountLimitReason('2026-12-15T19:40:00.000Z'))).toBe(
      'account usage limit until 2026-12-15T19:40:00.000Z',
    );
    expect(encodeFactoryRunReason(accountLimitReason(null))).toBe(ACCOUNT_LIMIT_WAIT);
    expect(decodeFactoryRunReason(ACCOUNT_LIMIT_WAIT)).toEqual({
      kind: 'account-limit',
      resetsAt: null,
    });
  });

  test('an account-limit wait is not delivery', () => {
    expect(
      isFactoryRunInDelivery({
        state: 'waiting_human',
        failureReason: ACCOUNT_LIMIT_WAIT,
        prUrl: 'https://github.com/o/r/pull/1',
      }),
    ).toBe(false);
  });

  test('reads the text a parked proof failure was stored with', () => {
    expect(
      decodeFactoryRunReason('Regression proof failed on the new head 0a1b2c3: no regression test'),
    ).toEqual({ kind: 'proof-failed-on-head', sha: '0a1b2c3', finding: 'no regression test' });
  });

  test('a preparing run waiting in its queue keeps its place through the codec', () => {
    const reason: FactoryRunReason = { kind: 'preparing-queued', queue: 'setup', position: 2 };
    const text = encodeFactoryRunReason(reason);
    expect(text).toBe('preparing the worktree, place 2 in the setup queue');
    expect(decodeFactoryRunReason(text)).toEqual(reason);
    expect(decodeFactoryRunReason('worktree ready, waiting for a free slot')).toEqual({
      kind: 'preparing-ready',
    });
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

describe('the controls a run offers', () => {
  const run = (over: Partial<FactoryRunOfferInput> = {}): FactoryRunOfferInput => ({
    state: 'failed',
    failureReason: null,
    prUrl: null,
    risk: null,
    ...over,
  });
  const none = { replacement: null };
  const offered = (over: Partial<FactoryRunOfferInput>, context: FactoryRunOfferContext = none) =>
    offeredFactoryRunControls(run(over), context);

  test.each<[FactoryRunState, FactoryRunControl[]]>([
    ['requested', ['stop']],
    ['queued', ['stop']],
    ['preparing', ['stop']],
    ['working', ['stop']],
    ['merging', ['stop']],
    ['needs_info', ['retry', 'stop', 'hold']],
    ['needs_spec', ['retry', 'stop', 'hold']],
    ['waiting_human', ['retry', 'stop', 'hold']],
    ['failed', ['retry', 'hold']],
    ['no_change', ['retry', 'mark-done', 'hold']],
    // Stop ends a run, and a retry takes it up again (issue #611).
    ['stopped', ['retry', 'mark-done', 'hold']],
    ['merged', []],
    ['done', []],
    ['on_hold', ['stop', 'release']],
  ])('%s offers %j', (state, controls) => {
    expect(offered({ state })).toEqual(controls);
  });

  test('a high-risk hold with a classified head offers the approval, not a retry', () => {
    expect(
      offered({
        state: 'waiting_human',
        failureReason: HIGH_RISK_HOLD,
        risk: { level: 'high', headSha: 'abc' },
      }),
    ).toEqual(['stop', 'hold', 'approve-merge']);
  });

  test('a high-risk hold whose head was not classified high offers a retry', () => {
    expect(offered({ state: 'waiting_human', failureReason: HIGH_RISK_HOLD, risk: null })).toEqual([
      'retry',
      'stop',
      'hold',
    ]);
  });

  test('a replaced run that ended with a pull request of its own offers to close it', () => {
    const replaced = { replacement: { prUrl: 'https://github.com/o/r/pull/9' } };
    expect(offered({ state: 'stopped', prUrl: 'https://github.com/o/r/pull/7' }, replaced)).toEqual(
      ['retry', 'mark-done', 'hold', 'close-replaced-pr'],
    );
    // The newer run works on the same pull request.
    expect(
      offered({ state: 'stopped', prUrl: 'https://github.com/o/r/pull/9' }, replaced),
    ).not.toContain('close-replaced-pr');
    // Not replaced, or not ended without merging.
    expect(offered({ state: 'stopped', prUrl: 'https://github.com/o/r/pull/7' })).not.toContain(
      'close-replaced-pr',
    );
    expect(
      offered({ state: 'waiting_human', prUrl: 'https://github.com/o/r/pull/7' }, replaced),
    ).not.toContain('close-replaced-pr');
  });
});

describe('isFactoryRunInDelivery', () => {
  const pr = 'https://github.com/o/r/pull/7';
  const parked = (failureReason: string | null, prUrl: string | null = pr) =>
    isFactoryRunInDelivery({ state: 'waiting_human', failureReason, prUrl });

  test('a parked run ready with an open pull request is in delivery', () => {
    expect(parked(null)).toBe(true);
  });

  test('a run waiting on its pull request comments is in delivery', () => {
    expect(parked(FACTORY_RUN_REASON_TEXT['pr-comments'])).toBe(true);
  });

  test('a high-risk approval asks a decision in funny', () => {
    expect(parked(HIGH_RISK_HOLD)).toBe(false);
  });

  test('a failed proof on the new head is not delivery', () => {
    expect(parked('Regression proof failed on the new head abc123: no regression test')).toBe(
      false,
    );
  });

  test('a failure at a step is not delivery', () => {
    expect(parked('step implement failed')).toBe(false);
  });

  test('a run without a pull request is not in delivery', () => {
    expect(parked(null, null)).toBe(false);
  });

  test('a pull request last seen merged or closed is not in delivery', () => {
    const run = { state: 'waiting_human' as const, failureReason: null, prUrl: pr };
    expect(isFactoryRunInDelivery({ ...run, prState: 'closed' })).toBe(false);
    expect(isFactoryRunInDelivery({ ...run, prState: 'open' })).toBe(true);
  });

  test('only a parked run is in delivery', () => {
    for (const state of FACTORY_RUN_STATE_LIST.filter((one) => one !== 'waiting_human')) {
      expect(isFactoryRunInDelivery({ state, failureReason: null, prUrl: pr })).toBe(false);
    }
  });
});

describe('declared gates (openspec factory-definition-and-measurement, 4.4)', () => {
  test.each<[FactoryRunReason, string]>([
    [
      gateOpenReason('confirm-schema', 'Approve the migration?'),
      'waiting at gate confirm-schema: Approve the migration?',
    ],
    [
      gateRejectedReason('confirm-schema', 'Keep the old column'),
      'gate confirm-schema rejected: Keep the old column',
    ],
    [gateRejectedReason('confirm-schema', null), 'gate confirm-schema rejected'],
    [gateTimedOutReason('confirm-schema'), 'gate confirm-schema timed out'],
  ])('%j is stored as %j and read back', (reason, text) => {
    expect(encodeFactoryRunReason(reason)).toBe(text);
    expect(decodeFactoryRunReason(text)).toEqual(reason);
  });

  test('a message or comment over several lines, or naming a CI verdict, stays the gate’s', () => {
    const message = `Check the plan:\n- ${CI_BLOCKED_REASON}\n- then approve`;
    const text = encodeFactoryRunReason(gateOpenReason('plan', message));
    expect(decodeFactoryRunReason(text)).toEqual(gateOpenReason('plan', message));
  });

  test('a blank comment is no comment', () => {
    expect(gateRejectedReason('plan', '   ')).toEqual({
      kind: 'gate-rejected',
      step: 'plan',
      comment: null,
    });
  });

  const open = encodeFactoryRunReason(gateOpenReason('plan', 'Go on?'));

  test('a run in flight at an open gate offers stop alone: the answer is no run control', () => {
    const run = { state: 'reviewing' as const, failureReason: open, prUrl: null, risk: null };
    expect(isFactoryRunAtGate(run)).toBe(true);
    expect(offeredFactoryRunControls(run, { replacement: null })).toEqual(['stop']);
  });

  test('a parked run is not at a gate, even with a stale gate reason', () => {
    expect(isFactoryRunAtGate({ state: 'waiting_human', failureReason: open })).toBe(false);
  });

  test.each([
    encodeFactoryRunReason(gateRejectedReason('plan', 'No')),
    encodeFactoryRunReason(gateTimedOutReason('plan')),
  ])(
    'a run parked by its gate (%s) offers retry and hold, and is not delivery',
    (failureReason) => {
      const run = {
        state: 'waiting_human' as const,
        failureReason,
        prUrl: 'https://github.com/o/r/pull/3',
        risk: null,
      };
      expect(offeredFactoryRunControls(run, { replacement: null })).toEqual([
        'retry',
        'stop',
        'hold',
      ]);
      expect(isFactoryRunInDelivery(run)).toBe(false);
      expect(isFactoryRunAtGate(run)).toBe(false);
    },
  );
});
