/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: application-service
 * @domain layer: application
 * @domain depends: device-adb, device-tree
 *
 * Operations behind the `funny_device` MCP server: list/start/stop Android
 * emulators & connected physical devices, capture screenshots, inspect the
 * UI Automator accessibility tree, perform touch/key/app actions, and read
 * `adb logcat` logs.
 */

import { existsSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';

import { errAsync, ok, okAsync, ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { log } from '../../lib/logger.js';
import {
  listAvds,
  listConnectedDevices,
  resolveAdbBinary,
  resolveEmulatorBinary,
  runAdb,
  runAdbBinary,
  spawnEmulatorAvd,
  stopEmulatorDevice,
  type ConnectedDevice,
  type DeviceToolError,
} from './device-adb.js';
import { componentArg, keycodeArg, packageArg, typeCommands } from './device-shell-args.js';
import { parseUiAutomatorXml, type DeviceUiRef } from './device-tree.js';
import { isAndroidSandbox, waitForSandboxAndroid } from './sandbox-android.js';

const NS = 'device-tools';
const UI_DUMP_REMOTE_PATH = '/sdcard/funny-ui-dump.xml';
const DEFAULT_BOOT_TIMEOUT_MS = 90_000;
const BOOT_POLL_INTERVAL_MS = 2_000;
const MAX_LOG_LINES = 500;
const DEFAULT_LOG_LINES = 100;

export type DeviceToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface DeviceToolContext {
  userId: string;
  threadId: string;
  assetsDir?: string;
  cwd?: string;
}

export interface DeviceAdbDeps {
  resolveAdbBinary: typeof resolveAdbBinary;
  resolveEmulatorBinary: typeof resolveEmulatorBinary;
  listConnectedDevices: typeof listConnectedDevices;
  listAvds: typeof listAvds;
  runAdb: typeof runAdb;
  runAdbBinary: typeof runAdbBinary;
  spawnEmulatorAvd: typeof spawnEmulatorAvd;
  stopEmulatorDevice: typeof stopEmulatorDevice;
}

const defaultDeps: DeviceAdbDeps = {
  resolveAdbBinary,
  resolveEmulatorBinary,
  listConnectedDevices,
  listAvds,
  runAdb,
  runAdbBinary,
  spawnEmulatorAvd,
  stopEmulatorDevice,
};

type ToolResult = ResultAsync<DeviceToolContent[], DeviceToolError>;

interface ThreadDeviceState {
  serial: string | null;
  refs: Map<string, DeviceUiRef>;
  screenshotSeq: number;
}

const threadStates = new Map<string, ThreadDeviceState>();

function stateOf(threadId: string): ThreadDeviceState {
  let state = threadStates.get(threadId);
  if (!state) {
    state = { serial: null, refs: new Map(), screenshotSeq: 0 };
    threadStates.set(threadId, state);
  }
  return state;
}

export function resetDeviceTools(): void {
  threadStates.clear();
}

function text(value: string): DeviceToolContent {
  return { type: 'text', text: value };
}

function fail(code: DeviceToolError['code'], message: string): ResultAsync<never, DeviceToolError> {
  return errAsync({ code, message });
}

function formatDeviceLine(d: ConnectedDevice): string {
  const kind = d.isEmulator ? 'emulator' : 'physical';
  const meta = [d.model && `model=${d.model}`, d.device && `device=${d.device}`]
    .filter(Boolean)
    .join(' ');
  return `- ${d.serial} (${kind}, ${d.state})${meta ? ` ${meta}` : ''}`;
}

/**
 * Pick the target device serial: explicit arg → thread's remembered serial (if
 * still online) → the sole online device. Fails with a helpful message when 0
 * or multiple devices are online. In an `android` sandbox it is the machine's own
 * Android, waited for while it boots.
 */
function resolveTargetSerial(
  ctx: DeviceToolContext,
  explicitSerial: string | undefined,
  deps: DeviceAdbDeps,
): ResultAsync<string, DeviceToolError> {
  if (explicitSerial) {
    stateOf(ctx.threadId).serial = explicitSerial;
    return okAsync(explicitSerial);
  }
  return deps.listConnectedDevices().andThen((devices) => {
    const online = devices.filter((d) => d.state === 'device');
    const remembered = stateOf(ctx.threadId).serial;
    if (remembered && online.some((d) => d.serial === remembered)) {
      return okAsync(remembered);
    }
    if (isAndroidSandbox()) {
      return waitForSandboxAndroid(deps).andTee((serial) => {
        stateOf(ctx.threadId).serial = serial;
      });
    }
    if (online.length === 1) {
      stateOf(ctx.threadId).serial = online[0].serial;
      return okAsync(online[0].serial);
    }
    if (online.length === 0) {
      return fail(
        'no-device',
        'No online Android device found. Connect a phone with USB debugging or start an AVD with device_start (check device_list for available AVDs).',
      );
    }
    return fail(
      'ambiguous-device',
      `Multiple Android devices are connected; pass serial explicitly:\n` +
        online.map(formatDeviceLine).join('\n'),
    );
  });
}

// ── device_status & device_list ─────────────────────────────

export function deviceStatus(
  _ctx: DeviceToolContext,
  deps: DeviceAdbDeps = defaultDeps,
): ToolResult {
  const adbPath = deps.resolveAdbBinary();
  const emulatorPath = deps.resolveEmulatorBinary();
  return ResultAsync.combine([deps.listConnectedDevices(), deps.listAvds()]).map(
    ([devices, avds]) => {
      const lines = [
        `adb: ${adbPath ?? 'not found'}`,
        `emulator: ${emulatorPath ?? 'not found'}`,
        `connected devices (${devices.length}):`,
        ...(devices.length ? devices.map(formatDeviceLine) : ['  (none)']),
        `available AVDs (${avds.length}):`,
        ...(avds.length ? avds.map((name) => `- ${name}`) : ['  (none)']),
      ];
      return [text(lines.join('\n'))];
    },
  );
}

export function deviceList(ctx: DeviceToolContext, deps: DeviceAdbDeps = defaultDeps): ToolResult {
  return deviceStatus(ctx, deps);
}

// ── device_start & device_stop ──────────────────────────────

export const startArgs = {
  avd: z.string().min(1).describe('AVD name from device_list (e.g. Pixel_8_API_35).'),
  headless: z
    .boolean()
    .optional()
    .describe('Run without a GUI window (-no-window). Default: false when a display is present.'),
  wipeData: z.boolean().optional().describe('Cold boot with wiped user data (-wipe-data).'),
  waitForBoot: z.boolean().optional().describe('Wait until sys.boot_completed=1 (default true).'),
  timeoutMs: z
    .number()
    .int()
    .min(5_000)
    .max(180_000)
    .optional()
    .describe('Boot timeout in ms (default 90000).'),
};

function sleepMs(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function pollForBootedEmulator(
  existingSerials: ReadonlySet<string>,
  timeoutMs: number,
  deps: DeviceAdbDeps,
): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  let candidateSerial: string | null = null;
  while (Date.now() < deadline) {
    await sleepMs(BOOT_POLL_INTERVAL_MS);
    const devicesRes = await deps.listConnectedDevices();
    if (devicesRes.isErr()) continue;
    if (!candidateSerial) {
      const added = devicesRes.value.find((d) => d.isEmulator && !existingSerials.has(d.serial));
      if (added) candidateSerial = added.serial;
    }
    if (!candidateSerial) continue;
    const bootRes = await deps.runAdb(['shell', 'getprop', 'sys.boot_completed'], {
      serial: candidateSerial,
      timeoutMs: 5_000,
    });
    if (bootRes.isOk() && bootRes.value.trim() === '1') return candidateSerial;
  }
  return null;
}

export function deviceStart(
  ctx: DeviceToolContext,
  args: {
    avd: string;
    headless?: boolean;
    wipeData?: boolean;
    waitForBoot?: boolean;
    timeoutMs?: number;
  },
  deps: DeviceAdbDeps = defaultDeps,
): ToolResult {
  return deps.listAvds().andThen((avds) => {
    if (avds.length > 0 && !avds.includes(args.avd)) {
      return fail(
        'invalid-arguments',
        `Unknown AVD "${args.avd}". Available AVDs: ${avds.join(', ')}`,
      );
    }
    return deps.listConnectedDevices().andThen((before) => {
      const existing = new Set(before.map((d) => d.serial));
      return deps
        .spawnEmulatorAvd(args.avd, { headless: args.headless, wipeData: args.wipeData })
        .andThen(({ pid }) => {
          if (args.waitForBoot === false) {
            return okAsync([
              text(
                `Started emulator "${args.avd}" (pid ${pid ?? '?'}). Use device_list to check when it is online.`,
              ),
            ]);
          }
          const timeout = args.timeoutMs ?? DEFAULT_BOOT_TIMEOUT_MS;
          return ResultAsync.fromSafePromise(
            pollForBootedEmulator(existing, timeout, deps),
          ).andThen((serial) => {
            if (!serial) {
              return fail(
                'boot-timeout',
                `Emulator "${args.avd}" did not finish booting within ${timeout} ms. Check device_list.`,
              );
            }
            stateOf(ctx.threadId).serial = serial;
            log.info('Android emulator booted', { namespace: NS, avd: args.avd, serial });
            return okAsync([text(`Emulator "${args.avd}" booted and selected as ${serial}.`)]);
          });
        });
    });
  });
}

export const stopArgs = {
  serial: z
    .string()
    .min(1)
    .optional()
    .describe('Emulator serial (emulator-5554). Defaults to this thread’s active device.'),
};

export function deviceStop(
  ctx: DeviceToolContext,
  args: { serial?: string },
  deps: DeviceAdbDeps = defaultDeps,
): ToolResult {
  return resolveTargetSerial(ctx, args.serial, deps).andThen((serial) =>
    deps.stopEmulatorDevice(serial).map(() => {
      const state = stateOf(ctx.threadId);
      if (state.serial === serial) state.serial = null;
      return [text(`Stopped emulator ${serial}.`)];
    }),
  );
}

// ── device_screenshot ───────────────────────────────────────

export const screenshotArgs = {
  serial: z.string().min(1).optional().describe('Target device serial (optional).'),
};

export function deviceScreenshot(
  ctx: DeviceToolContext,
  args: { serial?: string },
  deps: DeviceAdbDeps = defaultDeps,
): ToolResult {
  return resolveTargetSerial(ctx, args.serial, deps).andThen((serial) =>
    deps.runAdbBinary(['exec-out', 'screencap', '-p'], { serial, timeoutMs: 20_000 }).map((png) => {
      const state = stateOf(ctx.threadId);
      state.screenshotSeq += 1;
      const content: DeviceToolContent[] = [];
      let savedNote = `Captured screenshot from ${serial} (${png.length} bytes).`;
      if (ctx.assetsDir) {
        const filePath = join(ctx.assetsDir, `device-${ctx.threadId}-${state.screenshotSeq}.png`);
        writeFileSync(filePath, png);
        savedNote = `Captured screenshot from ${serial}.\nSaved to: ${filePath}\nMarkdown preview: ![device screenshot](${filePath})`;
      }
      content.push(text(savedNote));
      content.push({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' });
      return content;
    }),
  );
}

// ── device_snapshot ─────────────────────────────────────────

export const snapshotArgs = {
  serial: z.string().min(1).optional().describe('Target device serial (optional).'),
  interactiveOnly: z
    .boolean()
    .optional()
    .describe('Include only interactive and labeled nodes (default true).'),
};

export function deviceSnapshot(
  ctx: DeviceToolContext,
  args: { serial?: string; interactiveOnly?: boolean },
  deps: DeviceAdbDeps = defaultDeps,
): ToolResult {
  return resolveTargetSerial(ctx, args.serial, deps).andThen((serial) =>
    deps
      .runAdb(['shell', 'uiautomator', 'dump', UI_DUMP_REMOTE_PATH], {
        serial,
        timeoutMs: 20_000,
      })
      .andThen(() =>
        deps.runAdb(['exec-out', 'cat', UI_DUMP_REMOTE_PATH], { serial, timeoutMs: 15_000 }),
      )
      .map((xml) => {
        const parsed = parseUiAutomatorXml(xml, { interactiveOnly: args.interactiveOnly });
        stateOf(ctx.threadId).refs = parsed.refs;
        const header = `Device ${serial} · ${parsed.refs.size} refs${parsed.truncated ? ' (truncated)' : ''}`;
        return [text(`${header}\n${parsed.text}`)];
      }),
  );
}

// ── device_act ──────────────────────────────────────────────

const KEY_CODE_MAP = new Map<string, string>(
  Object.entries({
    home: 'KEYCODE_HOME',
    back: 'KEYCODE_BACK',
    recents: 'KEYCODE_APP_SWITCH',
    enter: 'KEYCODE_ENTER',
    delete: 'KEYCODE_DEL',
    tab: 'KEYCODE_TAB',
    escape: 'KEYCODE_ESCAPE',
    power: 'KEYCODE_POWER',
    volume_up: 'KEYCODE_VOLUME_UP',
    volume_down: 'KEYCODE_VOLUME_DOWN',
    menu: 'KEYCODE_MENU',
  }),
);

export const actArgs = {
  action: z
    .enum(['tap', 'long_press', 'swipe', 'type', 'key', 'launch_app', 'stop_app', 'install_apk'])
    .describe('Action to perform on the Android device.'),
  serial: z.string().min(1).optional().describe('Target device serial (optional).'),
  ref: z.string().optional().describe('Ref (@eN) from the latest device_snapshot.'),
  x: z.number().int().min(0).optional().describe('X pixel coordinate (alternative to ref).'),
  y: z.number().int().min(0).optional().describe('Y pixel coordinate (alternative to ref).'),
  toX: z.number().int().min(0).optional().describe('Target X for swipe.'),
  toY: z.number().int().min(0).optional().describe('Target Y for swipe.'),
  durationMs: z
    .number()
    .int()
    .min(50)
    .max(5_000)
    .optional()
    .describe('Duration in ms for swipe or long_press.'),
  text: z.string().optional().describe('Text to type (for action="type").'),
  key: z
    .string()
    .optional()
    .describe('Key name (home, back, recents, enter, delete, power, or KEYCODE_*).'),
  packageName: z.string().optional().describe('Android package name (for launch_app / stop_app).'),
  activity: z
    .string()
    .optional()
    .describe('Optional activity component for launch_app (e.g. .MainActivity).'),
  apkPath: z.string().optional().describe('Path to APK file on the runner (for install_apk).'),
};

export interface DeviceActArgs {
  action:
    | 'tap'
    | 'long_press'
    | 'swipe'
    | 'type'
    | 'key'
    | 'launch_app'
    | 'stop_app'
    | 'install_apk';
  serial?: string;
  ref?: string;
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  durationMs?: number;
  text?: string;
  key?: string;
  packageName?: string;
  activity?: string;
  apkPath?: string;
}

function resolvePoint(
  ctx: DeviceToolContext,
  args: Pick<DeviceActArgs, 'ref' | 'x' | 'y'>,
): { point: { x: number; y: number }; label: string } | DeviceToolError {
  if (args.ref) {
    const found = stateOf(ctx.threadId).refs.get(args.ref);
    if (!found) {
      return {
        code: 'stale-ref',
        message: `${args.ref} is not in this thread's latest device_snapshot. Run device_snapshot again.`,
      };
    }
    return { point: { x: found.x, y: found.y }, label: `${args.ref} (${found.label})` };
  }
  if (args.x !== undefined && args.y !== undefined) {
    return { point: { x: args.x, y: args.y }, label: `(${args.x}, ${args.y})` };
  }
  return {
    code: 'invalid-arguments',
    message: 'Provide ref (from device_snapshot) or both x and y coordinates.',
  };
}

function runPointerAction(
  ctx: DeviceToolContext,
  serial: string,
  args: DeviceActArgs,
  deps: DeviceAdbDeps,
): ToolResult {
  const resolved = resolvePoint(ctx, args);
  if ('code' in resolved) return errAsync(resolved);
  const { point, label } = resolved;
  if (args.action === 'tap') {
    return deps
      .runAdb(['shell', 'input', 'tap', String(point.x), String(point.y)], { serial })
      .map(() => [text(`Tapped ${label} on ${serial}.`)]);
  }
  const duration = args.durationMs ?? 700;
  return deps
    .runAdb(
      [
        'shell',
        'input',
        'swipe',
        String(point.x),
        String(point.y),
        String(point.x),
        String(point.y),
        String(duration),
      ],
      { serial },
    )
    .map(() => [text(`Long-pressed ${label} (${duration}ms) on ${serial}.`)]);
}

function runSwipeAction(serial: string, args: DeviceActArgs, deps: DeviceAdbDeps): ToolResult {
  if (
    args.x === undefined ||
    args.y === undefined ||
    args.toX === undefined ||
    args.toY === undefined
  ) {
    return errAsync({ code: 'invalid-arguments', message: 'swipe needs x, y, toX, and toY.' });
  }
  const duration = args.durationMs ?? 300;
  return deps
    .runAdb(
      [
        'shell',
        'input',
        'swipe',
        String(args.x),
        String(args.y),
        String(args.toX),
        String(args.toY),
        String(duration),
      ],
      { serial },
    )
    .map(() => [
      text(
        `Swiped (${args.x},${args.y}) -> (${args.toX},${args.toY}) in ${duration}ms on ${serial}.`,
      ),
    ]);
}

/** Run adb commands one after the other; the first failure stops the rest. */
function runInOrder(
  commands: string[][],
  serial: string,
  deps: DeviceAdbDeps,
): ResultAsync<void, DeviceToolError> {
  let done: ResultAsync<void, DeviceToolError> = okAsync(undefined);
  for (const command of commands) {
    done = done.andThen(() => deps.runAdb(command, { serial }).map(() => undefined));
  }
  return done;
}

function runTypeAction(
  ctx: DeviceToolContext,
  serial: string,
  args: DeviceActArgs,
  deps: DeviceAdbDeps,
): ToolResult {
  if (!args.text) return errAsync({ code: 'invalid-arguments', message: 'type needs text.' });
  const focusFirst: ResultAsync<void, DeviceToolError> = args.ref
    ? runPointerAction(ctx, serial, { ...args, action: 'tap' }, deps).map(() => undefined)
    : okAsync(undefined);
  return focusFirst
    .andThen(() => runInOrder(typeCommands(args.text ?? ''), serial, deps))
    .map(() => [text(`Typed text on ${serial}.`)]);
}

function runKeyAction(serial: string, args: DeviceActArgs, deps: DeviceAdbDeps): ToolResult {
  if (!args.key) return errAsync({ code: 'invalid-arguments', message: 'key action needs key.' });
  const normalized = args.key.trim().toLowerCase();
  return keycodeArg(KEY_CODE_MAP.get(normalized) ?? args.key.trim()).asyncAndThen((keycode) =>
    deps
      .runAdb(['shell', 'input', 'keyevent', keycode], { serial })
      .map(() => [text(`Sent key ${keycode} to ${serial}.`)]),
  );
}

function runAppAction(
  ctx: DeviceToolContext,
  serial: string,
  args: DeviceActArgs,
  deps: DeviceAdbDeps,
): ToolResult {
  if (args.action === 'install_apk') {
    if (!args.apkPath) {
      return errAsync({ code: 'invalid-arguments', message: 'install_apk needs apkPath.' });
    }
    const resolvedPath = ctx.cwd ? resolve(ctx.cwd, args.apkPath) : resolve(args.apkPath);
    if (!existsSync(resolvedPath)) {
      return errAsync({ code: 'invalid-arguments', message: `APK not found: ${resolvedPath}` });
    }
    return deps
      .runAdb(['install', '-r', resolvedPath], { serial, timeoutMs: 120_000 })
      .map((out) => [text(`Installed ${resolvedPath} on ${serial}:\n${out.trim()}`)]);
  }
  if (!args.packageName) {
    return errAsync({
      code: 'invalid-arguments',
      message: `${args.action} needs packageName (e.g. com.example.app).`,
    });
  }
  const packageName = packageArg(args.packageName);
  if (packageName.isErr()) return errAsync(packageName.error);
  if (args.action === 'stop_app') {
    return deps
      .runAdb(['shell', 'am', 'force-stop', args.packageName], { serial })
      .map(() => [text(`Stopped ${args.packageName} on ${serial}.`)]);
  }
  const command = args.activity
    ? componentArg(args.packageName, args.activity).map((name) => ['am', 'start', '-n', name])
    : packageName.map((name) => [
        'monkey',
        '-p',
        name,
        '-c',
        'android.intent.category.LAUNCHER',
        // Without it, monkey refuses a device with no physical keys (a containerised Android).
        '--pct-syskeys',
        '0',
        '1',
      ]);
  return command.asyncAndThen((cmd) =>
    deps
      .runAdb(['shell', ...cmd], { serial })
      .map(() => [text(`Launched ${args.packageName} on ${serial}.`)]),
  );
}

export function deviceAct(
  ctx: DeviceToolContext,
  args: DeviceActArgs,
  deps: DeviceAdbDeps = defaultDeps,
): ToolResult {
  return resolveTargetSerial(ctx, args.serial, deps).andThen((serial) => {
    switch (args.action) {
      case 'tap':
      case 'long_press':
        return runPointerAction(ctx, serial, args, deps);
      case 'swipe':
        return runSwipeAction(serial, args, deps);
      case 'type':
        return runTypeAction(ctx, serial, args, deps);
      case 'key':
        return runKeyAction(serial, args, deps);
      case 'launch_app':
      case 'stop_app':
      case 'install_apk':
        return runAppAction(ctx, serial, args, deps);
    }
  });
}

// ── device_logs ─────────────────────────────────────────────

export const logsArgs = {
  serial: z.string().min(1).optional().describe('Target device serial (optional).'),
  packageName: z
    .string()
    .optional()
    .describe('Filter logs to this running app package (via pidof).'),
  tag: z.string().optional().describe('Filter to a specific logcat tag.'),
  level: z.enum(['V', 'D', 'I', 'W', 'E', 'F']).optional().describe('Minimum log priority level.'),
  lines: z
    .number()
    .int()
    .min(1)
    .max(MAX_LOG_LINES)
    .optional()
    .describe(`Number of recent log lines (default ${DEFAULT_LOG_LINES}, max ${MAX_LOG_LINES}).`),
  clear: z.boolean().optional().describe('Clear the logcat buffer instead of reading it.'),
};

export function deviceLogs(
  ctx: DeviceToolContext,
  args: {
    serial?: string;
    packageName?: string;
    tag?: string;
    level?: 'V' | 'D' | 'I' | 'W' | 'E' | 'F';
    lines?: number;
    clear?: boolean;
  },
  deps: DeviceAdbDeps = defaultDeps,
): ToolResult {
  return resolveTargetSerial(ctx, args.serial, deps).andThen((serial) => {
    if (args.clear) {
      return deps
        .runAdb(['logcat', '-c'], { serial })
        .map(() => [text(`Cleared logcat buffer on ${serial}.`)]);
    }
    const packageName = args.packageName ? packageArg(args.packageName) : ok(null);
    if (packageName.isErr()) return errAsync(packageName.error);
    const resolvePid: ResultAsync<string | null, DeviceToolError> = args.packageName
      ? deps
          .runAdb(['shell', 'pidof', '-s', args.packageName], { serial })
          .map((out) => out.trim() || null)
          .orElse(() => okAsync(null))
      : okAsync(null);

    return resolvePid.andThen((pid) => {
      if (args.packageName && !pid) {
        return okAsync([
          text(`Process "${args.packageName}" is not currently running on ${serial}.`),
        ]);
      }
      const count = args.lines ?? DEFAULT_LOG_LINES;
      const cli = ['logcat', '-d', '-v', 'time', '-t', String(count)];
      if (pid) cli.push('--pid', pid);
      if (args.tag) cli.push(`${args.tag}:${args.level ?? 'V'}`, '*:S');
      else if (args.level) cli.push(`*:${args.level}`);

      return deps.runAdb(cli, { serial, timeoutMs: 15_000 }).map((out) => {
        const trimmed = out.trim();
        return [text(trimmed || `(no matching logcat lines on ${serial})`)];
      });
    });
  });
}
