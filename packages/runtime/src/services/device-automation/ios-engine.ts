/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 * @domain depends: device-engine, device-ui-turn
 *
 * An iPhone or an iOS simulator through `agent-device` (openspec `ios-devices`,
 * D3), which drives it with an XCTest runner it builds with Xcode. Each device
 * keeps one session: closing it ends the app it opened, and some answers (the
 * app in front, its memory) belong to it. It is opened by the first call that
 * misses it, so a daemon that left in the meantime is not noticed.
 *
 * Everything is in points, not pixels: screens, screenshots and touches agree.
 */

import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { isIosPhone, isIosSimulator } from '@funny/shared/ios-device';
import { err, ok, type Result, ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { log } from '../../lib/logger.js';
import type { ConnectedDevice, DeviceToolError } from './device-adb.js';
import {
  cornersOf,
  countEngineCall,
  deviceEngine,
  type EngineClient,
  engineFailure,
  type EngineFailure,
  type EngineNode,
  type EngineScreen,
} from './device-engine.js';
import { inUiTurn } from './device-ui-turn.js';

const NS = 'ios-engine';
/** The home screen is an app of its own. */
const HOME_SCREEN = 'com.apple.springboard';
/** The first runner of an Xcode is built from its sources, which takes minutes. */
const PREPARE_TIMEOUT_MS = 10 * 60_000;
const SCREEN_TIMEOUT_MS = 30_000;
/** What waits for a session to close (a stop, the end of a reservation) waits no longer. */
const CLOSE_TIMEOUT_MS = 10_000;

export interface Point {
  x: number;
  y: number;
}

export const IOS_KEYS = [
  'home',
  'recents',
  'back',
  'enter',
  'delete',
  'tab',
  'escape',
  'power',
  'volume_up',
  'volume_down',
] as const;
export type IosKey = (typeof IOS_KEYS)[number];

/** What a finger, two or the keyboard do. */
export type IosInput =
  | { kind: 'tap'; at: Point }
  | { kind: 'long_press'; at: Point; durationMs: number }
  /** A flick, which goes on by itself. */
  | { kind: 'swipe'; from: Point; to: Point }
  /** A drag at the finger's own speed. */
  | { kind: 'pan'; from: Point; to: Point; durationMs?: number; fingers: 1 | 2 }
  | { kind: 'pinch'; scale: number; at?: Point }
  | { kind: 'rotate'; degrees: number; at?: Point }
  | { kind: 'type'; text: string }
  | { kind: 'key'; key: IosKey };

export interface IosShot {
  png: Buffer;
  /** The screen in points; the picture may have more pixels. */
  width: number;
  height: number;
}

type Target = { platform: 'ios'; udid: string };
const targetOf = (udid: string): Target => ({ platform: 'ios', udid });

const SIGNING_HELP =
  "Xcode must sign funny's test runner to use a physical iPhone. Set AGENT_DEVICE_IOS_TEAM_ID (the " +
  'Apple developer team) and AGENT_DEVICE_IOS_BUNDLE_ID (an identifier of your own, e.g. ' +
  'com.example.devicerunner) in the environment of the runner and restart it. A simulator needs no signing.';

/** What an agent, or the user in the Device panel, is told when iOS fails. */
export function iosError({ code, message, details }: EngineFailure): DeviceToolError {
  const reason = details?.reason ?? '';
  const failed = (text: string): DeviceToolError => ({ code: 'command-failed', message: text });
  if (reason === 'ios_app_session_required') {
    return {
      code: 'command-failed',
      message:
        'On a physical iPhone only an app opened here can be read: open one with device_act launch_app first.',
    };
  }
  if (reason.startsWith('signing_')) return failed(`${message}\n${SIGNING_HELP}`);
  if (reason === 'device_developer_mode_disabled') {
    return failed(
      'Developer Mode is off on this iPhone. Turn it on in Settings > Privacy & Security > Developer Mode; the phone restarts.',
    );
  }
  if (reason === 'apple_toolchain_unreadable') {
    return failed(
      `Xcode did not answer as expected: ${message} Open Xcode once to finish its installation, and check it with: xcode-select -p`,
    );
  }
  if (reason === 'GESTURE_TRAJECTORY_OUT_OF_BOUNDS') {
    return {
      code: 'invalid-arguments',
      message: `${message}. Move the gesture away from the edge, or make it smaller.`,
    };
  }
  if (code === 'DEVICE_IN_USE') {
    return {
      code: 'device-in-use',
      message: `Another program is testing on this device: ${message}`,
    };
  }
  return failed(message);
}

/** Types that only hold others. */
const CONTAINERS = new Set(['Application', 'Window', 'Other', 'Group', 'LayoutArea']);
const SCROLLABLE = new Set(['ScrollView', 'Table', 'CollectionView']);
const TAPPABLE = new Set([
  'Button',
  'Cell',
  'CheckBox',
  'DatePicker',
  'Icon',
  'Key',
  'Link',
  'MenuItem',
  'PickerWheel',
  'RadioButton',
  'SearchField',
  'SecureTextField',
  'SegmentedControl',
  'Slider',
  'Stepper',
  'Switch',
  'Tab',
  'TextField',
  'TextView',
  'Toggle',
]);

function iosLabel({ label, value, type }: EngineNode): string {
  const name = (label ?? '').trim();
  const held = (value ?? '').trim();
  // What a field holds is not in its name; what a password field holds is nobody's.
  if (!held || held === name || type === 'SecureTextField') return name;
  return name ? `${name}: ${held}` : held;
}

/** iOS says what each element is, where Android says what can be done with it. */
export function iosScreen(snapshot: {
  nodes: readonly EngineNode[];
  keyboard?: { kind: string };
}): EngineScreen {
  const shown = snapshot.nodes.filter((node) => node.visibleToUser !== false);
  const ofKeyboard = (node: EngineNode) =>
    node.type === 'Key' || node.type === 'Keyboard' || node.keyboardOwned === true;
  return {
    keyboardShown:
      snapshot.keyboard?.kind === 'visible' || shown.some((node) => node.type === 'Keyboard'),
    nodes: shown.flatMap((node) => {
      const type = node.type ?? 'Other';
      if (ofKeyboard(node)) return [];
      return [
        {
          className: type,
          label: CONTAINERS.has(type) ? (node.label ?? '').trim() : iosLabel(node),
          resourceId: node.identifier || undefined,
          clickable: TAPPABLE.has(type),
          scrollable: SCROLLABLE.has(type),
          checked: node.checked === true || node.selected === true,
          enabled: node.enabled !== false,
          otherwiseInteractive: false,
          rect: cornersOf(node.rect),
        },
      ];
    }),
  };
}

const reportSchema = z.record(z.string(), z.json());

/** The figures of one area of a `perf` answer as the engine names them, whatever they are. */
export function figuresOf(report: z.input<typeof reportSchema>, area: 'memory' | 'frames'): string {
  const metrics = reportSchema.safeParse(report.metrics).data ?? report;
  return JSON.stringify(metrics[area] ?? metrics).slice(0, 2_000);
}

/** How many pixels a point of a physical device has, when the engine does not say its size. */
export function pixelsPerPoint(width: number, height: number): 2 | 3 {
  const [short, long] = [Math.min(width, height), Math.max(width, height)];
  const isTablet = long / short < 1.6;
  return !isTablet && short >= 1_000 ? 3 : 2;
}

export interface IosEngineDeps {
  connect: (session: string) => Promise<Result<EngineClient, DeviceToolError>>;
}

export function createIosEngine(deps: IosEngineDeps) {
  /** Runners that were built and started, by device. */
  const prepared = new Map<string, Promise<void>>();
  /** The app each session has open. */
  const openApp = new Map<string, string>();
  /** Devices something was asked of since they were last closed. */
  const used = new Set<string>();

  const sessionLost = ({ code, details }: EngineFailure) =>
    code === 'SESSION_NOT_FOUND' && details?.reason !== 'ios_app_session_required';

  /** Open the session of a device; one another call just opened will do. */
  async function openSession(client: EngineClient, udid: string): Promise<void> {
    openApp.delete(udid);
    try {
      await client.apps.open({ ...targetOf(udid), snapshot: false });
    } catch (error) {
      if (!/session already active/i.test(engineFailure(error).message)) throw error;
    }
  }

  async function run<T>(
    udid: string,
    operation: string,
    task: (client: EngineClient) => Promise<T>,
  ): Promise<Result<T, DeviceToolError>> {
    used.add(udid);
    const outcome = await attempt(udid, operation, task);
    countEngineCall('ios', operation, outcome);
    return outcome;
  }

  async function attempt<T>(
    udid: string,
    operation: string,
    task: (client: EngineClient) => Promise<T>,
  ): Promise<Result<T, DeviceToolError>> {
    const connected = await deps.connect(`funny-ios-${udid}`);
    if (connected.isErr()) return err(connected.error);
    const client = connected.value;
    try {
      try {
        return ok(await task(client));
      } catch (error) {
        // The daemon refuses these before it touches the device: doing it again is safe.
        if (!sessionLost(engineFailure(error))) throw error;
        await openSession(client, udid);
        return ok(await task(client));
      }
    } catch (error) {
      const failure = engineFailure(error);
      log.warn('An iOS device call failed', {
        namespace: NS,
        operation,
        error: failure.message,
        reason: failure.details?.reason,
      });
      return err(iosError(failure));
    }
  }

  /** One use of a device at a time: a read may have to change its session. */
  const inTurn = <T>(udid: string, operation: string, task: (client: EngineClient) => Promise<T>) =>
    inUiTurn(udid, () => new ResultAsync(run(udid, operation, task)));

  /** Build and start the runner once per device; a failure is tried again by the next call. */
  function prepare(client: EngineClient, udid: string): Promise<void> {
    const running = prepared.get(udid);
    if (running) return running;
    const started = client.command
      .prepare({ ...targetOf(udid), action: 'ios-runner', timeoutMs: PREPARE_TIMEOUT_MS })
      .then(() => undefined);
    prepared.set(udid, started);
    started.catch(() => {
      if (prepared.get(udid) === started) prepared.delete(udid);
    });
    return started;
  }

  async function readScreen(client: EngineClient, udid: string): Promise<EngineScreen> {
    const read = async () =>
      iosScreen(
        await client.capture.snapshot({
          ...targetOf(udid),
          noRecord: true,
          timeoutMs: SCREEN_TIMEOUT_MS,
        }),
      );
    try {
      return await read();
    } catch (error) {
      const { details } = engineFailure(error);
      if (details?.reason !== 'ios_app_session_required' || !isIosSimulator(udid)) throw error;
    }
    // Without a session the engine takes the app in front; a session without an app hides it.
    openApp.delete(udid);
    await client.sessions.close().catch(() => undefined);
    try {
      return await read();
    } catch {
      // No app is in front: this is the home screen.
      await client.apps.open({ ...targetOf(udid), app: HOME_SCREEN, snapshot: false });
      return read();
    }
  }

  async function capture(client: EngineClient, udid: string, density: 1 | 2): Promise<IosShot> {
    // Of this user alone: a screen may show anything.
    const folder = mkdtempSync(join(tmpdir(), 'funny-ios-'));
    try {
      const path = join(folder, 'screen.png');
      const shot = await client.capture.screenshot({
        path,
        ...(isIosSimulator(udid) && { pixelDensity: density }),
      });
      const png = readFileSync(path);
      const { width, height } = await new Bun.Image(png).metadata();
      const points = pixelsPerPoint(width, height);
      return {
        png,
        width: shot.logicalWidth ?? Math.round(width / points),
        height: shot.logicalHeight ?? Math.round(height / points),
      };
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  return {
    /** Get the runner ready ahead of the first touch. Its failure is told by that touch. */
    warmUp(udid: string): void {
      void inTurn(udid, 'prepare', (client) => prepare(client, udid));
    },

    screen: (udid: string): ResultAsync<EngineScreen, DeviceToolError> =>
      inTurn(udid, 'screen', async (client) => {
        await prepare(client, udid);
        return readScreen(client, udid);
      }),

    /** The screen as a picture; it needs no runner and waits for nothing on a simulator. */
    screenshot: (udid: string, density: 1 | 2 = 1): ResultAsync<IosShot, DeviceToolError> =>
      new ResultAsync(run(udid, 'screenshot', (client) => capture(client, udid, density))),

    input: (udid: string, input: IosInput): ResultAsync<void, DeviceToolError> =>
      inTurn(udid, input.kind, async (client) => {
        await prepare(client, udid);
        await play(client, targetOf(udid), input);
      }),

    /** Take the session to the home screen, so the next read is of it. */
    followHome: (udid: string): ResultAsync<void, DeviceToolError> =>
      inTurn(udid, 'home-screen', async (client) => {
        await client.apps.open({ ...targetOf(udid), app: HOME_SCREEN, snapshot: false });
        openApp.delete(udid);
      }),

    launch: (udid: string, app: string): ResultAsync<void, DeviceToolError> =>
      inTurn(udid, 'launch', async (client) => {
        await client.apps.open({ ...targetOf(udid), app, snapshot: false });
        openApp.set(udid, app);
      }),

    /** End an app; its session ends with it, and the next call opens another. */
    stopApp: (udid: string, app: string): ResultAsync<void, DeviceToolError> =>
      inTurn(udid, 'stop-app', async (client) => {
        await client.apps.close({ app });
        openApp.delete(udid);
      }),

    /** Install an `.app` (simulator) or an `.ipa` (iPhone); answers its bundle id. */
    install: (udid: string, appPath: string): ResultAsync<string | null, DeviceToolError> =>
      inTurn(
        udid,
        'install',
        async (client) =>
          (await client.apps.install({ ...targetOf(udid), appPath })).bundleId ?? null,
      ),

    /** What the engine measures of the app `launch` opened. */
    performance: (udid: string, area: 'memory' | 'frames'): ResultAsync<string, DeviceToolError> =>
      inTurn(udid, `perf-${area}`, async (client) =>
        figuresOf(reportSchema.parse(await client.observability.perf({ area })), area),
      ),

    openApp: (udid: string): string | undefined => openApp.get(udid),

    /** The physical iPhones and iPads this Mac reaches now. */
    phones: (): ResultAsync<ConnectedDevice[], DeviceToolError> =>
      new ResultAsync(
        attempt('devices', 'phones', async (client) => {
          const listed = await client.devices.list({ platform: 'ios' });
          return listed
            .filter(
              ({ id, kind, target }) => kind === 'device' && target === 'mobile' && isIosPhone(id),
            )
            .map(({ id, name, model, osVersion, booted }) => ({
              serial: id,
              state: booted === false ? 'offline' : 'device',
              model: osVersion ? `${model ?? name} (iOS ${osVersion})` : (model ?? name),
              isEmulator: false,
            }));
        }),
      ),

    /** Forget a device: its session ends, and with it the app the session opened. */
    async close(udid: string): Promise<void> {
      // One nothing was asked of has no session, and may be no reason to start the daemon.
      if (!used.delete(udid)) return;
      prepared.delete(udid);
      openApp.delete(udid);
      const connected = await deps.connect(`funny-ios-${udid}`);
      if (connected.isErr()) return;
      const closed = connected.value.sessions.close().then(
        () => undefined,
        // There was none.
        () => undefined,
      );
      await Promise.race([closed, new Promise((done) => setTimeout(done, CLOSE_TIMEOUT_MS))]);
    },
  };
}

async function drag(
  { interactions }: EngineClient,
  device: Target,
  { from, to, fingers, durationMs }: Extract<IosInput, { kind: 'pan' }>,
): Promise<void> {
  await interactions.pan({
    ...device,
    ...from,
    dx: to.x - from.x,
    dy: to.y - from.y,
    pointerCount: fingers,
    ...(durationMs && { durationMs }),
  });
}

async function play(client: EngineClient, device: Target, input: IosInput): Promise<void> {
  const { interactions } = client;
  switch (input.kind) {
    case 'tap':
      await interactions.press({ ...device, ...input.at });
      return;
    case 'long_press':
      await interactions.longPress({ ...device, ...input.at, durationMs: input.durationMs });
      return;
    case 'swipe':
      await interactions.swipe({ ...device, from: input.from, to: input.to });
      return;
    case 'pan':
      await drag(client, device, input);
      return;
    case 'pinch':
      await interactions.pinch({ ...device, scale: input.scale, ...input.at });
      return;
    case 'rotate':
      await interactions.rotateGesture({ ...device, degrees: input.degrees, ...input.at });
      return;
    case 'type':
      await interactions.type({ ...device, text: input.text });
      return;
    case 'key':
      await pressKey(client, device, input.key);
  }
}

async function pressKey({ command }: EngineClient, device: Target, key: IosKey): Promise<void> {
  switch (key) {
    case 'home':
      await command.home(device);
      return;
    case 'recents':
      await command.appSwitcher(device);
      return;
    case 'back':
      await command.back(device);
      return;
    case 'enter':
      await command.keyboard({ ...device, action: 'enter' });
      return;
    case 'power':
      await command.lockScreen({ ...device, action: 'lock' });
      return;
    case 'volume_up':
    case 'volume_down':
      await command.hardwareButton({
        ...device,
        button: key === 'volume_up' ? 'volume-up' : 'volume-down',
      });
      return;
    default:
      await command.keyboard({ ...device, action: 'press', key });
  }
}

export type IosEngine = ReturnType<typeof createIosEngine>;

let own: IosEngine | null = null;

/** This runner's iOS devices, over the device engine's daemon. */
export function iosEngine(): IosEngine {
  own ??= createIosEngine({ connect: (session) => deviceEngine().connect(session) });
  return own;
}
