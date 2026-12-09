import { describe, test, expect } from 'bun:test';

import {
  type CheckInPolicy,
  type CheckInWatch,
  DEFAULT_CHECK_IN_POLICY,
  MAX_CHECK_INS,
  compilePattern,
  dueCheckIn,
  intervalMinutes,
  newWatch,
  observe,
  renderCheckIn,
} from '../../services/job-check-in.js';

const MINUTE = 60_000;
const policy: CheckInPolicy = { firstMinutes: 5, quietMinutes: 5 };
const noQuiet: CheckInPolicy = { firstMinutes: 5, quietMinutes: 0 };

/** A watch whose log last grew, and whose agent last heard of the job, at the given minutes. */
function watchAt(heardMin: number, grewMin = heardMin, quietReported = false): CheckInWatch {
  return { heardAt: heardMin * MINUTE, seenBytes: 0, grewAt: grewMin * MINUTE, quietReported };
}

describe('intervalMinutes', () => {
  test('doubles from the first delay and stops at half an hour', () => {
    expect([0, 1, 2, 3, 4].map((reports) => intervalMinutes(policy, reports))).toEqual([
      5, 10, 20, 30, 30,
    ]);
  });
});

describe('observe', () => {
  test('a log that grew ends the silence', () => {
    const quiet = { ...newWatch(0, 10), quietReported: true };
    const next = observe(quiet, { now: 7 * MINUTE, logBytes: 25, agentRunning: false });
    expect(next).toEqual({
      heardAt: 0,
      seenBytes: 25,
      grewAt: 7 * MINUTE,
      quietReported: false,
    });
  });

  test('a log of the same size changes nothing', () => {
    const watch = { ...newWatch(0, 10), quietReported: true };
    expect(observe(watch, { now: 7 * MINUTE, logBytes: 10, agentRunning: false })).toEqual(watch);
  });

  test("the agent's own turn counts as hearing of the job", () => {
    const next = observe(newWatch(0, 0), { now: 9 * MINUTE, logBytes: 0, agentRunning: true });
    expect(next.heardAt).toBe(9 * MINUTE);
  });
});

describe('dueCheckIn', () => {
  const record = (reports: number, p = policy) => ({ reports, policy: p });

  test.each([
    ['before the first delay', noQuiet, 0, 4, null],
    ['at the first delay', noQuiet, 0, 5, 'interval'],
    ['the second report waits twice as long', noQuiet, 1, 9, null],
    ['and is due then', noQuiet, 1, 10, 'interval'],
  ] as const)('%s', (_name, p, reports, minutesSinceHeard, expected) => {
    expect(dueCheckIn(record(reports, p), watchAt(0), minutesSinceHeard * MINUTE, '')).toBe(
      expected,
    );
  });

  test('by default nothing is scheduled: only a silence or a match wakes the agent', () => {
    const printing = { ...watchAt(0, 599), quietReported: false };
    expect(dueCheckIn(record(0, DEFAULT_CHECK_IN_POLICY), printing, 600 * MINUTE, '')).toBeNull();
    expect(dueCheckIn(record(0, DEFAULT_CHECK_IN_POLICY), watchAt(0), 5 * MINUTE, '')).toBe(
      'quiet',
    );
  });

  test('a silence is reported once it lasts, and not again until the log grows', () => {
    // Heard of 1 minute ago (so no scheduled report is due), silent for 5.
    const silent = watchAt(6, 2);
    expect(dueCheckIn(record(1), silent, 11 * MINUTE, '')).toBe('quiet');
    expect(dueCheckIn(record(1), { ...silent, quietReported: true }, 11 * MINUTE, '')).toBeNull();
  });

  test('a silence is measured from the last report when that is later than the last output', () => {
    // Output stopped at minute 0; the agent was told at minute 8: 3 minutes later is no news.
    expect(dueCheckIn(record(1), watchAt(8, 0), 11 * MINUTE, '')).toBeNull();
  });

  test('matching output is reported at once, long before the schedule', () => {
    const p: CheckInPolicy = { firstMinutes: 30, quietMinutes: 0, pattern: 'backoff|error' };
    expect(dueCheckIn(record(0, p), watchAt(0), 2 * MINUTE, 'pod: BackOff restarting')).toBe(
      'pattern',
    );
    expect(dueCheckIn(record(0, p), watchAt(0), 2 * MINUTE, 'pod: running')).toBeNull();
  });

  test('two reports are at least a minute apart, whatever the reason', () => {
    const p: CheckInPolicy = { firstMinutes: 30, quietMinutes: 0, pattern: 'error' };
    expect(dueCheckIn(record(1, p), watchAt(10), 10 * MINUTE + 30_000, 'error again')).toBeNull();
    expect(dueCheckIn(record(1, p), watchAt(10), 11 * MINUTE, 'error again')).toBe('pattern');
  });

  test('a job stops reporting after its budget; its end is still reported', () => {
    expect(dueCheckIn(record(MAX_CHECK_INS, noQuiet), watchAt(0), 600 * MINUTE, '')).toBeNull();
  });
});

describe('compilePattern', () => {
  test('is null for no pattern and for one that does not compile', () => {
    expect(compilePattern(undefined)).toBeNull();
    expect(compilePattern('(')).toBeNull();
    expect(compilePattern('Error')?.test('an error')).toBe(true);
  });
});

describe('renderCheckIn', () => {
  const job = { id: 'job-1', label: 'activate', command: 'sd apply b.yaml', logPath: '/j/log' };

  test('gives the agent what it needs to decide: why, the new output, and how to stop', () => {
    const text = renderCheckIn({
      job,
      reason: 'quiet',
      policy,
      elapsedMs: 12 * MINUTE,
      output: 'waiting for database',
      reports: 2,
    });
    expect(text).toContain('Command "activate" is still running after 12 min.');
    expect(text).toContain('It has printed nothing for 5 min.');
    expect(text).toContain('Command: sd apply b.yaml');
    expect(text).toContain('waiting for database');
    expect(text).toContain('Full log: /j/log');
    expect(text).toContain('funny reports again in about 20 min');
    expect(text).toContain('funny_stop_command (commandId job-1)');
    // Nothing to say when all is well: the thread already shows the output.
    expect(text).toContain('end your turn without writing anything');
  });

  test('without a schedule, says the next wake is for news or the end', () => {
    const text = renderCheckIn({
      job,
      reason: 'quiet',
      policy: DEFAULT_CHECK_IN_POLICY,
      elapsedMs: 6 * MINUTE,
      output: '',
      reports: 1,
    });
    expect(text).toContain('funny wakes you again only for news of it, and when it ends.');
  });

  test('says so when there is no new output, and when it is the last report', () => {
    const text = renderCheckIn({
      job: { ...job, label: null },
      reason: 'interval',
      policy,
      elapsedMs: 90 * MINUTE,
      output: '',
      reports: MAX_CHECK_INS,
    });
    expect(text).toContain('Command job-1 is still running');
    expect(text).toContain('Output since you last heard of it:\n(none)');
    expect(text).toContain('This is its last report before it ends.');
  });
});
