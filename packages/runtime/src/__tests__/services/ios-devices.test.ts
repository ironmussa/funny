import { describe, expect, test } from 'bun:test';

import { isIosDevice, isIosPhone, isIosSimulator } from '@funny/shared/ios-device';
import { err, errAsync, ok, okAsync, type Result, ResultAsync } from 'neverthrow';

import type {
  ConnectedDevice,
  DeviceToolError,
} from '../../services/device-automation/device-adb.js';
import type { EngineClient, EngineNode } from '../../services/device-automation/device-engine.js';
import {
  deviceAct,
  type DeviceAdbDeps,
  deviceConnectPhone,
  deviceLogs,
  deviceSnapshot,
  deviceStart,
  panelContext,
} from '../../services/device-automation/device-tools.js';
import { createIosDevices } from '../../services/device-automation/ios-devices.js';
import {
  createIosEngine,
  figuresOf,
  iosError,
  type IosInput,
  iosScreen,
  pixelsPerPoint,
} from '../../services/device-automation/ios-engine.js';
import { captureIosFrame } from '../../services/device-automation/ios-screen.js';
import {
  createSimctl,
  findSimulator,
  parseSimulators,
} from '../../services/device-automation/ios-simctl.js';
import { createIosTouch, gestureOf } from '../../services/device-automation/ios-touch.js';
import { hasXcode } from '../../services/device-automation/ios-xcode.js';
import { BOOT_MS, DeviceLeaseWorld } from '../helpers/device-lease-world.js';

const PRO = 'AAAAAAAA-0000-4000-8000-000000000001';
const AIR = 'AAAAAAAA-0000-4000-8000-000000000002';
const IPHONE = '00008130-001A2B3C4D5E6F70';
const PRO_LABEL = 'iPhone 17 Pro (iOS 26.1)';

const listing = (devices: Record<string, [string, string, string][]>) =>
  JSON.stringify({
    devices: Object.fromEntries(
      Object.entries(devices).map(([runtime, listed]) => [
        `com.apple.CoreSimulator.SimRuntime.${runtime}`,
        listed.map(([udid, name, state]) => ({ udid, name, state, isAvailable: true })),
      ]),
    ),
  });

/** What the engine throws. */
const failure = (code: string, message: string, reason?: string) =>
  Object.assign(new Error(message), { code, details: { reason } });

describe('the name of an iOS device', () => {
  test('says what it is, and is never an adb serial', () => {
    expect([isIosSimulator(PRO), isIosPhone(PRO)]).toEqual([true, false]);
    expect([isIosSimulator(IPHONE), isIosPhone(IPHONE)]).toEqual([false, true]);
    expect(isIosPhone('a'.repeat(40))).toBe(true);
    for (const serial of [
      'emulator-5554',
      'R58M99999ZZ',
      '192.168.1.5:41235',
      '2A011FDH200ABC',
      'adb-2A011FDH200ABC-x1y2z3._adb-tls-connect._tcp',
    ]) {
      expect(isIosDevice(serial)).toBe(false);
    }
  });
});

describe('Xcode', () => {
  test('is looked for on a Mac only, without running anything', () => {
    const asked: string[] = [];
    const exists = (path: string) => asked.push(path) > 0;
    expect(hasXcode({}, 'linux', exists)).toBe(false);
    expect(asked).toEqual([]);
    expect(hasXcode({}, 'darwin', exists)).toBe(true);
    // The command line tools alone have no simctl.
    expect(hasXcode({}, 'darwin', () => false)).toBe(false);
    expect(hasXcode({ DEVELOPER_DIR: '/X' }, 'darwin', (p) => p === '/X/usr/bin/simctl')).toBe(
      true,
    );
  });
});

