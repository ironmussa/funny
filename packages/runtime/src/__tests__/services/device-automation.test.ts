import { afterEach, beforeEach, describe, expect, test, vi } from 'bun:test';
import { execFileSync } from 'node:child_process';

import { errAsync, okAsync } from 'neverthrow';

import {
  emulatorArgs,
  parseAdbDevicesOutput,
  phoneProblems,
  stopEmulatorDevice,
} from '../../services/device-automation/device-adb.js';
import { type EngineScreen, engineScreen } from '../../services/device-automation/device-engine.js';
import { DEVICE_MCP_SERVER } from '../../services/device-automation/device-mcp-server.js';
import {
  deviceAct,
  deviceConnectPhone,
  deviceLogs,
  devicePerformance,
  deviceScreenshot,
  deviceSnapshot,
  deviceStart,
  deviceStatus,
  deviceStop,
  panelContext,
  resetDeviceTools,
  type DeviceAdbDeps,
} from '../../services/device-automation/device-tools.js';
import { parseUiAutomatorXml } from '../../services/device-automation/device-tree.js';
import { iosToolDeps } from '../../services/device-automation/ios-tools.js';
import { waitForSandboxAndroid } from '../../services/device-automation/sandbox-android.js';
import { canUseDevice } from '../../services/thread-context.js';
import { BOOT_MS, DeviceLeaseWorld } from '../helpers/device-lease-world.js';

const ctx = { userId: 'u-1', threadId: 't-1' };
const other = { userId: 'u-1', threadId: 't-2' };
const AVD = 'Pixel_8_API_35';

/** A machine where the user has one emulator on. */
function userMachine(): DeviceLeaseWorld {
  const world = new DeviceLeaseWorld();
  world.userEmulator('emulator-5554', AVD);
  return world;
}

function makeDeps(over: Partial<DeviceAdbDeps> = {}, world = userMachine()): DeviceAdbDeps {
  const leases = world.leases();
  return {
    resolveAdbBinary: () => '/sdk/platform-tools/adb',
    resolveEmulatorBinary: () => '/sdk/emulator/emulator',
    listConnectedDevices: vi.fn(() =>
      okAsync([
        {
          serial: 'emulator-5554',
          state: 'device',
          model: 'sdk_gphone64_x86_64',
          device: 'emu64xa',
          isEmulator: true,
        },
      ]),
    ),
    listAvds: vi.fn(() => okAsync(['Pixel_8_API_35', 'Medium_Phone'])),
    runAdb: vi.fn(() => okAsync('')),
    runAdbBinary: vi.fn(() => okAsync(Buffer.from([0x89, 0x50, 0x4e, 0x47]))),
    leases: () => leases,
    gesture: vi.fn(() => okAsync(undefined)),
    // A runner without the engine: the screen is read with uiautomator.
    screen: vi.fn(() => errAsync({ code: 'engine-unavailable' as const, message: 'missing' })),
    sleep: async () => {},
    simulators: async () => [],
    ios: iosToolDeps,
    ...over,
  };
}

/** The text an agent reads in a successful answer. */
function textOf(result: Awaited<ReturnType<typeof deviceStart>>, part = 0): string {
  const content = result._unsafeUnwrap()[part];
  return content?.type === 'text' ? content.text : '';
}

beforeEach(() => {
  resetDeviceTools();
});

describe('phones adb cannot use', () => {
  // `adb devices -l` on Linux: the second phone's USB node is not readable by this user.
  const output = [
    'List of devices attached',
    'R58M99999ZZ            unauthorized usb:1-3 transport_id:3',
    'R58M00000AA            no permissions (missing udev rules? user is in the plugdev group); see [http://developer.android.com/tools/device.html] usb:1-4 transport_id:4',
    '192.168.1.5:41235      offline transport_id:5',
    'R58M11111BB            authorizing usb:1-5 transport_id:6',
    'R58M22222CC            recovery product:x usb:1-6 transport_id:7',
    'emulator-5554          offline transport_id:8',
    'R58M12345AB            device usb:1-2 model:SM_S918B transport_id:2',
    'adb-R58M1-Ab1cd2 (2)._adb-tls-connect._tcp device product:p model:Pixel_8 transport_id:9',
  ].join('\n');

  test('reads "no permissions" whole, and a serial with a space', () => {
    const parsed = parseAdbDevicesOutput(output);
    expect(parsed).toHaveLength(8);
    expect(parsed[1]).toMatchObject({ state: 'no permissions', transportId: '4' });
    expect(parsed[7]).toMatchObject({
      serial: 'adb-R58M1-Ab1cd2 (2)._adb-tls-connect._tcp',
      state: 'device',
      model: 'Pixel_8',
    });
  });

  test('names each problem; a usable, passing or emulated device has none', () => {
    expect(phoneProblems(parseAdbDevicesOutput(output))).toEqual([
      { serial: 'R58M99999ZZ', transport: 'usb', problem: 'unauthorized' },
      { serial: 'R58M00000AA', transport: 'usb', problem: 'no-permissions' },
      { serial: '192.168.1.5:41235', transport: 'wifi', problem: 'offline' },
      { serial: 'R58M22222CC', transport: 'usb', problem: 'other' },
    ]);
  });
});

