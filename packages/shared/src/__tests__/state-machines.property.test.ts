import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import {
  ACTIVITY_STATUS_WRITTEN_FROM,
  isFinalActivityStatus,
  nextActivityStatus,
} from '../activity-machine.js';
import {
  ACTIVE_SANDBOX_STATES,
  nextSandboxState,
  SANDBOX_STATES,
  sandboxTransitionsFor,
  type SandboxEventType,
  type SandboxState,
} from '../sandbox-machine.js';
import type { ActivityStatus, WatcherStatus } from '../types.js';
import { WATCHER_STATUS_WRITTEN_FROM } from '../watcher-machine.js';

const SANDBOX_EVENTS: readonly SandboxEventType[] = [
  'START',
  'REQUEUE',
  'REFUSED',
  'INSTALL',
  'CONNECT',
  'BOOTSTRAP',
  'READY',
  'STOP',
  'STOPPED',
  'STOP_FAILED',
  'RESUME',
  'FAIL',
  'LOST',
];

const TERMINAL_SANDBOX_STATES: ReadonlySet<SandboxState> = new Set(['failed', 'lost']);

describe('sandbox-machine properties', () => {
  test('final states (failed, lost) absorb no transitions across arbitrary event sequences', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<SandboxState>(...SANDBOX_STATES),
        fc.array(fc.constantFrom<SandboxEventType>(...SANDBOX_EVENTS), { maxLength: 30 }),
        (initial, events) => {
          let state = initial;
          for (const event of events) {
            const next = nextSandboxState(state, event);
            if (TERMINAL_SANDBOX_STATES.has(state)) {
              expect(next).toBeNull();
              continue;
            }
            if (next !== null) {
              expect(SANDBOX_STATES).toContain(next);
              const meta = sandboxTransitionsFor(event);
              expect(meta).not.toBeNull();
              expect(meta!.from).toContain(state);
              expect(meta!.to).toBe(next);
              state = next;
            }
          }
          // Sanity: active and terminal sets never overlap.
          expect(ACTIVE_SANDBOX_STATES.has('failed')).toBe(false);
          expect(ACTIVE_SANDBOX_STATES.has('lost')).toBe(false);
        },
      ),
    );
  });

  test('FAIL and LOST are accepted from every non-final state', () => {
    const nonFinalStates = SANDBOX_STATES.filter((s) => !TERMINAL_SANDBOX_STATES.has(s));
    fc.assert(
      fc.property(fc.constantFrom<SandboxState>(...nonFinalStates), (state) => {
        expect(nextSandboxState(state, 'FAIL')).toBe('failed');
        expect(nextSandboxState(state, 'LOST')).toBe('lost');
      }),
    );
  });
});

describe('watcher-machine properties', () => {
  const WATCHER_STATUSES: readonly WatcherStatus[] = [
    'pending',
    'fired',
    'done',
    'cancelled',
    'expired',
  ];
  const FINAL_WATCHER_STATUSES: ReadonlySet<WatcherStatus> = new Set([
    'done',
    'cancelled',
    'expired',
  ]);

  test('no final watcher status can transition to any other status', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<WatcherStatus>(...WATCHER_STATUSES),
        fc.constantFrom<WatcherStatus>(...WATCHER_STATUSES),
        (from, to) => {
          const allowed = WATCHER_STATUS_WRITTEN_FROM[to]?.includes(from) ?? false;
          if (FINAL_WATCHER_STATUSES.has(from)) {
            expect(allowed).toBe(false);
          }
        },
      ),
    );
  });
});

describe('activity-machine properties', () => {
  const ACTIVITY_STATUSES: readonly ActivityStatus[] = [
    'running',
    'interrupted',
    'succeeded',
    'failed',
  ];

  test('final activity statuses can never leave, and nextActivityStatus matches guard table', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<ActivityStatus>(...ACTIVITY_STATUSES),
        fc.constantFrom<ActivityStatus>(...ACTIVITY_STATUSES),
        (from, to) => {
          const allowed = nextActivityStatus(from, to);
          expect(allowed).toBe(ACTIVITY_STATUS_WRITTEN_FROM[to]?.includes(from) ?? false);
          if (isFinalActivityStatus(from)) {
            expect(allowed).toBe(false);
          }
        },
      ),
    );
  });
});