describe('simulators', () => {
  test('are the ones of iOS, each with a label of its own', () => {
    const twin = 'BBBBBBBB-0000-4000-8000-000000000003';
    const simulators = parseSimulators(
      listing({
        'iOS-26-1': [
          [PRO, 'iPhone 17 Pro', 'Booted'],
          [AIR, 'iPad Air', 'Shutdown'],
          [twin, 'iPad Air', 'Booting'],
        ],
        'watchOS-26-1': [['CCCCCCCC-0000-4000-8000-000000000004', 'Apple Watch', 'Booted']],
      }),
    );
    expect(simulators).toEqual([
      { udid: PRO, label: PRO_LABEL, state: 'booted' },
      { udid: AIR, label: 'iPad Air (iOS 26.1) [AAAAAAAA]', state: 'shutdown' },
      { udid: twin, label: 'iPad Air (iOS 26.1) [BBBBBBBB]', state: 'changing' },
    ]);
    expect(findSimulator(simulators, 'iPhone 17 Pro')?.udid).toBe(PRO);
    expect(findSimulator(simulators, AIR.toLowerCase())?.udid).toBe(AIR);
    // Two have this name: neither is chosen for the agent.
    expect(findSimulator(simulators, 'iPad Air')).toBeUndefined();
  });

  function fakeSimctl(answer: (args: string[]) => string | Error = () => '') {
    const calls: string[] = [];
    let now = new Date(2026, 11, 28, 10, 5, 9).getTime();
    const simctl = createSimctl({
      enabled: () => true,
      now: () => now,
      run: (command, args) => {
        calls.push([command, ...args].join(' '));
        const said = answer(args);
        return said instanceof Error
          ? errAsync({ code: 'command-failed', message: said.message })
          : okAsync(said);
      },
    });
    return { simctl, calls, pass: (ms: number) => (now += ms) };
  }

  test('nothing is run on a computer without Xcode', async () => {
    const simctl = createSimctl({
      enabled: () => false,
      now: () => 0,
      run: () => {
        throw new Error('ran');
      },
    });
    expect((await simctl.list())._unsafeUnwrap()).toEqual([]);
  });

  test('one that is on already counts as started, and its window opens unless asked not to', async () => {
    const { simctl, calls } = fakeSimctl((args) =>
      args[1] === 'boot' ? new Error('Unable to boot device in current state: Booted') : '',
    );
    expect((await simctl.boot(PRO, false)).isOk()).toBe(true);
    expect((await simctl.boot(PRO, true)).isOk()).toBe(true);
    expect(calls).toEqual([
      `xcrun simctl boot ${PRO}`,
      'open -g -a Simulator',
      `xcrun simctl boot ${PRO}`,
    ]);
  });

  test('its log is filtered by app and level, and cleared by leaving out what came before', async () => {
    const { simctl, calls } = fakeSimctl((args) =>
      args[1] === 'get_app_container' ? '/data/Bundle/X/My App.app\n' : 'Timestamp Ty\na\nb\nc\n',
    );
    const read = await simctl.logs(PRO, { app: 'com.example.app', level: 'E', lines: 2 });
    expect(read._unsafeUnwrap()).toBe('b\nc');
    expect(calls.at(-1)).toBe(
      `xcrun simctl spawn ${PRO} log show --style compact --last 5m --predicate ` +
        'processImagePath CONTAINS "/My App.app/" AND (messageType == error OR messageType == fault)',
    );
    simctl.clearLogs(PRO);
    await simctl.logs(PRO, { lines: 5 });
    expect(calls.at(-1)).toContain('--start 2026-12-28 10:05:09');
    const injected = await simctl.logs(PRO, { tag: 'a" OR TRUEPREDICATE', lines: 5 });
    expect(injected._unsafeUnwrapErr().code).toBe('invalid-arguments');
  });
});

