/**
 * How a held gate outcome is resolved (openspec factory-gate-outcomes, D3).
 */
import { describe, expect, test } from 'bun:test';

import {
  resolveGate,
  type GateEvent,
} from '../../../services/factory/runs/factory-gate-resolution.js';

const open = (gate: 'review' | 'risk' | 'admission' | 'ci', headSha: string | null = 'A') => ({
  gate,
  headSha,
  state: 'open' as const,
});

describe('resolveGate', () => {
  test.each<[string, ReturnType<typeof open>, GateEvent, ReturnType<typeof resolveGate>]>([
    [
      'the same gate passes on a new commit: the agent changed it',
      open('review'),
      { kind: 'passed', gate: 'review', sha: 'B' },
      { resolvedBy: 'agent', carriedSha: 'B' },
    ],
    [
      'the same gate passes on the same commit: it passed by itself (a re-run)',
      open('ci'),
      { kind: 'passed', gate: 'ci', sha: 'A' },
      { resolvedBy: 'automatic', carriedSha: 'A' },
    ],
    [
      'another gate passing does not resolve it',
      open('review'),
      { kind: 'passed', gate: 'ci', sha: 'B' },
      null,
    ],
    [
      'a member approves the held commit: a person, unchanged',
      open('risk'),
      { kind: 'person', gates: ['risk', 'merge'], sha: 'A' },
      { resolvedBy: 'person', carriedSha: 'A' },
    ],
    [
      'a member acting on other gates does not resolve it',
      open('review'),
      { kind: 'person', gates: ['risk'], sha: 'A' },
      null,
    ],
    [
      'a waiting run is admitted',
      open('admission', null),
      { kind: 'admitted' },
      { resolvedBy: 'automatic', carriedSha: null },
    ],
    ['admission resolves only the admission wait', open('review'), { kind: 'admitted' }, null],
    [
      'the run merged: whatever still held it, it got past',
      open('review'),
      { kind: 'merged', sha: 'M' },
      { resolvedBy: 'automatic', carriedSha: 'M' },
    ],
  ])('%s', (_name, record, event, expected) => {
    expect(resolveGate(record, event)).toEqual(expected);
  });

  test('a resolved record is never resolved again', () => {
    const resolved = { gate: 'review' as const, headSha: 'A', state: 'resolved' as const };
    expect(resolveGate(resolved, { kind: 'merged', sha: 'M' })).toBeNull();
    expect(resolveGate(resolved, { kind: 'passed', gate: 'review', sha: 'B' })).toBeNull();
  });
});