describe('parseAdbDevicesOutput', () => {
  test('parses emulators, physical devices, and offline entries', () => {
    const output = [
      'List of devices attached',
      '* daemon started successfully',
      'emulator-5554          device product:sdk_gphone64 model:Pixel_8 device:emu64xa transport_id:1',
      'R58M12345AB            device usb:1-2 model:SM_S918B device:dm3q transport_id:2',
      'R58M99999ZZ            unauthorized transport_id:3',
    ].join('\n');

    const parsed = parseAdbDevicesOutput(output);
    expect(parsed).toEqual([
      {
        serial: 'emulator-5554',
        state: 'device',
        product: 'sdk_gphone64',
        model: 'Pixel_8',
        device: 'emu64xa',
        transportId: '1',
        isEmulator: true,
      },
      {
        serial: 'R58M12345AB',
        state: 'device',
        product: undefined,
        model: 'SM_S918B',
        device: 'dm3q',
        transportId: '2',
        isEmulator: false,
      },
      {
        serial: 'R58M99999ZZ',
        state: 'unauthorized',
        product: undefined,
        model: undefined,
        device: undefined,
        transportId: '3',
        isEmulator: false,
      },
    ]);
  });
});

describe('parseUiAutomatorXml', () => {
  test('extracts interactive & labeled nodes with center coordinates and @eN refs', () => {
    const xml = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node class="android.widget.FrameLayout" bounds="[0,0][1080,2400]" clickable="false" text="" content-desc="" />
  <node class="android.widget.Button" resource-id="com.app:id/play_btn" text="Play &amp; Go" clickable="true" bounds="[100,200][300,280]" />
  <node class="android.widget.TextView" text="Score: 42" clickable="false" bounds="[10,20][110,60]" />
</hierarchy>`;

    const parsed = parseUiAutomatorXml(xml);
    expect(parsed.refs.size).toBe(2);
    expect(parsed.refs.get('@e1')).toMatchObject({
      x: 200,
      y: 240,
      label: 'Play & Go',
      className: 'Button',
    });
    expect(parsed.refs.get('@e2')).toMatchObject({
      x: 60,
      y: 40,
      label: 'Score: 42',
    });
    expect(parsed.text).toContain('@e1 Button "Play & Go" id=play_btn [clickable] (200,240)');
    expect(parsed.text).toContain('@e2 TextView "Score: 42" (60,40)');
  });
});

describe('what reaches the shell of the phone', () => {
  const ctx = { userId: 'u-shell', threadId: 't-shell' };
  /** The adb commands of an action, or null when it was refused before any ran. */
  const commandsOf = async (args: Partial<Parameters<typeof deviceAct>[1]>) => {
    const runAdb = vi.fn((_command: string[]) => okAsync(''));
    const result = await deviceAct(ctx, { action: 'type', ...args }, makeDeps({ runAdb }));
    const commands = runAdb.mock.calls.map(([command]) => command);
    return result.isOk() ? commands : commands.length > 0 ? commands : null;
  };
  /** Runs an adb command as the phone does: its arguments joined, in a shell. */
  const onPhone = (command: string[]) =>
    execFileSync('sh', [
      '-c',
      `input() { printf '<%s>' "$@"; }; am() { printf '<%s>' "$@"; }; ${command.slice(1).join(' ')}`,
    ]).toString();

  test.skipIf(process.platform === 'win32')(
    'typed text is one word, whatever it holds',
    async () => {
      const hostile = 'a; echo x & $(echo x) `echo x` "q" \'s\' \t* \\ | > ~#';
      const [command] = (await commandsOf({ text: hostile }))!;
      expect(onPhone(command)).toBe(`<text><${hostile.replaceAll(' ', '%s')}>`);
    },
  );

  test('a line break in typed text is the Enter key, never a second command', async () => {
    const commands = await commandsOf({ text: 'one\nreboot\r\ntwo' });
    expect(commands).toEqual([
      ['shell', 'input', 'text', "'one'"],
      ['shell', 'input', 'keyevent', 'KEYCODE_ENTER'],
      ['shell', 'input', 'text', "'reboot'"],
      ['shell', 'input', 'keyevent', 'KEYCODE_ENTER'],
      ['shell', 'input', 'text', "'two'"],
    ]);
  });

  test.each([
    'x;reboot',
    'x\nreboot',
    'x\treboot',
    '$(reboot)',
    '`reboot`',
    'x|reboot',
    'x reboot',
  ])('a key, package or activity with a shell character is refused: %j', async (value) => {
    expect(await commandsOf({ action: 'key', key: value })).toBeNull();
    expect(await commandsOf({ action: 'stop_app', packageName: value })).toBeNull();
    expect(await commandsOf({ action: 'launch_app', packageName: value })).toBeNull();
    expect(
      await commandsOf({ action: 'launch_app', packageName: 'com.a', activity: value }),
    ).toBeNull();
    const runAdb = vi.fn(() => okAsync(''));
    expect((await deviceLogs(ctx, { packageName: value }, makeDeps({ runAdb }))).isErr()).toBe(
      true,
    );
    expect(runAdb).not.toHaveBeenCalled();
  });

  test.skipIf(process.platform === 'win32')(
    'an activity in an inner class keeps its name',
    async () => {
      const [command] = (await commandsOf({
        action: 'launch_app',
        packageName: 'com.example.app',
        activity: '.Main$Inner',
      }))!;
      expect(onPhone(command)).toBe('<start><-n><com.example.app/.Main$Inner>');
    },
  );
});

describe('device tools', () => {
  test('deviceStatus lists connected devices and available AVDs', async () => {
    const deps = makeDeps();
    const res = await deviceStatus(ctx, deps);
    expect(res.isOk()).toBe(true);
    const out = res._unsafeUnwrap()[0];
    expect(out.type === 'text' && out.text).toContain('emulator-5554');
    expect(out.type === 'text' && out.text).toContain('Pixel_8_API_35');
  });

  test('deviceSnapshot stores refs and deviceAct taps by ref or explicit x/y', async () => {
    const xml = `<hierarchy><node class="android.widget.Button" text="Start" clickable="true" bounds="[100,200][300,400]" /></hierarchy>`;
    const runAdb = vi.fn((args: string[]) => (args[0] === 'exec-out' ? okAsync(xml) : okAsync('')));
    const deps = makeDeps({ runAdb });

    const snap = await deviceSnapshot(ctx, {}, deps);
    expect(snap.isOk()).toBe(true);

    const tapByRef = await deviceAct(ctx, { action: 'tap', ref: '@e1' }, deps);
    expect(tapByRef.isOk()).toBe(true);
    expect(runAdb).toHaveBeenLastCalledWith(['shell', 'input', 'tap', '200', '300'], {
      serial: 'emulator-5554',
    });

    const tapByCoords = await deviceAct(ctx, { action: 'tap', x: 540, y: 960 }, deps);
    expect(tapByCoords.isOk()).toBe(true);
    expect(runAdb).toHaveBeenLastCalledWith(['shell', 'input', 'tap', '540', '960'], {
      serial: 'emulator-5554',
    });

    const stale = await deviceAct(ctx, { action: 'tap', ref: '@e99' }, deps);
    expect(stale.isErr() && stale.error.code).toBe('stale-ref');
  });

  /** A phone whose `uiautomator dump` writes its screen, or nothing and still exits 0. */
  function dumpingPhone() {
    const phone = { screen: 'First' as string | null, file: '', log: [] as string[] };
    const runAdb = vi.fn((args: string[]) => {
      const command = args.slice(1).join(' ');
      phone.log.push(args[1]);
      if (command.startsWith('rm -f ')) phone.file = '';
      if (command.startsWith('uiautomator dump')) {
        // On stderr, so only a caller that joins the two outputs is told.
        if (phone.screen === null) {
          return okAsync(command.endsWith('2>&1') ? 'ERROR: could not get idle state.' : '');
        }
        phone.file = `<hierarchy rotation="0"><node class="android.widget.Button" text="${phone.screen}" clickable="true" bounds="[0,0][10,10]" /></hierarchy>`;
      }
      return okAsync(command.startsWith('cat ') ? phone.file : '');
    });
    return { phone, deps: makeDeps({ runAdb }) };
  }

  test('a screen that could not be read is an error, never the one before', async () => {
    const { phone, deps } = dumpingPhone();
    expect(textOf(await deviceSnapshot(ctx, {}, deps))).toContain('First');

    phone.screen = null;
    const error = (await deviceSnapshot(ctx, {}, deps))._unsafeUnwrapErr();
    expect(error.code).toBe('command-failed');
    expect(error.message).toContain('never stops moving');

    const tap = await deviceAct(ctx, { action: 'tap', ref: '@e1' }, deps);
    expect(tap._unsafeUnwrapErr().code).toBe('stale-ref');

    phone.screen = 'Second';
    expect(textOf(await deviceSnapshot(ctx, {}, deps))).toContain('Second');
  });

  test('two snapshots at once do not share the dump file', async () => {
    const { phone, deps } = dumpingPhone();
    await Promise.all([deviceSnapshot(ctx, {}, deps), deviceSnapshot(ctx, {}, deps)]);
    expect(phone.log).toEqual(['rm', 'uiautomator', 'cat', 'rm', 'uiautomator', 'cat']);
  });

  /** What the engine reads: one button with this name. */
  const engineShows = (name: string, keyboardShown = false): EngineScreen => ({
    keyboardShown,
    nodes: [
      {
        className: 'android.widget.Button',
        label: name,
        clickable: true,
        scrollable: false,
        checked: false,
        enabled: true,
        otherwiseInteractive: false,
        rect: { x1: 0, y1: 0, x2: 40, y2: 20 },
      },
    ],
  });

  test('the engine reads the screen, and uiautomator is not asked', async () => {
    const runAdb = vi.fn(() => okAsync(''));
    const screen = vi.fn(() => okAsync(engineShows('Pay', true)));
    const read = textOf(await deviceSnapshot(ctx, {}, makeDeps({ runAdb, screen })));
    expect(read).toContain('@e1 Button "Pay" [clickable] (20,10)');
    expect(read).toContain('the keyboard is open');
    expect(read).toContain('A small helper app was installed');
    expect(runAdb).not.toHaveBeenCalled();
  });

  test('an engine that fails gives way to uiautomator, and is left alone for a while', async () => {
    const { deps } = dumpingPhone();
    const read = textOf(await deviceSnapshot(ctx, {}, deps));
    expect(read).toContain('First');
    expect(read).not.toContain('helper app');
    await deviceSnapshot(ctx, {}, deps);
    const tapped = textOf(await deviceAct(ctx, { action: 'tap', x: 1, y: 1 }, deps), 1);
    expect(tapped).toContain('call device_snapshot');
    expect(deps.screen).toHaveBeenCalledTimes(1);
  });

  test('looking at a phone never puts the helper app on it', async () => {
    const world = new DeviceLeaseWorld();
    world.phone('R1', 'HW1');
    const { deps } = dumpingPhone();
    const leases = world.leases();
    deps.leases = () => leases;
    deps.screen = vi.fn(() => okAsync(engineShows('Next')));
    expect(textOf(await deviceSnapshot(ctx, { serial: 'R1' }, deps))).toContain('First');
    const tap = { action: 'tap', x: 1, y: 1, serial: 'R1' } as const;
    expect(textOf(await deviceAct(ctx, tap, deps), 1)).toContain('call device_snapshot');
    expect(deps.screen).not.toHaveBeenCalled();

    world.helpers.add('R1');
    expect(textOf(await deviceAct(ctx, tap, deps), 1)).toContain('"Next"');
    expect(textOf(await deviceSnapshot(ctx, { serial: 'R1' }, deps))).toContain('"Next"');
  });

  test('an action answers with the screen after it, whose refs the next one uses', async () => {
    const order: string[] = [];
    const deps = makeDeps({
      runAdb: vi.fn((args: string[]) => {
        order.push(args.slice(1).join(' '));
        return okAsync('');
      }),
      sleep: async (ms) => void order.push(`wait ${ms}`),
      screen: vi.fn(() => {
        order.push('read');
        return okAsync(engineShows('Next'));
      }),
    });
    const tapped = await deviceAct(ctx, { action: 'tap', x: 5, y: 6 }, deps);
    expect(textOf(tapped)).toContain('Tapped (5, 6)');
    expect(textOf(tapped, 1)).toContain('"Next"');
    expect(order).toEqual(['input tap 5 6', 'wait 600', 'read']);
    await deviceAct(ctx, { action: 'tap', ref: '@e1', screen: false }, deps);
    expect(order.slice(3)).toEqual(['input tap 20 10']);
  });

  test('an action that was done succeeds when the screen cannot be read', async () => {
    const screen = vi.fn(() => errAsync({ code: 'command-failed' as const, message: 'busy' }));
    const tapped = await deviceAct(ctx, { action: 'tap', x: 5, y: 6 }, makeDeps({ screen }));
    expect(textOf(tapped)).toContain('Tapped');
    expect(textOf(tapped, 1)).toContain('call device_snapshot');
  });

  test('the Device panel, a failed action and an install read no screen', async () => {
    const deps = makeDeps({ screen: vi.fn(() => okAsync(engineShows('Next'))) });
    const panel = panelContext('u-1');
    const tap = { action: 'tap', x: 5, y: 6 } as const;
    expect((await deviceAct(panel, { ...tap, serial: 'emulator-5554' }, deps)).isOk()).toBe(true);
    expect((await deviceAct(ctx, { action: 'key' }, deps)).isErr()).toBe(true);
    const apkPath = import.meta.path;
    expect((await deviceAct(ctx, { action: 'install_apk', apkPath }, deps)).isOk()).toBe(true);
    expect(deps.screen).not.toHaveBeenCalled();
  });

  test('engine nodes lose the system bar and the keys, and read like those of uiautomator', async () => {
    const rect = { x: 0, y: 0, width: 40, height: 20 };
    const node = { index: 0, ref: 'e1', kind: 'group', rect, visibleToUser: true } as const;
    const screen = engineScreen([
      { ...node, type: 'android.widget.TextView', label: '2:57', systemBar: 'status' },
      { ...node, type: 'android.view.View', label: 'q', clickable: true, inputMethodWindow: true },
      { ...node, type: 'android.widget.Button', label: 'Hidden', visibleToUser: false },
      {
        ...node,
        type: 'android.widget.Switch',
        label: 'Wi-Fi',
        identifier: 'android:id/switch_widget',
        clickable: true,
        checked: true,
      },
    ]);
    const deps = makeDeps({ screen: vi.fn(() => okAsync(screen)) });
    const read = textOf(await deviceSnapshot(ctx, {}, deps)).split('\n');
    expect(read[0]).toContain('1 refs · the keyboard is open');
    expect(read[1]).toBe('@e1 Switch "Wi-Fi" id=switch_widget [clickable,checked] (20,10)');
  });

  test('deviceAct maps key names and launches/stops apps', async () => {
    const runAdb = vi.fn(() => okAsync(''));
    const deps = makeDeps({ runAdb });

    await deviceAct(ctx, { action: 'key', key: 'back' }, deps);
    expect(runAdb).toHaveBeenLastCalledWith(['shell', 'input', 'keyevent', 'KEYCODE_BACK'], {
      serial: 'emulator-5554',
    });

    await deviceAct(ctx, { action: 'launch_app', packageName: 'com.example.game' }, deps);
    expect(runAdb).toHaveBeenLastCalledWith(
      [
        'shell',
        'monkey',
        '-p',
        'com.example.game',
        '-c',
        'android.intent.category.LAUNCHER',
        '--pct-syskeys',
        '0',
        '1',
      ],
      { serial: 'emulator-5554' },
    );

    await deviceAct(ctx, { action: 'stop_app', packageName: 'com.example.game' }, deps);
    expect(runAdb).toHaveBeenLastCalledWith(['shell', 'am', 'force-stop', 'com.example.game'], {
      serial: 'emulator-5554',
    });
  });

  test('deviceStart rejects unknown AVD names, and says what the agent was given', async () => {
    const world = new DeviceLeaseWorld();
    const deps = makeDeps({}, world);
    const bad = await deviceStart(ctx, { avd: 'NoSuchAvd' }, deps);
    expect(bad.isErr() && bad.error.code).toBe('invalid-arguments');

    const started = deviceStart(ctx, { avd: AVD }, deps);
    await world.advance(BOOT_MS + 5_000);
    expect(textOf(await started)).toContain('adb -s emulator-5554');
    // Another AVD: the thread already has one.
    expect(textOf(await deviceStart(ctx, { avd: 'Medium_Phone' }, deps))).toContain('device_stop');
  });

  test('with every place taken, deviceStart answers the place in line and to end the turn', async () => {
    const world = new DeviceLeaseWorld();
    const deps = makeDeps({}, world);
    const started = deviceStart(ctx, { avd: AVD }, deps);
    await world.advance(BOOT_MS + 5_000);
    await started;
    const answer = textOf(await deviceStart(other, { avd: AVD }, deps));
    expect(answer).toContain('number 1 in line');
    expect(answer).toContain('End your turn');
    expect(answer).toContain('Title of t-1');

    const status = textOf(await deviceStatus(other, deps));
    expect(status).toContain('emulators running: 1 of 1');
    expect(status).toContain('emulator-5554 is used by thread "Title of t-1"');
    expect(status).toContain('1 in line: this thread');
  });

  test('a boot not waited for says the thread will be woken', async () => {
    const world = new DeviceLeaseWorld();
    const started = deviceStart(ctx, { avd: AVD, waitForBoot: false }, makeDeps({}, world));
    await world.advance(0);
    expect(textOf(await started)).toContain('funny wakes');
  });

  test('another thread cannot install on, look at or stop the emulator of a thread', async () => {
    const world = userMachine();
    const runAdb = vi.fn(() => okAsync(''));
    const deps = makeDeps({ runAdb }, world);
    expect((await deviceAct(ctx, { action: 'tap', x: 1, y: 1 }, deps)).isOk()).toBe(true);
    runAdb.mockClear();

    const serial = 'emulator-5554';
    const calls = [
      await deviceAct(other, { action: 'install_apk', serial, apkPath: '/etc/hostname' }, deps),
      await deviceScreenshot(other, {}, deps),
      await deviceLogs(other, { clear: true }, deps),
      await deviceStop(other, { serial }, deps),
    ];
    for (const call of calls) {
      expect(call.isErr() && call.error.code).toBe('device-in-use');
      expect(call.isErr() && call.error.message).toContain('Title of t-1');
    }
    expect(runAdb).not.toHaveBeenCalled();
    expect(deps.runAdbBinary).not.toHaveBeenCalled();
    expect(world.machines.size).toBe(1);

    // The user may, from the Device panel.
    const panel = panelContext('u-1');
    expect((await deviceAct(panel, { action: 'tap', serial, x: 1, y: 1 }, deps)).isOk()).toBe(true);
  });

  test('stopEmulatorDevice refuses physical device serials', async () => {
    const res = await stopEmulatorDevice('R58M12345AB');
    expect(res.isErr() && res.error.code).toBe('invalid-arguments');
  });

  test('deviceStop stops an emulator started for the thread, and only that', async () => {
    const world = new DeviceLeaseWorld();
    const deps = makeDeps({}, world);
    const started = deviceStart(ctx, { avd: AVD }, deps);
    await world.advance(BOOT_MS + 5_000);
    await started;
    expect(textOf(await deviceStop(ctx, {}, deps))).toContain('Stopped emulator emulator-5554');
    expect(world.machines.size).toBe(0);

    world.userEmulator('emulator-5556', AVD);
    const notMine = await deviceStop(ctx, { serial: 'emulator-5556' }, deps);
    expect(notMine.isErr()).toBe(true);
    expect(world.machines.size).toBe(1);
  });

  test('deviceScreenshot returns image payload', async () => {
    const deps = makeDeps();
    const res = await deviceScreenshot(ctx, {}, deps);
    expect(res.isOk()).toBe(true);
    const items = res._unsafeUnwrap();
    expect(items[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
  });

  test('deviceLogs filters by package pid and level', async () => {
    const runAdb = vi.fn((args: string[]) =>
      args[1] === 'pidof' ? okAsync('12345\n') : okAsync('12-20 23:00:00 E MyApp: boom'),
    );
    const deps = makeDeps({ runAdb });
    const res = await deviceLogs(
      ctx,
      { packageName: 'com.example.game', level: 'E', lines: 50 },
      deps,
    );
    expect(res.isOk()).toBe(true);
    expect(runAdb).toHaveBeenLastCalledWith(
      ['logcat', '-d', '-v', 'time', '-t', '50', '--pid', '12345', '*:E'],
      { serial: 'emulator-5554', timeoutMs: 15_000 },
    );
  });

  test('reports ambiguous-device when multiple free devices exist and no serial is given', async () => {
    const world = userMachine();
    world.phone('R58M12345AB');
    const res = await deviceScreenshot(ctx, {}, makeDeps({}, world));
    expect(res.isErr() && res.error.code).toBe('ambiguous-device');
  });

  test('DEVICE_MCP_SERVER registers all 10 device_* tools', () => {
    const names = DEVICE_MCP_SERVER.tools(ctx).map((t) => t.name);
    expect(names).toEqual([
      'device_status',
      'device_list',
      'device_start',
      'device_connect_phone',
      'device_stop',
      'device_screenshot',
      'device_snapshot',
      'device_act',
      'device_performance',
      'device_logs',
    ]);
  });

  test('two-finger gestures go to the reserved device, by ref, point or centre', async () => {
    const xml =
      '<hierarchy><node class="android.view.View" text="Map" clickable="true" bounds="[0,0][200,100]" /></hierarchy>';
    const deps = makeDeps({ runAdb: vi.fn(() => okAsync(xml)) });
    await deviceSnapshot(ctx, {}, deps);
    await deviceAct(ctx, { action: 'pinch', scale: 1.5, ref: '@e1' }, deps);
    await deviceAct(ctx, { action: 'rotate', degrees: -90 }, deps);
    const pan = { action: 'two_finger_pan', x: 5, y: 6, toX: 7, toY: 8 } as const;
    const answer = await deviceAct(ctx, pan, deps);
    expect(vi.mocked(deps.gesture).mock.calls).toEqual([
      ['emulator-5554', { kind: 'pinch', scale: 1.5, at: { x: 100, y: 50 } }],
      ['emulator-5554', { kind: 'rotate', degrees: -90, at: undefined }],
      [
        'emulator-5554',
        { kind: 'pan', from: { x: 5, y: 6 }, to: { x: 7, y: 8 }, durationMs: undefined },
      ],
    ]);
    expect(textOf(answer)).toContain('Played two_finger_pan with two fingers on emulator-5554.');
    // This emulator is the user's: what the gesture leaves on it is said.
    expect(textOf(answer)).toContain('funny removes it when you give the device back');
  });

  test('a gesture that is not whole, or on the device of another thread, is not played', async () => {
    const deps = makeDeps();
    for (const args of [
      { action: 'pinch' },
      { action: 'pinch', scale: 0 },
      { action: 'pinch', scale: 2, x: 5 },
      { action: 'pinch', scale: 2, ref: '@e9' },
      { action: 'rotate', degrees: 0 },
      { action: 'two_finger_pan', x: 1, y: 1 },
    ] as const) {
      expect((await deviceAct(ctx, args, deps)).isErr()).toBe(true);
    }
    const taken = await deviceAct(other, { action: 'pinch', scale: 2 }, deps);
    expect(taken._unsafeUnwrapErr().code).toBe('device-in-use');
    expect(deps.gesture).not.toHaveBeenCalled();
  });

  test('devicePerformance measures a running app, and says when it is not running', async () => {
    const commands: string[] = [];
    const running = makeDeps({
      runAdb: vi.fn((args: string[]) => {
        commands.push(args.slice(2).join(' '));
        return okAsync(
          args.includes('meminfo')
            ? 'TOTAL PSS:   2048  WebViews:   0'
            : '** Graphics info for pid 1 [com.a.b] **\nTotal frames rendered: 9\n',
        );
      }),
    });
    const report = textOf(await devicePerformance(ctx, { packageName: 'com.a.b' }, running));
    expect(report).toContain('memory: 2 MB');
    expect(report).toContain('frames of its window: 9 in');
    expect(commands).toEqual(['meminfo com.a.b', 'gfxinfo com.a.b reset', 'gfxinfo com.a.b']);

    const stopped = makeDeps({ runAdb: () => okAsync('No process found for: com.a.b') });
    const answer = await devicePerformance(ctx, { packageName: 'com.a.b' }, stopped);
    expect(textOf(answer)).toBe('"com.a.b" is not running on emulator-5554.');
    const unsafe = await devicePerformance(ctx, { packageName: 'a; reboot' }, stopped);
    expect(unsafe.isErr()).toBe(true);
  });

  test('propagates adb errors cleanly', async () => {
    const deps = makeDeps({
      runAdb: () => errAsync({ code: 'command-failed', message: 'device offline' }),
    });
    const res = await deviceLogs(ctx, { clear: true }, deps);
    expect(res.isErr() && res.error.message).toContain('device offline');
  });
});

describe('emulatorArgs', () => {
  const server = { display: false, gpu: true };

  test('an agent’s emulator is a read-only instance on its own port', () => {
    const args = emulatorArgs(AVD, {}, { display: true, gpu: true }, { port: 5556 });
    expect(args.join(' ')).toContain('-read-only -port 5556');
    expect(args).not.toContain('-gpu');
  });

  test('without a window it renders on the GPU when the machine has one', () => {
    expect(emulatorArgs(AVD, {}, server).join(' ')).toContain('-no-window -no-audio -gpu host');
    expect(emulatorArgs(AVD, { headless: true }, { display: true, gpu: false })).not.toContain(
      '-gpu',
    );
  });

  test('the one the user starts in the panel can be written to', () => {
    expect(emulatorArgs(AVD, { saveState: true }, server)).not.toContain('-read-only');
  });
});

describe('device_connect_phone', () => {
  const asked = async (deps: DeviceAdbDeps, who = ctx) =>
    textOf(await deviceConnectPhone(who, { reason: 'Try touch' }, deps));

  test('a free phone is reserved and named; nothing for a card to read', async () => {
    const world = new DeviceLeaseWorld();
    world.phone('R58M1');
    const answer = await asked(makeDeps({}, world));
    expect(answer).toContain("adb -s 'R58M1'");
    expect(answer).not.toContain('phone_request:');
  });

  test('without one the user is asked; a second call answers the same request', async () => {
    const deps = makeDeps({}, new DeviceLeaseWorld());
    const id = /^phone_request: (\S+)$/m.exec(await asked(deps))?.[1];
    expect(id).toBeString();
    const again = await asked(deps);
    expect(again).toStartWith(`phone_request: ${id}\n`);
    expect(again).toContain('already asked');
    expect(textOf(await deviceStop(ctx, {}, deps))).toContain('no longer asks');
  });

  test('a sandbox does not offer it', () => {
    const before = process.env.FUNNY_SANDBOX_VARIANT;
    process.env.FUNNY_SANDBOX_VARIANT = 'android';
    try {
      const names = DEVICE_MCP_SERVER.tools(ctx).map((tool) => tool.name);
      expect(names).toContain('device_act');
      expect(names).not.toContain('device_connect_phone');
      expect(String(DEVICE_MCP_SERVER.instructions(ctx))).not.toContain('device_connect_phone');
    } finally {
      if (before === undefined) delete process.env.FUNNY_SANDBOX_VARIANT;
      else process.env.FUNNY_SANDBOX_VARIANT = before;
    }
  });
});

test('the instructions name only tools the server has', () => {
  const tools = new Set(DEVICE_MCP_SERVER.tools(ctx).map((tool) => tool.name));
  const named = String(DEVICE_MCP_SERVER.instructions(ctx)).match(/device_[a-z_]+/g) ?? [];
  expect(named.length).toBeGreaterThan(3);
  for (const name of named) expect(tools.has(name)).toBe(true);
});

describe('in an android sandbox', () => {
  const saved = process.env.FUNNY_SANDBOX_VARIANT;
  beforeEach(() => {
    process.env.FUNNY_SANDBOX_VARIANT = 'android';
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.FUNNY_SANDBOX_VARIANT;
    else process.env.FUNNY_SANDBOX_VARIANT = saved;
  });

  const online = (serial: string) => ({ serial, state: 'device', isEmulator: false });
  const booted = (args: string[]) => okAsync(args.includes('sys.boot_completed') ? '1\n' : '');

  test('offers the device tools to its thread, whoever started it, never to a read-only one', () => {
    expect(canUseDevice({ runtime: 'sandbox', source: 'web' })).toBe(true);
    expect(canUseDevice({ runtime: 'sandbox', source: 'factory' })).toBe(true);
    expect(canUseDevice({ runtime: 'sandbox', readOnly: 1 })).toBe(false);
    expect(canUseDevice(undefined)).toBe(false);
  });

  test('lists no tool that starts or stops the device', () => {
    const names = DEVICE_MCP_SERVER.tools(ctx).map((t) => t.name);
    expect(names).toContain('device_screenshot');
    expect(names).not.toContain('device_start');
    expect(names).not.toContain('device_stop');
    expect(DEVICE_MCP_SERVER.instructions(ctx)).toContain('x86_64');
  });

  test('connects adb to its own Android when it is not listed, and uses it', async () => {
    let connected = false;
    const runAdb = vi.fn((args: string[]) => {
      if (args[0] === 'connect') connected = true;
      return booted(args);
    });
    const deps = makeDeps({
      runAdb,
      listConnectedDevices: () => okAsync(connected ? [online('127.0.0.1:5555')] : []),
    });
    expect((await deviceScreenshot(ctx, {}, deps)).isOk()).toBe(true);
    expect(deps.runAdbBinary).toHaveBeenCalledWith(['exec-out', 'screencap', '-p'], {
      serial: '127.0.0.1:5555',
      timeoutMs: 20_000,
    });
  });

  test('is not ambiguous when adb lists its Android under both names', async () => {
    const deps = makeDeps({
      runAdb: vi.fn(booted),
      listConnectedDevices: () => okAsync([online('emulator-5554'), online('127.0.0.1:5555')]),
    });
    expect((await deviceScreenshot(ctx, {}, deps)).isOk()).toBe(true);
  });

  test('waits until Android has booted, and says so when it does not', async () => {
    let asked = 0;
    const deps = makeDeps({
      runAdb: vi.fn((args: string[]) =>
        okAsync(args.includes('sys.boot_completed') && ++asked >= 3 ? '1' : ''),
      ),
    });
    const ready = await waitForSandboxAndroid(deps, { timeoutMs: 1_000, pollMs: 1 });
    expect(ready.isOk() && ready.value).toBe('emulator-5554');
    expect(asked).toBe(3);

    const never = await waitForSandboxAndroid(makeDeps(), { timeoutMs: 5, pollMs: 1 });
    expect(never.isErr() && never.error.code).toBe('boot-timeout');
  });
});

test('outside an android sandbox, a sandbox thread gets no device tools', () => {
  expect(canUseDevice({ runtime: 'sandbox' }, false)).toBe(false);
  expect(canUseDevice({ source: 'web' }, false)).toBe(true);
  expect(canUseDevice({ source: 'automation' }, false)).toBe(false);
});