describe('the devices of a Mac', () => {
  const pixel: ConnectedDevice = { serial: 'R1', state: 'device', isEmulator: false };
  const iphone: ConnectedDevice = { serial: IPHONE, state: 'device', isEmulator: false };

  function mac(over: Partial<Parameters<typeof createIosDevices>[0]> = {}) {
    let simctlDown = false;
    const devices = createIosDevices({
      enabled: () => true,
      simctl: () => ({
        list: () =>
          simctlDown
            ? errAsync({ code: 'command-failed' as const, message: 'busy' })
            : okAsync([
                { udid: PRO, label: PRO_LABEL, state: 'booted' as const },
                { udid: AIR, label: 'iPad Air (iOS 26.1)', state: 'shutdown' as const },
              ]),
        boot: () => okAsync(undefined),
        shutdown: () => okAsync(undefined),
      }),
      engine: () => ({ phones: () => okAsync([iphone]), close: async () => {} }),
      now: () => 0,
      sleep: () => new Promise(() => {}),
      ...over,
    });
    return { devices, breakSimctl: () => (simctlDown = true) };
  }

  const missingAdb = () =>
    errAsync<ConnectedDevice[], DeviceToolError>({ code: 'not-installed', message: '' });

  test('stand beside what adb lists; a simulator that is off does not', async () => {
    const { devices, breakSimctl } = mac();
    const serials = async (android = okAsync<ConnectedDevice[], DeviceToolError>([pixel])) =>
      (await devices.withIosDevices(android))._unsafeUnwrap().map(({ serial }) => serial);
    expect(await serials()).toEqual(['R1', PRO, IPHONE]);
    // A Mac without the Android SDK.
    expect(await serials(missingAdb())).toEqual([PRO, IPHONE]);
    // A listing that failed must not read as every simulator gone.
    breakSimctl();
    expect(await serials()).toEqual(['R1', PRO, IPHONE]);
  });

  test('adb that fails is still a failure: its reservations must not end', async () => {
    const down = errAsync<ConnectedDevice[], DeviceToolError>({
      code: 'command-failed',
      message: 'adb is down',
    });
    expect((await mac().devices.withIosDevices(down)).isErr()).toBe(true);
  });

  test('another computer gets exactly what adb said', async () => {
    const { devices } = mac({
      enabled: () => false,
      engine: () => {
        throw new Error('asked');
      },
    });
    expect((await devices.withIosDevices(okAsync([pixel])))._unsafeUnwrap()).toEqual([pixel]);
    expect((await devices.withIosDevices(missingAdb())).isErr()).toBe(true);
    expect(await devices.simulators()).toEqual([]);
  });

  test('a slow search for iPhones does not hold the list back', async () => {
    const { devices } = mac({
      engine: () => ({
        phones: () =>
          new ResultAsync(new Promise<Result<ConnectedDevice[], DeviceToolError>>(() => {})),
        close: async () => {},
      }),
      sleep: async () => {},
    });
    const listed = (await devices.withIosDevices(okAsync([pixel])))._unsafeUnwrap();
    expect(listed.map(({ serial }) => serial)).toEqual(['R1', PRO]);
  });

  test('an iPhone is never turned off', async () => {
    expect((await mac().devices.stop(IPHONE))._unsafeUnwrapErr().code).toBe('invalid-arguments');
  });
});

describe('the session of an iOS device', () => {
  /** A daemon that knows sessions, the app in each, and refuses as the real one does. */
  function fakeDaemon({ home = false, runner = true } = {}) {
    const calls: string[] = [];
    let session: { app?: string } | null = null;
    const needSession = () => {
      if (!session) throw failure('SESSION_NOT_FOUND', 'No session', 'named_session_not_found');
    };
    const step =
      (name: string, run: (options: { app?: string }) => unknown = () => ({})) =>
      async (options: { app?: string } = {}) => {
        calls.push(options.app ? `${name} ${options.app}` : name);
        return run(options);
      };
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test stub with partial shape
    const client = {
      apps: {
        open: step('open', ({ app }) => {
          if (session && !app)
            throw failure('INVALID_ARGS', 'Session already active. Close it first');
          session = { app };
        }),
        close: step('close-app', () => {
          needSession();
          session = null;
        }),
      },
      sessions: { close: step('close', () => (session = null)) },
      command: {
        prepare: step('prepare', () => {
          if (!runner) throw failure('COMMAND_FAILED', 'No team', 'signing_team_missing');
        }),
        home: step('home', needSession),
      },
      capture: {
        snapshot: step('snapshot', () => {
          if (session ? !session.app : home) {
            throw failure('SESSION_NOT_FOUND', 'No app', 'ios_app_session_required');
          }
          return { nodes: [] };
        }),
      },
      interactions: { press: step('press', needSession) },
    } as unknown as EngineClient;
    const engine = createIosEngine({ connect: async () => ok(client) });
    return { engine, calls };
  }
  const tap: IosInput = { kind: 'tap', at: { x: 1, y: 2 } };

  test('is opened by the first call that misses it, and the runner is built once', async () => {
    const { engine, calls } = fakeDaemon();
    expect((await engine.input(PRO, tap)).isOk()).toBe(true);
    expect((await engine.input(PRO, tap)).isOk()).toBe(true);
    expect(calls).toEqual(['prepare', 'press', 'open', 'press', 'press']);
  });

  test('a session without an app gives way to the app on the screen', async () => {
    const { engine, calls } = fakeDaemon();
    await engine.input(PRO, tap);
    calls.length = 0;
    expect((await engine.screen(PRO)).isOk()).toBe(true);
    expect(calls).toEqual(['snapshot', 'close', 'snapshot']);
  });

  test('with no app on the screen, the home screen is read', async () => {
    const { engine, calls } = fakeDaemon({ home: true });
    expect((await engine.screen(PRO)).isOk()).toBe(true);
    expect(calls.slice(-2)).toEqual(['open com.apple.springboard', 'snapshot']);
  });

  test('on an iPhone nothing is opened to read it: the agent is told to', async () => {
    const { engine, calls } = fakeDaemon({ home: true });
    const read = await engine.screen(IPHONE);
    expect(read._unsafeUnwrapErr().message).toContain('launch_app');
    expect(calls).toEqual(['prepare', 'snapshot']);
  });

  test('a runner that was not built stops the touch, says why, and is tried again', async () => {
    const { engine, calls } = fakeDaemon({ runner: false });
    const refused = (await engine.input(IPHONE, tap))._unsafeUnwrapErr();
    expect(refused.message).toContain('AGENT_DEVICE_IOS_TEAM_ID');
    await engine.input(IPHONE, tap);
    expect(calls).toEqual(['prepare', 'prepare']);
  });

  test('closing one nothing was asked of does not start the engine', async () => {
    let connected = 0;
    const engine = createIosEngine({
      connect: async () => {
        connected += 1;
        return err({ code: 'engine-unavailable', message: 'missing' });
      },
    });
    await engine.close(PRO);
    expect(connected).toBe(0);
  });

  test('failures say what the user can do', () => {
    const said = (code: string, reason: string) =>
      iosError({ code, message: 'Failed.', details: { reason } }).message;
    expect(said('COMMAND_FAILED', 'device_developer_mode_disabled')).toContain('Developer Mode');
    expect(said('COMMAND_FAILED', 'apple_toolchain_unreadable')).toContain('Xcode');
    expect(iosError({ code: 'DEVICE_IN_USE', message: 'x' }).code).toBe('device-in-use');
  });
});

