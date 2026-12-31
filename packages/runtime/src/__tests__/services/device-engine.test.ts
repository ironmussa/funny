import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { waitFor } from '@funny/test-kit';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import type { DeviceToolError } from '../../services/device-automation/device-adb.js';
import {
  createDeviceEngine,
  engineEnv,
  engineError,
  engineFolder,
} from '../../services/device-automation/device-engine.js';
import { PANEL_KEEP_MS } from '../../services/device-automation/device-gesture-helper.js';
import {
  parseGfxinfo,
  parseMeminfo,
  performanceReport,
} from '../../services/device-automation/device-performance.js';
import { inUiTurn } from '../../services/device-automation/device-ui-turn.js';
import { DeviceLeaseWorld } from '../helpers/device-lease-world.js';

const folders: string[] = [];
const newFolder = () => {
  const folder = mkdtempSync(join(tmpdir(), 'funny-engine-'));
  folders.push(folder);
  return folder;
};
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const engineWith = (load: () => Promise<never>) =>
  createDeviceEngine({ load, folder: newFolder(), env: {}, adbPath: () => null });

describe('the device engine', () => {
  test('its daemon gets no variable of the runner it does not need', () => {
    const env = engineEnv(
      {
        PATH: '/usr/bin',
        HOME: '/home/u',
        ANDROID_HOME: '/sdk',
        RUNNER_AUTH_SECRET: 'x',
        GH_TOKEN: 'x',
        MY_PROJECT_SECRET: 'x',
      },
      '/sdk/platform-tools/adb',
      { state: '/d/state', home: '/d/home' },
    );
    expect(env).toEqual({
      PATH: '/sdk/platform-tools:/usr/bin',
      HOME: '/home/u',
      ANDROID_HOME: '/sdk',
      AGENT_DEVICE_STATE_DIR: '/d/state',
      AGENT_DEVICE_HOME: '/d/home',
      AGENT_DEVICE_NO_UPDATE_NOTIFIER: '1',
    });
  });

  test('says how to install it when it is missing', async () => {
    const engine = engineWith(() => Promise.reject(new Error('Cannot find package')));
    const result = await engine.gesture('R1', { kind: 'pinch', scale: 2 });
    expect(result._unsafeUnwrapErr().code).toBe('engine-unavailable');
    expect(result._unsafeUnwrapErr().message).toContain('bun add agent-device');
  });

  test('explains the failures an agent can do something about', () => {
    const outside = Object.assign(new Error('Gesture trajectory does not fit'), {
      details: { reason: 'GESTURE_TRAJECTORY_OUT_OF_BOUNDS' },
    });
    expect(engineError(outside)).toMatchObject({ code: 'invalid-arguments' });
    const held = new Error('Android automation helper output could not be parsed');
    expect(engineError(held).message).toContain('another program');
    expect(engineError(new Error('INSTALL_FAILED_USER_RESTRICTED')).message).toContain(
      'must be accepted',
    );
  });

  test('does not depend on who can write to the data directory', () => {
    // The daemon refuses a folder below a group-writable one, as ~/.funny is with umask 002.
    const dataDir = join(newFolder(), 'data');
    mkdirSync(dataDir);
    chmodSync(dataDir, 0o775);
    expect(engineFolder(dataDir).startsWith(dataDir)).toBe(false);
    expect(engineFolder(dataDir)).not.toBe(engineFolder(`${dataDir}2`));
  });

  // Upstream supports Node; the runner has only Bun. An upgrade that breaks this must fail here.
  test('its real daemon runs under Bun, in private folders, and stops', async () => {
    const folder = newFolder();
    const pids: number[] = [];
    const engine = createDeviceEngine({
      load: async () => {
        const real = await import('agent-device');
        return {
          ...real,
          ensureDaemon: async (options) => {
            const connection = await real.ensureDaemon(options);
            pids.push(connection.daemon.pid);
            return connection;
          },
        };
      },
      folder,
      // Its claims go to the home folder, whatever AGENT_DEVICE_HOME says.
      env: { PATH: process.env.PATH, HOME: folder },
      adbPath: () => null,
    });
    const result = await engine.gesture('no-such-device', { kind: 'pinch', scale: 2 });
    expect(result._unsafeUnwrapErr().code).toBe('command-failed');
    expect(pids).toHaveLength(1);
    expect(statSync(join(folder, 'state')).mode & 0o777).toBe(0o700);
    expect(() => process.kill(pids[0], 0)).not.toThrow();
    await engine.stop();
    // It ended, but its pid answers until its parent collects it.
    await waitFor(() => expect(() => process.kill(pids[0], 0)).toThrow(), 5_000);
  }, 30_000);
});

