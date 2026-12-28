/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 * @domain depends: device-leases, device-adb, RuntimeServiceProvider, ThreadMessaging, WSBroker
 *
 * This runner's device reservations (`device-leases.ts`) on the real machine:
 * adb, the emulator, its processes, the threads on the server and their agents.
 */

import { mkdirSync, readFileSync } from 'fs';
import { createServer } from 'net';
import { join } from 'path';

import { DEFAULT_DEVICE_MAX_EMULATORS } from '@funny/shared/contracts/profile';
import { errorMessage } from '@funny/shared/errors';
import { isIosDevice, isIosSimulator } from '@funny/shared/ios-device';

import { DATA_DIR } from '../../lib/data-dir.js';
import { log } from '../../lib/logger.js';
import { metric, recordHistogram } from '../../lib/telemetry.js';
import { isTurnOpen } from '../agent-runner-control.js';
import { getServices } from '../service-registry.js';
import { shutdownManager, ShutdownPhase } from '../shutdown-manager.js';
import { wsBroker } from '../ws-broker.js';
import { runAdb, spawnEmulatorAvd, stopEmulatorDevice } from './device-adb.js';
import { deviceEngine, GESTURE_HELPER_PACKAGE } from './device-engine.js';
import type { DeviceLeaseDeps, LeaseThread } from './device-lease-book.js';
import { fileLeaseStore } from './device-lease-store.js';
import { createDeviceLeases, type DeviceLeases } from './device-leases.js';
import { inUiTurn } from './device-ui-turn.js';
import { iosDevices } from './ios-devices.js';
import { iosEngine } from './ios-engine.js';
import { simctl } from './ios-simctl.js';
import { knownPhones, listIdentifiedDevices } from './known-phones.js';
import { isAndroidSandbox } from './sandbox-android.js';

const NS = 'device-leases';
const TAIL_LINES = 15;
const TAIL_CHARS = 2_000;
/** Statuses of a thread that is at work, a command that holds it included. */
const WORKING = new Set<string>(['setting_up', 'pending', 'running']);

const logFileOf = (serial: string) => join(DATA_DIR, 'device-emulators', `${serial}.log`);