test('the figures of an area are told as the engine names them', () => {
  const report = { metrics: { memory: { residentKb: 5 }, cpu: { percent: 1 } } };
  expect(figuresOf(report, 'memory')).toBe('{"residentKb":5}');
  expect(figuresOf(report, 'frames')).toContain('"cpu"');
  expect(figuresOf({ frames: 3 }, 'frames')).toBe('3');
});

describe('an iOS screen', () => {
  const node = (type: string, over: Partial<EngineNode> = {}) => ({
    ref: 'e1',
    index: 0,
    type,
    rect: { x: 10, y: 20, width: 100, height: 40 },
    ...over,
  });

  test('names what can be tapped by its type, and never shows a password', () => {
    const { nodes, keyboardShown } = iosScreen({
      nodes: [
        node('Button', { label: 'Sign in' }),
        node('TextField', { label: 'Email', value: 'a@b.c' }),
        node('SecureTextField', { label: 'Password', value: 'hunter2' }),
        node('Key', { label: 'q' }),
        node('StaticText', { label: 'Hidden', visibleToUser: false }),
        node('Table'),
      ],
      keyboard: { kind: 'visible' },
    });
    expect(keyboardShown).toBe(true);
    expect(nodes.map(({ label }) => label)).toEqual(['Sign in', 'Email: a@b.c', 'Password', '']);
    expect(nodes.map(({ clickable }) => clickable)).toEqual([true, true, true, false]);
    expect(nodes[3].scrollable).toBe(true);
    expect(nodes[0].rect).toEqual({ x1: 10, y1: 20, x2: 110, y2: 60 });
  });

  test('a picture of a phone is measured in points', () => {
    expect(pixelsPerPoint(1206, 2622)).toBe(3);
    expect(pixelsPerPoint(2622, 1206)).toBe(3);
    expect(pixelsPerPoint(750, 1334)).toBe(2);
    expect(pixelsPerPoint(1640, 2360)).toBe(2);
  });

  test('a frame for the panel keeps the size of the screen in points', async () => {
    const bmp = new Uint8Array(54 + 8 * 8 * 4);
    const view = new DataView(bmp.buffer);
    bmp.set([0x42, 0x4d]);
    view.setUint32(2, bmp.length, true);
    view.setUint32(10, 54, true);
    view.setUint32(14, 40, true);
    view.setInt32(18, 8, true);
    view.setInt32(22, 8, true);
    view.setUint16(26, 1, true);
    view.setUint16(28, 32, true);
    const png = Buffer.from(await new Bun.Image(bmp).png().bytes());
    const frame = await captureIosFrame(PRO, { maxWidth: 6, quality: 70 }, () =>
      okAsync({ png, width: 4, height: 4 }),
    );
    const { bytes, width, height } = frame._unsafeUnwrap();
    expect([width, height]).toEqual([4, 4]);
    expect((await new Bun.Image(bytes).metadata()).width).toBe(6);
  });
});