describe('UI Automation', () => {
  test('one use at a time on a device; another device does not wait', async () => {
    const order: string[] = [];
    let endFirst = () => {};
    const slow = inUiTurn('a', () =>
      ResultAsync.fromSafePromise(
        new Promise<void>((done) => {
          order.push('gesture');
          endFirst = done;
        }),
      ),
    );
    const next = inUiTurn('a', () => {
      order.push('snapshot');
      return okAsync(undefined);
    });
    await inUiTurn('b', () => {
      order.push('other device');
      return okAsync(undefined);
    });
    expect(order).toEqual(['gesture', 'other device']);
    endFirst();
    await Promise.all([slow, next]);
    expect(order).toEqual(['gesture', 'other device', 'snapshot']);
  });

  test('a failure does not hold the next one back', async () => {
    const failure: DeviceToolError = { code: 'command-failed', message: 'no' };
    expect((await inUiTurn('c', () => errAsync(failure))).isErr()).toBe(true);
    expect((await inUiTurn('c', () => okAsync(1)))._unsafeUnwrap()).toBe(1);
  });
});

describe('the helper app on a phone', () => {
  const ctx = { userId: 'u', threadId: 't' };

  async function phoneInUse(world: DeviceLeaseWorld) {
    world.phone('R1', 'HW1');
    const leases = world.leases();
    expect((await leases.use(ctx, 'R1')).isOk()).toBe(true);
    return leases;
  }

  test('is announced once and taken off when the reservation ends', async () => {
    const world = new DeviceLeaseWorld();
    const leases = await phoneInUse(world);
    expect(await leases.beforeGesture('R1')).toBe(true);
    // That gesture failed before it installed anything: the next one is announced.
    expect(await leases.beforeGesture('R1')).toBe(true);
    world.helpers.add('R1');
    expect(await leases.beforeGesture('R1')).toBe(false);
    await leases.stop('t');
    await world.settle();
    expect(world.helpers.size).toBe(0);
    expect(world.saved.helperDevices).toEqual([]);
  });

  test('stays when it was there before', async () => {
    const world = new DeviceLeaseWorld();
    world.helpers.add('R1');
    const leases = await phoneInUse(world);
    expect(await leases.beforeGesture('R1')).toBe(false);
    await leases.stop('t');
    await world.settle();
    expect(world.helpers.has('R1')).toBe(true);
  });

  test('is taken off a phone that was unplugged first, also by Wi-Fi and by the next runner', async () => {
    const world = new DeviceLeaseWorld();
    const leases = await phoneInUse(world);
    await leases.beforeGesture('R1');
    world.helpers.add('R1');
    world.machines.delete('R1');
    await leases.scan();
    await leases.scan();
    await world.settle();
    expect(world.saved.leases).toEqual([]);
    expect(world.saved.helperDevices).toEqual(['HW1']);

    world.helpers = new Set(['192.168.1.5:4000']);
    world.phone('192.168.1.5:4000', 'HW1');
    const next = world.leases();
    await next.overview('u', world.connected());
    await world.settle();
    expect(world.helpers.size).toBe(0);
    expect(world.saved.helperDevices).toEqual([]);
  });

  test('is not taken from under a thread that holds the phone', async () => {
    const world = new DeviceLeaseWorld();
    const leases = await phoneInUse(world);
    await leases.beforeGesture('R1');
    world.helpers.add('R1');
    await leases.overview('u', world.connected());
    await world.settle();
    expect(world.helpers.has('R1')).toBe(true);
  });
});

