import { describe, expect, test } from 'bun:test';

import {
  hasRoom,
  holdAfterRefusal,
  paceAfterStart,
  rankOfCreate,
  rankOfServerWake,
  reservedMachines,
  SANDBOX_RANKS,
  startSpacingMs,
} from '../../../services/thread-sandboxes/sandbox-capacity.js';

const thread = (title: string, source = 'factory') => ({ title, source, parentThreadId: null });

describe('order', () => {
  test('a person, then a run closest to merge, then a crew, then a new run', () => {
    const inOrder = [
      rankOfCreate(thread('Fix the login', 'web')),
      rankOfCreate(thread('[Factory review] #7 Fix it')),
      rankOfServerWake(thread('[Factory] #7 Fix it')),
      rankOfCreate(thread('[Factory sync] main')),
      rankOfCreate(thread('Child task', 'agent-spawn')),
      rankOfCreate(thread('[Factory] #8 Another')),
    ];
    expect(inOrder).toEqual([...inOrder].sort((a, b) => a - b));
    expect(new Set(inOrder).size).toBe(inOrder.length);
  });

  test("nobody waits for an automation's run, so it goes last", () => {
    const run = thread('[Auto] Dead code', 'automation');
    expect([rankOfCreate(run), rankOfServerWake(run)]).toEqual([
      SANDBOX_RANKS.newRun,
      SANDBOX_RANKS.newRun,
    ]);
  });

  test('triage begins a run, so it waits like one', () => {
    expect(rankOfCreate(thread('[Factory triage] #7'))).toBe(SANDBOX_RANKS.newRun);
  });
});

describe('room', () => {
  test('a tenth of the maximum, at least one, is kept from new runs', () => {
    expect([1, 2, 10, 50, 200].map(reservedMachines)).toEqual([0, 1, 1, 5, 20]);
    const room = (used: number, rank: number) => hasRoom({ used, max: 10, rank });
    expect(room(8, SANDBOX_RANKS.newRun)).toBe(true);
    expect(room(9, SANDBOX_RANKS.newRun)).toBe(false);
    expect(room(9, SANDBOX_RANKS.review)).toBe(true);
    expect(room(10, SANDBOX_RANKS.person)).toBe(false);
  });

  test('one machine still runs a new run, and no maximum leaves it to the provider', () => {
    expect(hasRoom({ used: 0, max: 1, rank: SANDBOX_RANKS.newRun })).toBe(true);
    expect(hasRoom({ used: 900, max: null, rank: SANDBOX_RANKS.newRun })).toBe(true);
  });
});

describe('pace', () => {
  test('starts are spread, and rise slowly after a minute without a refusal', () => {
    expect(startSpacingMs(30)).toBe(2_000);
    expect(paceAfterStart(30, 59_999)).toBe(30);
    expect(paceAfterStart(30, 60_000)).toBe(32);
    expect(paceAfterStart(100, 60_000)).toBe(100);
  });

  test('a refusal waits what the provider asks, and halves only a pace per minute', () => {
    expect(holdAfterRefusal({ cause: 'rate-limited', retryAfterMs: 7_000 }, 30)).toEqual({
      blockedBy: 'pace',
      waitMs: 7_000,
      startsPerMinute: 15,
    });
    expect(holdAfterRefusal({ cause: 'rate-limited', retryAfterMs: 3_600_000 }, 30)).toEqual({
      blockedBy: 'pace',
      waitMs: 3_600_000,
      startsPerMinute: 30,
    });
    expect(holdAfterRefusal({ cause: 'full' }, 30)).toMatchObject({
      blockedBy: 'full',
      startsPerMinute: 30,
    });
  });
});
