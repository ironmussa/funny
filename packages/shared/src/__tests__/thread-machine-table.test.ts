/**
 * The thread machine as one table: what each event does from each status. A
 * transition added, removed or led elsewhere fails here by name, also the ones
 * no caller sends today (the server checks status writes against the machine).
 */
import { describe, expect, test } from 'bun:test';

import { getNextSnapshot } from 'xstate';

import type { ResumeReason, ThreadStatus } from '../primitives.js';
import {
  isThreadStatus,
  isThreadStatusWriteModelled,
  resolveThreadTransition,
  threadMachine,
  type ThreadContext,
  type ThreadEvent,
} from '../thread-machine.js';

type PlainEvent = Exclude<ThreadEvent['type'], 'SET_STATUS'>;
/** Where an event leads, and the resume reason it leaves (`kept`: the one it had). */
type Outcome = readonly [ThreadStatus, ResumeReason | 'kept'];

const EVENTS: readonly PlainEvent[] = [
  'START',
  'SETUP_COMPLETE',
  'RESPOND',
  'RESTART',
  'FOLLOW_UP',
  'COMPLETE',
  'FAIL',
  'WAIT',
  'STOP',
  'INTERRUPT',
];
const STATUSES = Object.keys(threadMachine.states).filter(isThreadStatus);

/** A late result of a run nobody saw start is taken in from every ended status. */
const LATE_RESULTS = {
  COMPLETE: ['completed', null],
  FAIL: ['failed', null],
  WAIT: ['waiting', null],
} satisfies Partial<Record<PlainEvent, Outcome>>;

/** What each status accepts; an event or a stored status that is absent changes nothing. */
const TABLE: Record<
  ThreadStatus,
  {
    events: Partial<Record<PlainEvent, Outcome>>;
    /** Statuses it may be set to directly (`SET_STATUS`), with the resume reason left. */
    set: Partial<Record<ThreadStatus, Outcome[1]>>;
  }
> = {
  setting_up: {
    events: { SETUP_COMPLETE: ['pending', 'kept'], FAIL: ['failed', null] },
    set: {
      pending: 'kept',
      idle: 'kept',
      failed: 'kept',
      running: 'fresh',
      completed: 'kept',
      stopped: 'kept',
      interrupted: 'kept',
    },
  },
  idle: {
    events: { START: ['running', 'fresh'] },
    set: { running: 'fresh', pending: 'kept', failed: 'kept', setting_up: 'kept' },
  },
  pending: {
    events: { START: ['running', 'fresh'] },
    set: {
      setting_up: 'kept',
      idle: 'kept',
      running: 'fresh',
      waiting: 'kept',
      completed: 'kept',
      failed: 'kept',
      stopped: 'kept',
      interrupted: 'kept',
    },
  },
  running: {
    events: {
      ...LATE_RESULTS,
      START: ['running', 'kept'],
      STOP: ['stopped', null],
      INTERRUPT: ['interrupted', null],
    },
    set: { completed: null, failed: null, stopped: null, interrupted: null, waiting: null },
  },
  waiting: {
    events: {
      ...LATE_RESULTS,
      START: ['running', 'waiting-response'],
      RESPOND: ['running', 'waiting-response'],
      RESTART: ['running', 'waiting-response'],
      WAIT: ['waiting', 'kept'],
      STOP: ['stopped', null],
    },
    set: { running: 'waiting-response', completed: null, failed: null, stopped: null },
  },
  completed: {
    events: {
      ...LATE_RESULTS,
      START: ['running', 'follow-up'],
      RESTART: ['running', 'follow-up'],
      FOLLOW_UP: ['running', 'follow-up'],
      STOP: ['stopped', 'kept'],
      INTERRUPT: ['interrupted', 'kept'],
    },
    set: { running: 'follow-up', stopped: 'kept', interrupted: 'kept' },
  },
  failed: {
    events: {
      ...LATE_RESULTS,
      START: ['running', 'interrupted'],
      RESTART: ['running', 'interrupted'],
    },
    set: { running: 'interrupted', setting_up: 'kept' },
  },
  stopped: {
    events: {
      ...LATE_RESULTS,
      START: ['running', 'interrupted'],
      RESTART: ['running', 'interrupted'],
    },
    set: { running: 'interrupted' },
  },
  interrupted: {
    events: {
      ...LATE_RESULTS,
      START: ['running', 'interrupted'],
      RESTART: ['running', 'interrupted'],
    },
    set: { running: 'interrupted' },
  },
};