/** Whether `pid` still runs the emulator of `avd`; pids are reused, so Linux checks its command. */
export function isEmulatorProcess(pid: number, avd: string): boolean {
  try {
    if (process.platform === 'linux') {
      const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
      return command[command.indexOf('-avd') + 1] === avd && command.includes('-avd');
    }
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function outputTail(serial: string): string {
  try {
    const lines = readFileSync(logFileOf(serial), 'utf8').trimEnd().split('\n');
    return lines.slice(-TAIL_LINES).join('\n').slice(-TAIL_CHARS);
  } catch {
    return '';
  }
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

/** An open Device panel asks every 3 s; a changed setting may take this long to be seen. */
const LIMIT_FRESH_MS = 10_000;
/** The last limit read for each user, also for when the server does not answer. */
const lastLimit = new Map<string, { value: number; readAt: number }>();

async function maxEmulators(userId: string): Promise<number> {
  const last = lastLimit.get(userId);
  if (last && Date.now() - last.readAt < LIMIT_FRESH_MS) return last.value;
  try {
    const profile = await getServices().profile.getProfile(userId);
    const value = profile?.deviceMaxEmulators ?? DEFAULT_DEVICE_MAX_EMULATORS;
    lastLimit.set(userId, { value, readAt: Date.now() });
    return value;
  } catch (error) {
    log.warn('Could not read how many emulators may run; using the last known', {
      namespace: NS,
      userId,
      error: errorMessage(error),
    });
    return last?.value ?? DEFAULT_DEVICE_MAX_EMULATORS;
  }
}

async function threadOf(threadId: string): Promise<LeaseThread | null> {
  try {
    const thread = await getServices().threads.getThread(threadId);
    if (!thread) return { title: threadId, activity: 'gone' };
    const title = thread.title ?? threadId;
    if (thread.archived) return { title, activity: 'gone' };
    return { title, activity: WORKING.has(thread.status ?? '') ? 'working' : 'idle' };
  } catch {
    // The server did not answer: that says nothing about the thread.
    return null;
  }
}

async function wake(userId: string, threadId: string, content: string): Promise<boolean> {
  const { sendMessage } = await import('../thread-service/messaging.js');
  const { withWakeHeld } = await import('../thread-service/rewind-claims.js');
  // Behind an open turn it waits in the queue; it never interrupts one.
  const sent = await withWakeHeld(threadId, async () =>
    sendMessage({
      threadId,
      userId,
      content,
      forceQueue: isTurnOpen(threadId),
      deliverWhileJobRuns: true,
    }),
  );
  if (sent.isErr()) {
    log.error('Could not wake a thread about its emulator', {
      namespace: NS,
      threadId,
      error: sent.error.message,
    });
  }
  return sent.isOk();
}

/** Google Play Protect may ask on the phone, and the user has to see it and answer. */
const HELPER_INSTALL_TIMEOUT_MS = 90_000;

async function helperInstalled(serial: string): Promise<boolean | null> {
  const listed = await runAdb(['shell', 'pm', 'list', 'packages', GESTURE_HELPER_PACKAGE], {
    serial,
  });
  if (listed.isErr()) return null;
  return listed.value.split(/\r?\n/).includes(`package:${GESTURE_HELPER_PACKAGE}`);
}

async function removeHelper(serial: string): Promise<boolean> {
  // Its answer is not read: what counts is that the device no longer lists it.
  await inUiTurn(serial, () => runAdb(['uninstall', GESTURE_HELPER_PACKAGE], { serial }));
  const removed = (await helperInstalled(serial)) === false;
  log.info('Took the gesture helper off a device', { namespace: NS, removed });
  return removed;
}

function deps(): DeviceLeaseDeps {
  mkdirSync(join(DATA_DIR, 'device-emulators'), { recursive: true, mode: 0o700 });
  return {
    store: fileLeaseStore(),
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    devices: listIdentifiedDevices,
    simulatorOf: async (avd) =>
      (await iosDevices().simulators()).find(({ label }) => label === avd)?.udid ?? null,
    avdOf: async (serial) => {
      if (isIosSimulator(serial)) {
        const simulators = await iosDevices().simulators();
        return simulators.find(({ udid }) => udid === serial)?.label ?? null;
      }
      const name = await runAdb(['emu', 'avd', 'name'], { serial, timeoutMs: 5_000 });
      return name.isOk() ? name.value.split(/\r?\n/)[0].trim() || null : null;
    },
    booted: async (serial) => {
      if (isIosSimulator(serial)) {
        const up = await simctl().booted(serial);
        // Its test runner takes a while: have it ready for the agent's first touch.
        if (up) iosEngine().warmUp(serial);
        return up;
      }
      const booted = await runAdb(['shell', 'getprop', 'sys.boot_completed'], {
        serial,
        timeoutMs: 5_000,
      });
      return booted.isOk() && booted.value.trim() === '1';
    },
    portFree,
    start: (avd, { headless, serial }) => {
      // It runs in Xcode's own service, so there is no process to watch.
      if (isIosSimulator(serial)) {
        return iosDevices()
          .boot(serial, headless)
          .map(() => ({ pid: undefined }));
      }
      const port = Number(serial.slice('emulator-'.length));
      return spawnEmulatorAvd(avd, { headless }, { port, logFile: logFileOf(serial) });
    },
    stop: (serial) =>
      isIosSimulator(serial) ? iosDevices().stop(serial) : stopEmulatorDevice(serial),
    released: (serial) => {
      if (isIosDevice(serial)) void iosEngine().close(serial);
    },
    alive: isEmulatorProcess,
    kill: (pid, force) => {
      try {
        process.kill(pid, force ? 'SIGKILL' : 'SIGTERM');
      } catch {
        // It exited in the meantime.
      }
    },
    outputTail,
    maxEmulators,
    thread: threadOf,
    wake,
    changed: (userIds) => {
      for (const userId of userIds) {
        wsBroker.emitToUser(userId, { type: 'device-session:leases', threadId: '', data: {} });
      }
    },
    gestureHelper: {
      installed: helperInstalled,
      remove: removeHelper,
      // The engine puts it there with its first read. Its answer is not read:
      // what counts is that the phone lists the app.
      install: async (serial) => {
        await inUiTurn(serial, () => deviceEngine().screen(serial, HELPER_INSTALL_TIMEOUT_MS));
      },
      answer: (id) => knownPhones().helperAnswer(id),
      setAnswer: (id, answer) => {
        knownPhones().setHelperAnswer(id, answer);
        metric('device.phone.helper', 1, { unit: '1', type: 'sum', attributes: { answer } });
      },
    },
    onWaited: (ms) => recordHistogram('device.lease.wait.duration', ms, { unit: 'ms' }),
    onLine: (length) => metric('device.lease.line', length, { unit: '1', type: 'gauge' }),
    onEnded: (reason) => {
      metric('device.lease.ended', 1, { unit: '1', type: 'sum', attributes: { reason } });
      log.info('Device reservation ended', { namespace: NS, reason });
    },
    onPhoneRequest: (outcome) => {
      metric('device.phone.request', 1, { unit: '1', type: 'sum', attributes: { outcome } });
      log.info('Phone request settled', { namespace: NS, outcome });
    },
  };
}

let leases: DeviceLeases | null = null;

/** The reservations of this runner, read from its file the first time. */
export function deviceLeases(): DeviceLeases {
  leases ??= createDeviceLeases(deps());
  return leases;
}

/** Keep the reservations and the line of the previous run. A sandbox's Android has neither. */
export async function startDeviceLeases(): Promise<void> {
  if (isAndroidSandbox()) return;
  shutdownManager.register('device-leases', () => leases?.close(), ShutdownPhase.SERVICES);
  await deviceLeases().resume();
}
