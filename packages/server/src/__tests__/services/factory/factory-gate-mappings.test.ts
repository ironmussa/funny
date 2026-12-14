/**
 * Which gate outcome a triage decision and a CI verdict are (openspec factory-gate-outcomes).
 */
import { describe, expect, test } from 'bun:test';

import {
  ciGateOutcome,
  triageGateOutcome,
} from '../../../services/factory/engine/factory-action-provider/shared.js';

describe('gate outcome mappings', () => {
  test.each([
    ['ready', 'pass'],
    ['needs_info', 'hold'],
    ['needs_spec', 'hold'],
    ['too_big', 'hold'],
    ['already_done', 'fail'],
    ['not_actionable', 'fail'],
    ['none', null],
  ])('triage %s is %s', (decision, outcome) => {
    expect(triageGateOutcome(decision)).toBe(outcome as ReturnType<typeof triageGateOutcome>);
  });

  test.each([
    ['green', { outcome: 'pass', reason: 'green' }],
    ['no-checks', { outcome: 'pass', reason: 'no-checks' }],
    ['red', { outcome: 'fail', reason: 'red' }],
    ['conflict', { outcome: 'fail', reason: 'conflict' }],
    ['blocked', { outcome: 'fail', reason: 'blocked' }],
    ['timeout', { outcome: 'fail', reason: 'timeout' }],
  ])('CI %s', (verdict, expected) => {
    expect(ciGateOutcome({ ok: verdict === 'green', metadata: { verdict } })).toEqual(
      expected as ReturnType<typeof ciGateOutcome>,
    );
  });

  test('a stop or an access error is no CI decision', () => {
    expect(ciGateOutcome({ ok: false, error: 'stopped' })).toBeNull();
  });
});