/** The transition the table names for `outcome`, from `from` with `before` as its reason. */
const expected = (from: ThreadStatus, outcome: Outcome | undefined, before: ResumeReason) =>
  outcome
    ? {
        status: outcome[0],
        resumeReason: outcome[1] === 'kept' ? before : outcome[1],
        accepted: true,
      }
    : { status: from, resumeReason: before, accepted: false };

test('the table has every status of the machine', () => {
  expect(Object.keys(TABLE).sort()).toEqual([...STATUSES].sort());
});

describe.each(STATUSES)('from %s', (from) => {
  // Two reasons, so one that is kept is told from one that is set to the same.
  test.each(['follow-up', 'interrupted'] as const)('every event, resuming as %s', (before) => {
    const context = { resumeReason: before };
    for (const type of EVENTS) {
      expect({ type, ...resolveThreadTransition(from, { type }, context) }).toEqual({
        type,
        ...expected(from, TABLE[from].events[type], before),
      });
    }
    for (const status of STATUSES) {
      const reason = TABLE[from].set[status];
      const outcome = reason === undefined ? undefined : ([status, reason] as const);
      expect({
        set: status,
        ...resolveThreadTransition(from, { type: 'SET_STATUS', status }, context),
      }).toEqual({ set: status, ...expected(from, outcome, before) });
    }
  });

  test('a stored status is modelled when an event or a direct write leads to it', () => {
    const reachable = new Set<ThreadStatus>([
      from,
      ...Object.keys(TABLE[from].set).filter(isThreadStatus),
      ...Object.values(TABLE[from].events).map(([status]) => status),
    ]);
    for (const to of STATUSES) {
      expect({ to, modelled: isThreadStatusWriteModelled(from, to) }).toEqual({
        to,
        modelled: reachable.has(to),
      });
    }
  });
});

describe('the result of the last run', () => {
  const stale: ThreadContext['resultInfo'] = { status: 'failed', cost: 9, duration: 9, error: 'x' };
  const after = (from: ThreadStatus, event: ThreadEvent, cost = 2) =>
    getNextSnapshot(
      threadMachine,
      threadMachine.resolveState({
        value: from,
        context: { threadId: 't', cost, resumeReason: null, resultInfo: stale },
      }),
      event,
    ).context;

  const ENDED = ['completed', 'failed', 'stopped', 'interrupted'] as const;

  test('is cleared by every event that starts or resumes a run', () => {
    for (const from of STATUSES) {
      for (const type of ['START', 'RESPOND', 'RESTART', 'FOLLOW_UP'] as const) {
        if (!TABLE[from].events[type]) continue;
        expect({ from, type, result: after(from, { type }).resultInfo }).toEqual({
          from,
          type,
          result: undefined,
        });
      }
    }
    for (const from of ENDED) {
      expect(after(from, { type: 'SET_STATUS', status: 'running' }).resultInfo).toBeUndefined();
    }
  });

  test('is cleared when an ended thread turns out to wait for the user', () => {
    for (const from of ENDED) {
      expect(after(from, { type: 'WAIT', cost: 3 })).toMatchObject({
        cost: 3,
        resultInfo: undefined,
      });
    }
  });

  test('is cleared when a thread is set up again, or its ended run is stopped', () => {
    const again: Array<[ThreadStatus, ThreadEvent]> = [
      ['setting_up', { type: 'SETUP_COMPLETE' }],
      ['failed', { type: 'SET_STATUS', status: 'setting_up' }],
      ['completed', { type: 'STOP' }],
      ['completed', { type: 'INTERRUPT' }],
    ];
    for (const [from, event] of again) {
      expect({ from, event, result: after(from, event).resultInfo }).toEqual({
        from,
        event,
        result: undefined,
      });
    }
  });

  test('a run that starts to wait, or goes on waiting, updates the cost', () => {
    for (const from of ['running', 'waiting'] as const) {
      expect(after(from, { type: 'WAIT', cost: 3 }).cost).toBe(3);
    }
  });

  test('is replaced by the result that arrives, with its cost, duration and error', () => {
    for (const from of ['running', 'waiting', ...ENDED] as const) {
      expect(after(from, { type: 'COMPLETE', cost: 3, duration: 4 })).toMatchObject({
        cost: 3,
        resultInfo: { status: 'completed', cost: 3, duration: 4, error: undefined },
      });
      expect(after(from, { type: 'FAIL', cost: 3, duration: 4, error: 'boom' })).toMatchObject({
        cost: 3,
        resultInfo: { status: 'failed', cost: 3, duration: 4, error: 'boom' },
      });
    }
  });

  test('a result without a cost keeps the cost the thread had', () => {
    expect(after('running', { type: 'COMPLETE' })).toMatchObject({
      cost: 2,
      resultInfo: { status: 'completed', cost: 2, duration: 0 },
    });
  });
});