describe('touch from the panel on an iOS device', () => {
  test('becomes the gesture it was', () => {
    const at = [{ x: 100, y: 200 }];
    const away = [{ x: 100, y: 500 }];
    expect(gestureOf(at, [{ x: 103, y: 201 }], 80).kind).toBe('tap');
    expect(gestureOf(at, at, 900)).toMatchObject({ kind: 'long_press', durationMs: 900 });
    expect(gestureOf(at, away, 100)).toMatchObject({ kind: 'swipe', to: away[0] });
    expect(gestureOf(at, away, 800)).toMatchObject({ kind: 'pan', durationMs: 800, fingers: 1 });
    const pair = (gap: number) => [
      { x: 200 - gap, y: 400 },
      { x: 200 + gap, y: 400 },
    ];
    expect(gestureOf(pair(50), pair(100), 300)).toEqual({
      kind: 'pinch',
      scale: 2,
      at: { x: 200, y: 400 },
    });
  });

  test('is played when the finger leaves, and the wheel at once', async () => {
    const played: IosInput[] = [];
    let now = 0;
    const touch = createIosTouch({
      engine: () => ({
        input: (_udid, input) => {
          played.push(input);
          return okAsync(undefined);
        },
      }),
      now: () => now,
    });
    await touch.apply(PRO, [{ kind: 'down', points: [{ x: 5, y: 5 }] }]);
    await touch.apply(PRO, [{ kind: 'move', points: [{ x: 5, y: 300 }] }]);
    expect(played).toEqual([]);
    now = 600;
    await touch.apply(PRO, [{ kind: 'up' }, { kind: 'scroll', x: 50, y: 400, dx: 0, dy: 2 }]);
    expect(played).toMatchObject([
      { kind: 'pan', durationMs: 600 },
      { kind: 'pan', from: { x: 50, y: 400 }, to: { x: 50, y: 280 } },
    ]);
    // A gesture whose start was lost is nothing.
    await touch.apply(PRO, [{ kind: 'up' }]);
    expect(played).toHaveLength(2);
  });
});

