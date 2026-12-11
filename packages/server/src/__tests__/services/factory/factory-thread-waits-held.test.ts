/**
 * A factory agent step whose thread a command holds (openspec
 * `thread-running-while-command-holds`): the thread is stored as `running`
 * from the turn that started the command to the end of the turn its end
 * starts, so the step waits without the wake grace an older runner needs.
 */
import { describe, expect, test } from 'bun:test';

import {
  createThreadWaits,
  isWaitingOn,
  signalThreadTerminal,
  WAKE_GRACE_MS,
  type InterruptionHistory,
  type ThreadRecord,
  type WakeSource,
} from '../../../services/factory/engine/factory-thread-waits.js';

const created = '2026-12-11T09:59:00.000Z';
const NO_RESUMES: InterruptionHistory = { resumesSinceProgress: 0, lastResumeAt: null };

function waitsOver(
  record: { current: ThreadRecord | null },
  wakes: { current: WakeSource[] },
  now: () => number,
) {
  return createThreadWaits({
    readThread: async () => record.current,
    readWakeSources: async () => wakes.current,
    readPendingInput: async () => false,
    readOutput: async () => 'summary',
    readInterruptions: async () => NO_RESUMES,
    // A poll that never elapses on its own: only a signal or a stop wakes it.
    sleep: (_ms, signal) =>
      new Promise((_resolve, reject) =>
        signal?.addEventListener('abort', () => reject(new Error())),
      ),
    now,
  });
}

describe('a factory step whose thread a command holds', () => {
  test('is not finished while the command runs, nor while its end starts the agent', async () => {
    const clock = { now: Date.parse('2026-12-11T10:00:00.000Z') };
    const record = { current: { status: 'running', createdAt: created } as ThreadRecord | null };
    const wakes = { current: [{ live: true, updatedAt: created }] as WakeSource[] };
    const wait = waitsOver(record, wakes, () => clock.now)('held-1', new AbortController().signal);
    let outcome: unknown;
    void wait.then((value) => (outcome = value));

    await Bun.sleep(1);
    expect(isWaitingOn('held-1')).toBe(true);

    // The command ended; its wake takes longer than the grace an older runner
    // is given. The thread is still `running`, so the step still waits.
    wakes.current = [{ live: false, updatedAt: new Date(clock.now).toISOString() }];
    clock.now += WAKE_GRACE_MS * 3;
    signalThreadTerminal('held-1');
    await Bun.sleep(1);
    expect(outcome).toBeUndefined();
    expect(isWaitingOn('held-1')).toBe(true);

    // The woken turn ends with no command running.
    record.current = {
      status: 'completed',
      createdAt: created,
      completedAt: new Date(clock.now).toISOString(),
    };
    signalThreadTerminal('held-1');
    expect(await wait).toEqual({ status: 'completed', output: 'summary' });
  });

  test('ends with the thread when its command is cancelled', async () => {
    const now = Date.parse('2026-12-11T10:00:00.000Z');
    const record = { current: { status: 'running', createdAt: created } as ThreadRecord | null };
    const wakes = { current: [{ live: true, updatedAt: created }] as WakeSource[] };
    const wait = waitsOver(record, wakes, () => now)('held-2', new AbortController().signal);
    await Bun.sleep(1);

    // A cancelled command is no wake source; the runner ended the held thread.
    wakes.current = [];
    record.current = {
      status: 'completed',
      createdAt: created,
      completedAt: new Date(now).toISOString(),
    };
    signalThreadTerminal('held-2');

    expect(await wait).toEqual({ status: 'completed', output: 'summary' });
  });

  test('ends as stopped when the run is stopped with the command still listed', async () => {
    const now = Date.parse('2026-12-11T10:00:00.000Z');
    const record = { current: { status: 'running', createdAt: created } as ThreadRecord | null };
    const wakes = { current: [{ live: true, updatedAt: created }] as WakeSource[] };
    const wait = waitsOver(record, wakes, () => now)('held-3', new AbortController().signal);
    await Bun.sleep(1);

    record.current = { status: 'stopped', createdAt: created };
    signalThreadTerminal('held-3');

    expect((await wait).status).toBe('stopped');
  });
});