describe('the helper app after a zoom in the Device panel', () => {
  test('stays while the user zooms and is taken off a while after, with no reservation', async () => {
    const world = new DeviceLeaseWorld();
    world.phone('R1', 'HW1');
    const leases = world.leases();
    expect(await leases.beforePanelGesture('R1')).toBe(true);
    world.helpers.add('R1');
    // The panel asks for the status all the time.
    await leases.overview('u', world.connected());
    await world.settle();
    expect(world.helpers.has('R1')).toBe(true);

    world.now += PANEL_KEEP_MS - 1;
    expect(await leases.beforePanelGesture('R1')).toBe(false);
    world.now += PANEL_KEEP_MS - 1;
    await leases.scan();
    await world.settle();
    expect(world.helpers.has('R1')).toBe(true);

    world.now += 1;
    await leases.scan();
    await world.settle();
    expect(world.helpers.size).toBe(0);
    expect(world.saved.helperDevices).toEqual([]);
  });

  test('stays when it was there before', async () => {
    const world = new DeviceLeaseWorld();
    world.phone('R1', 'HW1');
    world.helpers.add('R1');
    const leases = world.leases();
    expect(await leases.beforePanelGesture('R1')).toBe(false);
    world.now += PANEL_KEEP_MS;
    await leases.scan();
    await world.settle();
    expect(world.helpers.has('R1')).toBe(true);
  });

  test('stays for the thread that holds the phone', async () => {
    const world = new DeviceLeaseWorld();
    world.phone('R1', 'HW1');
    const leases = world.leases();
    await leases.use({ userId: 'u', threadId: 't' }, 'R1');
    await leases.beforePanelGesture('R1');
    world.helpers.add('R1');
    world.now += PANEL_KEEP_MS;
    await leases.scan();
    await world.settle();
    expect(world.helpers.has('R1')).toBe(true);
  });
});

