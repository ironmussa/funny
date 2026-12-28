import { afterEach, describe, expect, test } from 'bun:test';

import { observeSlowSyncCalls, timeSyncCall } from '@funny/shared/lib/slow-sync-call';

import { recordSlowCalls } from '../helpers/slow-calls.js';

let stop = () => {};
afterEach(() => stop());

/** Observes with a clock the test moves by hand. */
function observe() {
  const clock = { now: 0 };
  const seen = recordSlowCalls(() => clock.now);
  stop = seen.stop;
  return { clock, points: seen.points };
}

describe('timeSyncCall', () => {
  test('a call below 100 ms records nothing and returns its result', () => {
    const { clock, points } = observe();
    const result = timeSyncCall('fast', () => {
      clock.now += 99.9;
      return 'result';
    });
    expect(result).toBe('result');
    expect(points).toEqual([]);
  });

  test('a call of 100 ms or more records one point with its name and duration', () => {
    const { clock, points } = observe();
    const value = {};
    const result = timeSyncCall('malloc_trim', () => {
      clock.now += 100;
      return value;
    });
    expect(result).toBe(value);
    expect(points).toEqual([
      {
        name: 'process.event_loop.sync_call',
        value: 100,
        opts: { type: 'gauge', unit: 'ms', attributes: { operation: 'malloc_trim' } },
      },
    ]);
  });

  test('a slow call that throws is reported and its error is rethrown unchanged', () => {
    const { clock, points } = observe();
    const failure = new Error('disk full');
    let caught: unknown;
    try {
      timeSyncCall('write', () => {
        clock.now += 250;
        throw failure;
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(failure);
    expect(points.map((point) => [point.opts.attributes.operation, point.value])).toEqual([
      ['write', 250],
    ]);
  });

  test('a recorder that fails does not change the result of the call', () => {
    let now = 0;
    stop = observeSlowSyncCalls(
      () => {
        throw new Error('telemetry is down');
      },
      () => (now += 500),
    );
    expect(timeSyncCall('write', () => 7)).toBe(7);
  });

  test('records nothing once stopped', () => {
    const { clock, points } = observe();
    stop();
    expect(timeSyncCall('write', () => (clock.now += 500))).toBe(500);
    expect(points).toEqual([]);
  });
});
