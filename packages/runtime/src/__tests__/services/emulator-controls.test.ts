import { describe, expect, test } from 'bun:test';

import type { EmulatorConsole } from '../../services/device-automation/emulator-console';
import {
  controlEmulator,
  parseNetworkStatus,
  parseSnapshotList,
  readEmulatorState,
} from '../../services/device-automation/emulator-controls';

const networkStatus = (download: number, maxLatency: number) => [
  'Current network status:',
  `  download speed:   ${download} bits/s (0.0 KB/s)`,
  `  upload speed:     ${download} bits/s (0.0 KB/s)`,
  '  minimum latency:  0 ms',
  `  maximum latency:  ${maxLatency} ms`,
];

const SNAPSHOT_LIST = [
  'List of snapshots present on all disks:',
  'ID        TAG                 VM SIZE                DATE       VM CLOCK',
  '--        default_boot           512M 2026-12-20 10:00:00   00:10:00.000',
  '--        funny-20261221-0335     68M 2026-12-21 03:35:37   00:00:28.057',
];

/** A console that answers from a table and records what it was asked. */
function fakeConsole(answers: Record<string, string[] | Error>) {
  const asked: string[] = [];
  let closed = false;
  const emulator: EmulatorConsole = {
    get closed() {
      return closed;
    },
    async query(line) {
      asked.push(line);
      const answer = answers[line] ?? [];
      if (answer instanceof Error) throw answer;
      return answer;
    },
    async run(line) {
      await emulator.query(line);
    },
    close() {
      closed = true;
    },
  };
  return { emulator, asked, isClosed: () => closed };
}

describe('parseNetworkStatus', () => {
  test('names the profile whose speed and latency the emulator reports', () => {
    expect(parseNetworkStatus(networkStatus(0, 0))).toBe('full');
    expect(parseNetworkStatus(networkStatus(173_000_000, 0))).toBe('lte');
    expect(parseNetworkStatus(networkStatus(384_000, 200))).toBe('umts');
    expect(parseNetworkStatus(networkStatus(473_600, 400))).toBe('edge');
    expect(parseNetworkStatus(networkStatus(57_600, 200))).toBe('gprs');
  });

  test('is custom when the speed and the latency match no profile', () => {
    expect(parseNetworkStatus(networkStatus(384_000, 0))).toBe('custom');
    expect(parseNetworkStatus(['nothing useful'])).toBe('custom');
  });
});

describe('parseSnapshotList', () => {
  test('lists the snapshots but the one "save state" keeps on its own', () => {
    expect(parseSnapshotList(SNAPSHOT_LIST)).toEqual([
      { name: 'funny-20261221-0335', savedAt: '2026-12-21 03:35:37' },
    ]);
  });

  test('is empty when the emulator has none', () => {
    expect(parseSnapshotList(['There is no snapshot available.'])).toEqual([]);
  });
});

describe('controlEmulator', () => {
  test('sets both the speed and the delay of a network profile, then reads the state', async () => {
    const fake = fakeConsole({
      'network status': networkStatus(57_600, 200),
      'avd snapshot list': SNAPSHOT_LIST,
    });
    const ports: number[] = [];
    const res = await controlEmulator(
      { serial: 'emulator-5556', action: 'network', profile: 'gprs' },
      {
        openConsole: async (port) => {
          ports.push(port);
          return fake.emulator;
        },
      },
    );
    expect(ports).toEqual([5556]);
    expect(fake.asked).toEqual([
      'network speed gprs',
      'network delay gprs',
      'network status',
      'avd snapshot list',
    ]);
    expect(res._unsafeUnwrap()).toEqual({
      network: 'gprs',
      snapshots: [{ name: 'funny-20261221-0335', savedAt: '2026-12-21 03:35:37' }],
    });
    expect(fake.isClosed()).toBe(true);
  });

  test('sends the snapshot commands with the name', async () => {
    for (const [action, verb] of [
      ['snapshot-save', 'save'],
      ['snapshot-load', 'load'],
      ['snapshot-delete', 'delete'],
    ] as const) {
      const fake = fakeConsole({});
      await controlEmulator(
        { serial: 'emulator-5554', action, name: 'before-login' },
        { openConsole: async () => fake.emulator },
      );
      expect(fake.asked[0]).toBe(`avd snapshot ${verb} before-login`);
    }
  });

  test('reports the console’s refusal and closes it', async () => {
    const fake = fakeConsole({ rotate: new Error('emulator console: KO: unknown command') });
    const res = await controlEmulator(
      { serial: 'emulator-5554', action: 'rotate' },
      { openConsole: async () => fake.emulator },
    );
    expect(res._unsafeUnwrapErr()).toEqual({
      code: 'command-failed',
      message: 'emulator console: KO: unknown command',
    });
    expect(fake.isClosed()).toBe(true);
  });

  test('refuses a phone, which has no console', async () => {
    let opened = false;
    const res = await readEmulatorState('R58M12345', {
      openConsole: async () => {
        opened = true;
        return fakeConsole({}).emulator;
      },
    });
    expect(res._unsafeUnwrapErr().code).toBe('invalid-arguments');
    expect(opened).toBe(false);
  });
});