describe('the helper app the user keeps on a phone', () => {
  const owner = { userId: 'u', threadId: 't' };
  async function connectedPhone() {
    const world = new DeviceLeaseWorld();
    world.phone('R1', 'HW1');
    return { world, leases: world.leases() };
  }

  test('is asked about, installed once, and stays after the reservation', async () => {
    const { world, leases } = await connectedPhone();
    expect(leases.helperState('HW1')).toBe('unasked');
    let accept = () => {};
    world.installing = new Promise((done) => (accept = done));
    expect(await leases.keepHelper('HW1')).toBeNull();
    // Play Protect asks on the phone: nobody holds it, and it must not be tidied away.
    await leases.overview('u', world.connected());
    expect(leases.helperState('HW1')).toBe('installing');
    expect(await leases.keepHelper('HW1')).toBe('busy');
    expect(await leases.dropHelper('HW1')).toBe('busy');
    accept();
    await world.settle();
    expect(leases.helperState('HW1')).toBe('kept');

    await leases.use(owner, 'R1');
    expect(await leases.beforeGesture('R1')).toBe(false);
    await leases.stop('t');
    await leases.overview('u', world.connected());
    await world.settle();
    expect(world.helpers.has('R1')).toBe(true);
  });

  test('a yes the phone refuses is said, and leaves nothing behind', async () => {
    const { world, leases } = await connectedPhone();
    world.acceptsHelper = false;
    await leases.keepHelper('HW1');
    await world.settle();
    expect(leases.helperState('HW1')).toBe('failed');
    // It got there after funny stopped waiting.
    world.helpers.add('R1');
    await leases.overview('u', world.connected());
    await world.settle();
    expect(world.helpers.size).toBe(0);
  });

  test('is taken off at once, or when the phone is back', async () => {
    const { world, leases } = await connectedPhone();
    const keep = async () => {
      await leases.keepHelper('HW1');
      await world.settle();
    };
    await keep();
    await leases.use(owner, 'R1');
    expect(await leases.dropHelper('HW1')).toBeNull();
    expect(world.helpers.size).toBe(0);
    expect(world.saved.helperDevices).toEqual([]);
    expect(leases.helperState('HW1')).toBe('declined');
    await leases.stop('t');

    await keep();
    world.machines.delete('R1');
    expect(await leases.keepHelper('HW1')).toBe('away');
    await leases.dropHelper('HW1');
    expect(world.helpers.has('R1')).toBe(true);
    world.phone('R1', 'HW1');
    await leases.overview('u', world.connected());
    await world.settle();
    expect(world.helpers.size).toBe(0);
  });

  test('a phone is read by the engine only while it has it; removing it there is a no', async () => {
    const { world, leases } = await connectedPhone();
    world.userEmulator('emulator-5554', 'Pixel');
    expect(await leases.mayReadWithEngine('emulator-5554')).toBe(true);
    await leases.use(owner, 'R1');
    expect(await leases.mayReadWithEngine('R1')).toBe(false);
    await leases.keepHelper('HW1');
    await world.settle();
    expect(await leases.mayReadWithEngine('R1')).toBe(true);
    world.helpers.clear();
    expect(await leases.mayReadWithEngine('R1')).toBe(false);
    expect(leases.helperState('HW1')).toBe('declined');
  });
});

describe('performance figures', () => {
  // From a WebView game on an Android 15 emulator, shortened.
  const meminfo = `
** MEMINFO in pid 2893 [com.example.game] **
        TOTAL   398336   301000
           TOTAL PSS:   398336            TOTAL RSS:   512000       TOTAL SWAP PSS:       10
 Objects
    Death Recipients:        6             WebViews:        2`;
  const gfxinfo = `Applications Graphics Acceleration Info:

** Graphics info for pid 12 [com.example.game:ads] **
Total frames rendered: 0
Janky frames: 0 (0.00%)
50th percentile: 4950ms

** Graphics info for pid 2893 [com.example.game] **
Total frames rendered: 168
Janky frames: 3 (1.79%)
Janky frames (legacy): 80 (47.62%)
50th percentile: 21ms
90th percentile: 24ms
95th percentile: 28ms
99th percentile: 48ms
50th gpu percentile: 18ms`;
  const report = (memory: string, gfx: string) => {
    const parsed = parseMeminfo(memory);
    if (!parsed) throw new Error('not running');
    const frames = parseGfxinfo(gfx);
    return performanceReport({
      packageName: 'com.example.game',
      serial: 'R1',
      memory: parsed,
      frames,
      sampledMs: 3000,
    });
  };

  test('reads the process that draws, and warns about a WebView', () => {
    const text = report(meminfo, gfxinfo);
    expect(text).toContain('389 MB');
    expect(text).toContain('168 in 3.0 s (56 per second), 3 late');
    expect(text).toContain('p50 21 ms, p90 24 ms, p99 48 ms');
    expect(text).toContain('Use the frame rate the game itself reports');
  });

  test('no frames of a native game are not a frozen one', () => {
    const text = report(
      meminfo.replace('WebViews:        2', 'WebViews:        0'),
      gfxinfo.replace('rendered: 168', 'rendered: 0'),
    );
    expect(text).toContain('its own surface');
    expect(text).not.toContain('WebView');
    expect(text).not.toContain('p50');
  });

  test('an app that is not running has no figures', () => {
    expect(parseMeminfo('No process found for: com.example.game')).toBeNull();
    expect(parseGfxinfo('No process found for: com.example.game')).toBeNull();
  });
});
