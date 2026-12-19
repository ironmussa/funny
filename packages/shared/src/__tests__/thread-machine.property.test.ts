import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';
import { getNextSnapshot } from 'xstate';

import type { ResumeReason, ThreadStatus } from '../primitives.js';
import {
  isThreadStatus,
  isThreadStatusWriteModelled,
  resolveThreadTransition,
  threadMachine,
  type ThreadEvent,
} from '../thread-machine.js';

const ALL_STATUSES: readonly ThreadStatus[] = [
  'setting_up',
  'idle',
  'pending',
  'running',
  'completed',
  'failed',
  'stopped',
  'interrupted',
  'waiting',
];

const statusArb = fc.constantFrom<ThreadStatus>(...ALL_STATUSES);

const optionalCostArb = fc.option(
  fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }),
  { nil: undefined },
);

const optionalDurationArb = fc.option(fc.integer({ min: 0, max: 1_000_000 }), { nil: undefined });

const threadEventArb: fc.Arbitrary<ThreadEvent> = fc.oneof(
  fc.constant<ThreadEvent>({ type: 'START' }),
  fc.constant<ThreadEvent>({ type: 'SETUP_COMPLETE' }),
  fc.constant<ThreadEvent>({ type: 'RESPOND' }),
  fc.constant<ThreadEvent>({ type: 'RESTART' }),
  fc.constant<ThreadEvent>({ type: 'FOLLOW_UP' }),
  fc.constant<ThreadEvent>({ type: 'STOP' }),
  fc.constant<ThreadEvent>({ type: 'INTERRUPT' }),
  fc.record({
    type: fc.constant<'COMPLETE'>('COMPLETE'),
    cost: optionalCostArb,
    duration: optionalDurationArb,
  }),
  fc.record({
    type: fc.constant<'FAIL'>('FAIL'),
    cost: optionalCostArb,
    duration: optionalDurationArb,
    error: fc.option(fc.string({ maxLength: 40 }), { nil: undefined }),
  }),
  fc.record({
    type: fc.constant<'WAIT'>('WAIT'),
    cost: optionalCostArb,
    duration: optionalDurationArb,
  }),
  fc.record({
    type: fc.constant<'SET_STATUS'>('SET_STATUS'),
    status: statusArb,
  }),
);

describe('thread-machine properties', () => {
  test('every accepted transition preserves state invariants across arbitrary event sequences', () => {
    fc.assert(
      fc.property(statusArb, fc.array(threadEventArb, { maxLength: 40 }), (initial, events) => {
        let snapshot = threadMachine.resolveState({
          value: initial,
          context: {
            threadId: 'thread-pbt',
            cost: 0,
            resumeReason: null,
          },
        });

        for (const event of events) {
          const from = snapshot.value as ThreadStatus;
          const prevResume: ResumeReason = snapshot.context.resumeReason;
          const prevCost = snapshot.context.cost;

          const resolved = resolveThreadTransition(from, event, {
            cost: prevCost,
            resumeReason: prevResume,
          });

          expect(isThreadStatus(resolved.status)).toBe(true);

          if (!resolved.accepted) {
            expect(resolved.status).toBe(from);
            expect(resolved.resumeReason).toBe(prevResume);
            expect(snapshot.can(event)).toBe(false);
            continue;
          }

          expect(snapshot.can(event)).toBe(true);
          expect(isThreadStatusWriteModelled(from, resolved.status)).toBe(true);

          const next = getNextSnapshot(threadMachine, snapshot, event);
          expect(next.value).toBe(resolved.status);
          expect(next.context.resumeReason).toBe(resolved.resumeReason);

          // Invariant: entering `running` from another state always assigns a concrete resumeReason;
          // explicit lifecycle events into `running` (including the `running -> START` self-transition)
          // always clear stale `resultInfo`.
          if (resolved.status === 'running') {
            if (from !== 'running') {
              expect(next.context.resumeReason).not.toBeNull();
            } else if (event.type === 'START') {
              expect(next.context.resumeReason).toBe(prevResume);
            }
            if (
              event.type === 'START' ||
              event.type === 'RESPOND' ||
              event.type === 'RESTART' ||
              event.type === 'FOLLOW_UP'
            ) {
              expect(next.context.resultInfo).toBeUndefined();
            }
          }

          // Invariant: COMPLETE / FAIL clear resumeReason and record matching resultInfo.
          if (event.type === 'COMPLETE') {
            expect(next.value).toBe('completed');
            expect(next.context.resumeReason).toBeNull();
            expect(next.context.resultInfo?.status).toBe('completed');
          }
          if (event.type === 'FAIL') {
            expect(next.value).toBe('failed');
            expect(next.context.resumeReason).toBeNull();
            expect(next.context.resultInfo?.status).toBe('failed');
          }

          // Invariant: cost is never NaN and is preserved when the event omits cost.
          expect(Number.isNaN(next.context.cost)).toBe(false);
          if (!('cost' in event) || event.cost === undefined) {
            expect(next.context.cost).toBe(prevCost);
          }

          snapshot = next;
        }
      }),
    );
  });
});
