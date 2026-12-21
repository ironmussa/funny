/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: infrastructure
 * @domain depends: emulator-console
 *
 * The Device panel's controls of a running emulator, through its console:
 * turn the screen, slow the network down to a mobile profile, and save, load
 * or delete snapshots of its whole state. Each action opens a console, runs
 * its commands, reads what the panel shows (network profile, snapshots) and
 * closes it. A phone has no console: it has none of these.
 */

import {
  type EmulatorControlBody,
  type EmulatorSnapshot,
  type EmulatorState,
  NETWORK_PROFILE_IDS,
  NETWORK_PROFILES,
  type NetworkProfile,
} from '@funny/shared/emulator-controls';
import { errAsync, ResultAsync } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import type { DeviceToolError } from './device-adb.js';
import {
  type EmulatorConsole,
  emulatorConsolePort,
  openEmulatorConsole,
} from './emulator-console.js';

const NS = 'emulator-controls';
/** Saving or loading a snapshot writes or reads the whole memory of the device. */
const SNAPSHOT_TIMEOUT_MS = 90_000;
/** The snapshot the emulator saves on its own when it stops with "save state" on. */
const QUICKBOOT_SNAPSHOT = 'default_boot';

/** The profile `network status` matches, or `custom`. */
export function parseNetworkStatus(lines: readonly string[]): NetworkProfile | 'custom' {
  const text = lines.join('\n');
  const download = /download speed:\s*(\d+)/.exec(text);
  const latency = /maximum latency:\s*(\d+)/.exec(text);
  if (!download || !latency) return 'custom';
  const downloadBps = Number(download[1]);
  const maxLatencyMs = Number(latency[1]);
  return (
    NETWORK_PROFILE_IDS.find(
      (id) =>
        NETWORK_PROFILES[id].downloadBps === downloadBps &&
        NETWORK_PROFILES[id].maxLatencyMs === maxLatencyMs,
    ) ?? 'custom'
  );
}

/**
 * The snapshots `avd snapshot list` prints, without the one "save state"
 * keeps on its own. Its rows are `ID TAG SIZE DATE TIME CLOCK`.
 */
export function parseSnapshotList(lines: readonly string[]): EmulatorSnapshot[] {
  const snapshots: EmulatorSnapshot[] = [];
  for (const line of lines) {
    const row = /^\s*\S+\s+(\S+)\s+\S+\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\b/.exec(line);
    if (row && row[1] !== QUICKBOOT_SNAPSHOT) snapshots.push({ name: row[1], savedAt: row[2] });
  }
  return snapshots;
}

/** The console commands of one action, and how long each may take. */
function actionCommands(body: EmulatorControlBody): Array<[line: string, timeoutMs?: number]> {
  switch (body.action) {
    case 'rotate':
      return [['rotate']];
    case 'network': {
      const profile = NETWORK_PROFILES[body.profile];
      return [[`network speed ${profile.speed}`], [`network delay ${profile.delay}`]];
    }
    case 'snapshot-save':
      return [[`avd snapshot save ${body.name}`, SNAPSHOT_TIMEOUT_MS]];
    case 'snapshot-load':
      return [[`avd snapshot load ${body.name}`, SNAPSHOT_TIMEOUT_MS]];
    case 'snapshot-delete':
      return [[`avd snapshot delete ${body.name}`, SNAPSHOT_TIMEOUT_MS]];
  }
}

async function readState(emulator: EmulatorConsole): Promise<EmulatorState> {
  const network = parseNetworkStatus(await emulator.query('network status'));
  const snapshots = parseSnapshotList(
    await emulator.query('avd snapshot list', SNAPSHOT_TIMEOUT_MS),
  );
  return { network, snapshots };
}

export interface EmulatorControlDeps {
  openConsole?: (port: number) => Promise<EmulatorConsole>;
}

function withConsole<T>(
  serial: string,
  action: string,
  deps: EmulatorControlDeps,
  work: (emulator: EmulatorConsole) => Promise<T>,
): ResultAsync<T, DeviceToolError> {
  const port = emulatorConsolePort(serial);
  if (port === null) {
    return errAsync({
      code: 'invalid-arguments',
      message: `"${serial}" is not an emulator: only an emulator has these controls.`,
    });
  }
  const open = deps.openConsole ?? openEmulatorConsole;
  const run = async () => {
    const emulator = await open(port);
    try {
      return await work(emulator);
    } finally {
      emulator.close();
    }
  };
  return ResultAsync.fromPromise(run(), (error): DeviceToolError => {
    const message = error instanceof Error ? error.message : String(error);
    log.warn('Emulator control failed', { namespace: NS, serial, action, error: message });
    metric('device.emulator.controls', 1, {
      unit: '1',
      attributes: { action, outcome: 'error' },
    });
    return { code: 'command-failed', message };
  }).map((value) => {
    metric('device.emulator.controls', 1, { unit: '1', attributes: { action, outcome: 'ok' } });
    return value;
  });
}

/** What the panel shows about the emulator: its network profile and its snapshots. */
export function readEmulatorState(
  serial: string,
  deps: EmulatorControlDeps = {},
): ResultAsync<EmulatorState, DeviceToolError> {
  return withConsole(serial, 'state', deps, readState);
}

/** Runs one action on the emulator and answers its state afterwards. */
export function controlEmulator(
  body: EmulatorControlBody,
  deps: EmulatorControlDeps = {},
): ResultAsync<EmulatorState, DeviceToolError> {
  return withConsole(body.serial, body.action, deps, async (emulator) => {
    for (const [line, timeoutMs] of actionCommands(body)) await emulator.query(line, timeoutMs);
    log.info('Emulator control applied', {
      namespace: NS,
      serial: body.serial,
      action: body.action,
    });
    return readState(emulator);
  });
}