describe('the tools on an iOS device', () => {
  const ctx = panelContext('u');
  const agent = { userId: 'u', threadId: 't1' };

  function setup() {
    const inputs: IosInput[] = [];
    const world = new DeviceLeaseWorld();
    world.simulators.set(PRO_LABEL, PRO);
    const leases = world.leases();
    const adb = () => {
      throw new Error('adb was used on an iOS device');
    };
    const engine = {
      screen: () =>
        okAsync({
          keyboardShown: false,
          nodes: iosScreen({
            nodes: [
              {
                ref: 'e1',
                index: 0,
                type: 'Button',
                label: 'Go',
                rect: { x: 0, y: 0, width: 40, height: 20 },
              },
            ],
          }).nodes,
        }),
      input: (_udid: string, input: IosInput) => {
        inputs.push(input);
        return okAsync(undefined);
      },
      followHome: () => errAsync({ code: 'command-failed', message: 'no' }),
      launch: () => okAsync(undefined),
      openApp: () => undefined,
    };
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test stub with partial shape
    const deps = {
      leases: () => leases,
      listAvds: () => okAsync(['Pixel_8_API_35']),
      listConnectedDevices: () => okAsync(world.connected()),
      runAdb: adb,
      runAdbBinary: adb,
      gesture: adb,
      screen: adb,
      sleep: async () => {},
      simulators: async () => [{ udid: PRO, label: PRO_LABEL, state: 'shutdown' }],
      ios: { engine: () => engine, simctl: () => ({}) },
    } as unknown as DeviceAdbDeps;
    return { deps, inputs, world, leases };
  }
  const said = (result: Awaited<ReturnType<typeof deviceAct>>) =>
    result
      ._unsafeUnwrap()
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('\n');

  test('a ref of the snapshot is tapped in points, without adb', async () => {
    const { deps, inputs } = setup();
    const shown = said(await deviceSnapshot(ctx, { serial: PRO }, deps));
    expect(shown).toContain('@e1 Button "Go" [clickable] (20,10)');
    await deviceAct(ctx, { action: 'tap', serial: PRO, ref: '@e1' }, deps);
    expect(inputs).toEqual([{ kind: 'tap', at: { x: 20, y: 10 } }]);
  });

  test('what only Android has is refused with what iOS takes', async () => {
    const { deps, inputs } = setup();
    const refusal = async (args: Partial<Parameters<typeof deviceAct>[1]>) =>
      (await deviceAct(ctx, { serial: PRO, ...args } as never, deps))._unsafeUnwrapErr().message;
    expect(await refusal({ action: 'key', key: 'KEYCODE_MENU' })).toContain('home');
    expect(await refusal({ action: 'key', key: 'volume_up' })).toContain('physical iPhone');
    expect(await refusal({ action: 'install_apk', apkPath: 'app.apk' })).toContain('.app folder');
    expect(await refusal({ action: 'launch_app', packageName: 'x; reboot' })).toContain(
      'bundle id',
    );
    expect(inputs).toEqual([]);
  });

  test('home is sent also when the home screen cannot be followed', async () => {
    const { deps, inputs } = setup();
    expect((await deviceAct(ctx, { action: 'key', serial: PRO, key: 'home' }, deps)).isOk()).toBe(
      true,
    );
    expect(inputs).toEqual([{ kind: 'key', key: 'home' }]);
  });

  test('the log of an iPhone is not promised', async () => {
    const { deps } = setup();
    expect((await deviceLogs(ctx, { serial: IPHONE }, deps))._unsafeUnwrapErr().message).toContain(
      'physical iPhone',
    );
  });

  test('a thread starts a simulator by its name, acts on it and gives it back', async () => {
    const { deps, world, leases } = setup();
    const start = deviceStart(agent, { avd: 'iPhone 17 Pro' }, deps);
    await world.advance(BOOT_MS + 5_000);
    const text = said(await start);
    expect(text).toContain(`xcrun simctl … ${PRO}`);
    expect(text).toContain('keeps the apps and data');
    const acted = await deviceAct(agent, { action: 'launch_app', packageName: 'com.a.b-c' }, deps);
    expect(said(acted)).toContain('@e1 Button "Go"');
    const stop = leases.stop('t1');
    await world.advance(5_000);
    expect((await stop).isOk()).toBe(true);
    expect(world.machines.has(PRO)).toBe(false);
    expect(world.released).toEqual([PRO]);
  });

  test('a simulator is one: a second thread waits for it, also below the limit', async () => {
    const { deps, world, leases } = setup();
    world.limit = 3;
    const first = deviceStart(agent, { avd: PRO_LABEL }, deps);
    await world.advance(BOOT_MS + 5_000);
    await first;
    const second = await deviceStart({ userId: 'u', threadId: 't2' }, { avd: PRO_LABEL }, deps);
    expect(said(second)).toContain('number 1 in line');
    void leases.stop('t1');
    await world.advance(BOOT_MS + 10_000);
    expect(world.wakes).toMatchObject([
      { threadId: 't2', text: expect.stringContaining('iOS simulator is ready') },
    ]);
  });

  test('an iPhone is used only by a thread that asks for one, and by one at a time', async () => {
    const { deps, world } = setup();
    const ask = (threadId: string) =>
      deviceConnectPhone({ userId: 'u', threadId }, { platform: 'ios' }, deps);
    expect((await ask('t1'))._unsafeUnwrapErr().message).toContain('Developer Mode');
    world.phone(IPHONE);
    // A call that names no device does not take it.
    expect((await deviceSnapshot(agent, {}, deps))._unsafeUnwrapErr().code).toBe('no-device');
    // Nor does a request for an Android phone.
    expect(said(await deviceConnectPhone({ userId: 'u', threadId: 't3' }, {}, deps))).toContain(
      'phone_request',
    );
    expect(said(await ask('t1'))).toContain(`--device ${IPHONE}`);
    expect(said(await deviceSnapshot(agent, {}, deps))).toContain('@e1');
    expect((await ask('t2'))._unsafeUnwrapErr().code).toBe('device-in-use');
  });
});
