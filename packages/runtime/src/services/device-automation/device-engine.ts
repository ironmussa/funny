/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 * @domain depends: device-adb
 *
 * Screen reading and two-finger gestures through Callstack's `agent-device`
 * (openspec `agent-device-engine`), and the only file that knows it. Its daemon runs under
 * this runner's own Bun, in private temporary folders, and leaves by itself when
 * idle. It knows nothing of reservations: a caller names a device
 * the thread holds.
 *
 * Each call on an Android device has its own session, opened without an app:
 * closing a session that opened an app kills that app. An iPhone keeps one
 * (`ios-engine.ts`, over the same daemon).
 */

import { tmpdir } from 'os';
import { dirname, join } from 'path';

import { errorMessage } from '@funny/shared/errors';
import type { AgentDeviceClient, SnapshotNode } from 'agent-device';
import { err, ok, type Result, ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { DATA_DIR } from '../../lib/data-dir.js';
import { log } from '../../lib/logger.js';
import { ensurePrivateDirectory } from '../../lib/private-directory.js';
import { metric } from '../../lib/telemetry.js';
import { shutdownManager, ShutdownPhase } from '../shutdown-manager.js';
import { type DeviceToolError, resolveAdbBinary } from './device-adb.js';
import type { DeviceUiNode } from './device-tree.js';

const NS = 'device-engine';

/** The app the engine puts on a device to read its screen and inject touches. */
export const GESTURE_HELPER_PACKAGE = 'com.callstack.agentdevice.snapshothelper';

interface Point {
  x: number;
  y: number;
}

/** Without `at`, around the center of the screen. */
export type TwoFingerGesture =
  | { kind: 'pinch'; scale: number; at?: Point }
  | { kind: 'rotate'; degrees: number; at?: Point }
  | { kind: 'pan'; from: Point; to: Point; durationMs?: number };

/** The screen in front, without the system bars and the keys of the keyboard. */
export interface EngineScreen {
  nodes: DeviceUiNode[];
  keyboardShown: boolean;
}

/** A read that hangs must not hold a tap for long. */
const READ_TIMEOUT_MS = 15_000;

/** A connection to the daemon, bound to one session. */
export type EngineClient = AgentDeviceClient;
export type EngineNode = SnapshotNode;

type Engine = typeof import('agent-device');
type Connection = Awaited<ReturnType<Engine['ensureDaemon']>>;

/** What adb and Bun need, and nothing else of the runner's: it holds secrets. */
const PASSED_ENV = [
  'HOME',
  'USERPROFILE',
  'SystemRoot',
  'TMPDIR',
  'TEMP',
  'LANG',
  'ANDROID_HOME',
  'ANDROID_SDK_ROOT',
  'ANDROID_ADB_SERVER_PORT',
  'ADB_SERVER_SOCKET',
  // Which Xcode, and how its test runner is signed for a physical iPhone. The
  // key file's path is passed, never the key.
  'DEVELOPER_DIR',
  'AGENT_DEVICE_IOS_TEAM_ID',
  'AGENT_DEVICE_IOS_BUNDLE_ID',
  'AGENT_DEVICE_IOS_SIGNING_IDENTITY',
  'AGENT_DEVICE_IOS_PROVISIONING_PROFILE',
  'AGENT_DEVICE_IOS_AUTH_KEY_PATH',
  'AGENT_DEVICE_IOS_AUTH_KEY_ID',
  'AGENT_DEVICE_IOS_AUTH_KEY_ISSUER_ID',
];

export function engineEnv(
  env: NodeJS.ProcessEnv,
  adbPath: string | null,
  folders: { state: string; home: string },
) {
  const separator = process.platform === 'win32' ? ';' : ':';
  const path = [adbPath && dirname(adbPath), env.PATH].filter(Boolean).join(separator);
  const passed = PASSED_ENV.flatMap((name) => (env[name] ? [[name, env[name]]] : []));
  return {
    ...Object.fromEntries(passed),
    PATH: path,
    AGENT_DEVICE_STATE_DIR: folders.state,
    AGENT_DEVICE_HOME: folders.home,
    AGENT_DEVICE_NO_UPDATE_NOTIFIER: '1',
  };
}

/** What the engine throws: an `AppError` with a machine-readable reason in its details. */
const failureSchema = z
  .object({
    code: z.string().optional().catch(undefined),
    message: z.string(),
    details: z.object({ reason: z.string().optional() }).optional().catch(undefined),
  })
  .catch({ message: 'The device engine failed without a reason.' });
export type EngineFailure = z.infer<typeof failureSchema>;
export const engineFailure = (cause: unknown): EngineFailure => failureSchema.parse(cause);

/** One line of telemetry per operation, whatever the device. */
export function countEngineCall(
  platform: 'android' | 'ios',
  operation: string,
  result: Result<unknown, DeviceToolError>,
): void {
  metric('device.engine.calls', 1, {
    unit: '1',
    type: 'sum',
    attributes: {
      platform,
      operation,
      outcome: result.isOk() ? 'ok' : result.error.code,
    },
  });
}

/** What an agent, or the user in the Device panel, is told when the engine fails. */
export function engineError({ message, details }: EngineFailure): DeviceToolError {
  if (details?.reason === 'GESTURE_TRAJECTORY_OUT_OF_BOUNDS') {
    return {
      code: 'invalid-arguments',
      message: `${message}. Move the gesture away from the edge, or make it smaller.`,
    };
  }
  if (/helper output|UiAutomation/i.test(message)) {
    return {
      code: 'command-failed',
      message:
        'The gesture could not be played: another program may be using UI Automation on the device ' +
        '(a test runner, a layout inspector). Close it and try once more.',
    };
  }
  if (/install/i.test(message)) {
    return {
      code: 'command-failed',
      message: `${message}. A two-finger gesture needs a small helper app on the device. If the phone shows a question about installing it, it must be accepted there.`,
    };
  }
  return { code: 'command-failed', message };
}

const unavailable = (detail: string): DeviceToolError => ({
  code: 'engine-unavailable',
  message:
    `Two-finger gestures, and iPhones, are not available on this runner: ${detail} They need the ` +
    'optional package "agent-device" (bun add agent-device@0.22.18 beside the runner). The other ' +
    'actions on Android work without it.',
});

export interface DeviceEngineDeps {
  load: () => Promise<Engine>;
  folder: string;
  env: NodeJS.ProcessEnv;
  adbPath: () => string | null;
}

export function createDeviceEngine(deps: DeviceEngineDeps) {
  /** The daemon this process started, to stop it with the runner. */
  let own: { engine: Engine; connection: Connection } | null = null;

  const host = (state: string, home: string) => ({
    env: engineEnv(deps.env, deps.adbPath(), { state, home }),
    cwd: state,
  });

  const folders = (): Result<{ state: string; home: string }, DeviceToolError> =>
    ensurePrivateDirectory(deps.folder)
      .andThen(() => ensurePrivateDirectory(join(deps.folder, 'state')))
      .andThen((state) =>
        ensurePrivateDirectory(join(deps.folder, 'home')).map((home) => ({ state, home })),
      )
      .mapErr(unavailable);

  /** A client of the running daemon, started when there is none. */
  async function connect(session: string): Promise<Result<AgentDeviceClient, DeviceToolError>> {
    const paths = folders();
    if (paths.isErr()) return err(paths.error);
    const { state, home } = paths.value;
    let engine: Engine;
    try {
      engine = await deps.load();
    } catch (error) {
      log.warn('agent-device is not installed', { namespace: NS, error: errorMessage(error) });
      return err(unavailable('it is not installed.'));
    }
    const at = host(state, home);
    try {
      own = { engine, connection: await engine.ensureDaemon({ stateDir: state, host: at }) };
    } catch (error) {
      // One already runs with the environment it was started with: attach to it.
      const { message, details } = engineFailure(error);
      if (details?.reason !== 'daemon-launch-host-unapplied') {
        log.error('The device engine did not start', { namespace: NS, error: message });
        return err(unavailable(`it did not start (${message}).`));
      }
    }
    return ok(
      engine.createAgentDeviceClient({ stateDir: state, session, cwd: state }, { host: at }),
    );
  }

  type Device = { platform: 'android'; serial: string };

  /** Run one operation in a session of its own, and count it. */
  async function perform<T>(
    serial: string,
    operation: string,
    task: (client: AgentDeviceClient, device: Device) => Promise<T>,
  ): Promise<Result<T, DeviceToolError>> {
    const result = await inSession(serial, operation, task);
    countEngineCall('android', operation, result);
    return result;
  }

  async function inSession<T>(
    serial: string,
    operation: string,
    task: (client: AgentDeviceClient, device: Device) => Promise<T>,
  ): Promise<Result<T, DeviceToolError>> {
    const connected = await connect(`funny-${serial.replace(/[^\w-]/g, '_')}`);
    if (connected.isErr()) return err(connected.error);
    const client = connected.value;
    const close = () => client.sessions.close().catch(() => undefined);
    // One that a runner killed halfway through a call left open.
    await close();
    try {
      const device: Device = { platform: 'android', serial };
      // Never the engine's own keyboard: it would replace the user's.
      await client.apps.open({ ...device, snapshot: false, testIme: false });
      return ok(await task(client, device));
    } catch (error) {
      log.warn('A device engine call failed', {
        namespace: NS,
        operation,
        error: errorMessage(error),
      });
      return err(engineError(engineFailure(error)));
    } finally {
      await close();
    }
  }

  return {
    /** A client of the daemon for one session (`ios-engine.ts`). */
    connect,

    /** Play a gesture on a device the caller may use. */
    gesture: (serial: string, gesture: TwoFingerGesture): ResultAsync<void, DeviceToolError> =>
      new ResultAsync(
        perform(serial, gesture.kind, (client, device) => play(client, device, gesture)),
      ),

    /** Read the screen of a device the caller may use, moving or not. */
    screen: (
      serial: string,
      timeoutMs = READ_TIMEOUT_MS,
    ): ResultAsync<EngineScreen, DeviceToolError> =>
      new ResultAsync(
        perform(serial, 'screen', async (client, device) => {
          // Raw: the only view that says what can be clicked and scrolled.
          const { nodes } = await client.capture.snapshot({
            ...device,
            raw: true,
            noRecord: true,
            timeoutMs,
          });
          return engineScreen(nodes);
        }),
      ),

    /** Stop the daemon this runner started; one it only attached to leaves when idle. */
    async stop(): Promise<void> {
      const started = own;
      own = null;
      if (!started) return;
      try {
        await started.engine.stopDaemon(started.connection);
      } catch (error) {
        log.warn('The device engine did not stop', { namespace: NS, error: errorMessage(error) });
      }
    },
  };
}

/** The engine's rectangles as the device tree takes them. */
export const cornersOf = (rect: EngineNode['rect']): DeviceUiNode['rect'] =>
  rect ? { x1: rect.x, y1: rect.y, x2: rect.x + rect.width, y2: rect.y + rect.height } : null;

export function engineScreen(nodes: readonly EngineNode[]): EngineScreen {
  const shown = nodes.filter((node) => !node.systemBar && node.visibleToUser !== false);
  return {
    keyboardShown: shown.some((node) => node.inputMethodWindow),
    nodes: shown.flatMap((node) =>
      node.inputMethodWindow
        ? []
        : [
            {
              className: node.type || 'View',
              label: (node.label ?? '').trim(),
              resourceId: node.identifier || undefined,
              clickable: node.clickable === true,
              scrollable: node.scrollable === true,
              checked: node.checked === true,
              enabled: node.enabled !== false,
              otherwiseInteractive:
                node.longClickable === true ||
                node.focusable === true ||
                node.checked !== undefined,
              rect: cornersOf(node.rect),
            },
          ],
    ),
  };
}

async function play(
  client: AgentDeviceClient,
  device: { platform: 'android'; serial: string },
  gesture: TwoFingerGesture,
): Promise<void> {
  switch (gesture.kind) {
    case 'pinch':
      await client.interactions.pinch({ ...device, scale: gesture.scale, ...gesture.at });
      return;
    case 'rotate':
      await client.interactions.rotateGesture({
        ...device,
        degrees: gesture.degrees,
        ...gesture.at,
      });
      return;
    case 'pan':
      await client.interactions.pan({
        ...device,
        ...gesture.from,
        dx: gesture.to.x - gesture.from.x,
        dy: gesture.to.y - gesture.from.y,
        pointerCount: 2,
        ...(gesture.durationMs && { durationMs: gesture.durationMs }),
      });
  }
}

/**
 * One folder per data directory, in the temporary one: the engine refuses a
 * folder below one its group can write to, as `~/.funny` is on many Linux
 * systems, and keeps nothing there that must outlive the daemon.
 */
export const engineFolder = (dataDir: string) =>
  join(tmpdir(), `funny-device-engine-${Bun.hash(dataDir).toString(36)}`);

type DeviceEngine = ReturnType<typeof createDeviceEngine>;
let engine: DeviceEngine | null = null;

/** This runner's engine; nothing starts until the first call. */
export function deviceEngine(): DeviceEngine {
  if (!engine) {
    const created = createDeviceEngine({
      load: () => import('agent-device'),
      folder: engineFolder(DATA_DIR),
      env: process.env,
      adbPath: resolveAdbBinary,
    });
    shutdownManager.register('device-engine', () => created.stop(), ShutdownPhase.SERVICES);
    engine = created;
  }
  return engine;
}
