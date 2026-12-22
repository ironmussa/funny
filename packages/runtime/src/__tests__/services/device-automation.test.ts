import { afterEach, beforeEach, describe, expect, test, vi } from 'bun:test';
import { execFileSync } from 'node:child_process';

import { errAsync, okAsync } from 'neverthrow';

import {
  parseAdbDevicesOutput,
  stopEmulatorDevice,
} from '../../services/device-automation/device-adb.js';
import { DEVICE_MCP_SERVER } from '../../services/device-automation/device-mcp-server.js';
import {
  deviceAct,
  deviceLogs,
  deviceScreenshot,
  deviceSnapshot,
  deviceStart,
  deviceStatus,
  deviceStop,
  resetDeviceTools,
  type DeviceAdbDeps,
} from '../../services/device-automation/device-tools.js';
import { parseUiAutomatorXml } from '../../services/device-automation/device-tree.js';
import { waitForSandboxAndroid } from '../../services/device-automation/sandbox-android.js';
import { canUseDevice } from '../../services/thread-context.js';

const ctx = { userId: 'u-1', threadId: 't-1' };

function makeDeps(over: Partial<DeviceAdbDeps> = {}): DeviceAdbDeps {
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
    spawnEmulatorAvd: vi.fn(() => okAsync({ pid: 4242 })),
    stopEmulatorDevice: vi.fn(() => okAsync('OK')),
    ...over,
  };
}

beforeEach(() => {
  resetDeviceTools();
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

  test('deviceStart rejects unknown AVD names and launches known AVDs', async () => {
    const deps = makeDeps();
    const bad = await deviceStart(ctx, { avd: 'NoSuchAvd', waitForBoot: false }, deps);
    expect(bad.isErr() && bad.error.code).toBe('invalid-arguments');

    const ok = await deviceStart(ctx, { avd: 'Pixel_8_API_35', waitForBoot: false }, deps);
    expect(ok.isOk()).toBe(true);
    expect(deps.spawnEmulatorAvd).toHaveBeenCalledWith('Pixel_8_API_35', {
      headless: undefined,
      wipeData: undefined,
    });
  });

  test('stopEmulatorDevice refuses physical device serials', async () => {
    const res = await stopEmulatorDevice('R58M12345AB');
    expect(res.isErr() && res.error.code).toBe('invalid-arguments');
  });

  test('deviceStop kills the active emulator', async () => {
    const deps = makeDeps();
    const res = await deviceStop(ctx, {}, deps);
    expect(res.isOk()).toBe(true);
    expect(deps.stopEmulatorDevice).toHaveBeenCalledWith('emulator-5554');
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

  test('reports ambiguous-device when multiple online devices exist and no serial is given', async () => {
    const deps = makeDeps({
      listConnectedDevices: () =>
        okAsync([
          { serial: 'emulator-5554', state: 'device', isEmulator: true },
          { serial: 'R58M12345AB', state: 'device', isEmulator: false },
        ]),
    });
    const res = await deviceScreenshot(ctx, {}, deps);
    expect(res.isErr() && res.error.code).toBe('ambiguous-device');
  });

  test('DEVICE_MCP_SERVER registers all 8 device_* tools', () => {
    const names = DEVICE_MCP_SERVER.tools(ctx).map((t) => t.name);
    expect(names).toEqual([
      'device_status',
      'device_list',
      'device_start',
      'device_stop',
      'device_screenshot',
      'device_snapshot',
      'device_act',
      'device_logs',
    ]);
  });

  test('propagates adb errors cleanly', async () => {
    const deps = makeDeps({
      runAdb: () => errAsync({ code: 'command-failed', message: 'device offline' }),
    });
    const res = await deviceLogs(ctx, { clear: true }, deps);
    expect(res.isErr() && res.error.message).toContain('device offline');
  });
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
