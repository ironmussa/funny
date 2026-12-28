/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: application-service
 * @domain layer: application
 * @domain depends: device-adb, device-tree, device-leases
 *
 * Operations behind the `funny_device` MCP server: list/start/stop Android
 * emulators & connected physical devices, capture screenshots, inspect the
 * UI Automator accessibility tree, perform touch/key/app actions, and read
 * `adb logcat` logs. An agent acts only on a device reserved for its thread
 * (`device-leases.ts`); the user's own actions in the Device panel, and the one
 * Android of a sandbox, need no reservation.
 */

import { existsSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';

import { err, errAsync, ok, okAsync, type Result, ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { log } from '../../lib/logger.js';
import { type DeviceActArgs, KEY_CODE_MAP } from './device-act-args.js';
import {
  listAvds,
  type listConnectedDevices,
  resolveAdbBinary,
  resolveEmulatorBinary,
  runAdb,
  runAdbBinary,
  type ConnectedDevice,
  type DeviceToolError,
} from './device-adb.js';
import { deviceEngine, type TwoFingerGesture } from './device-engine.js';
import { readyText } from './device-lease-emulators.js';
import type { StartAnswer } from './device-lease-line.js';
import { deviceLeases } from './device-lease-runtime.js';
import type { DeviceLeases } from './device-leases.js';
import { parseGfxinfo, parseMeminfo, performanceReport } from './device-performance.js';
import {
  engineReads,
  readScreen,
  readWithEngine,
  resetScreenReads,
  type ScreenRead,
  type ScreenReadDeps,
} from './device-screen-read.js';
import { componentArg, keycodeArg, packageArg, typeCommands } from './device-shell-args.js';
import type { DeviceUiRef } from './device-tree.js';
import { inUiTurn } from './device-ui-turn.js';
import { listIdentifiedDevices } from './known-phones.js';
import { onePerPhone } from './phone-identity.js';
import { phoneReadyText } from './phone-requests.js';
import { isAndroidSandbox, waitForSandboxAndroid } from './sandbox-android.js';

const NS = 'device-tools';
const DEFAULT_BOOT_TIMEOUT_MS = 90_000;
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
  leases: () => Pick<
    DeviceLeases,
    | 'use'
    | 'start'
    | 'stop'
    | 'overview'
    | 'askForPhone'
    | 'beforeGesture'
    | 'beforePanelGesture'
    | 'mayReadWithEngine'
  >;
  gesture: (serial: string, gesture: TwoFingerGesture) => ResultAsync<void, DeviceToolError>;
  screen: ScreenReadDeps['screen'];
  sleep: (ms: number) => Promise<void>;
}

const defaultDeps: DeviceAdbDeps = {
  resolveAdbBinary,
  resolveEmulatorBinary,
  // Agents see a phone connected both ways as one device.
  listConnectedDevices: () => listIdentifiedDevices().map(onePerPhone),
  listAvds,
  runAdb,
  runAdbBinary,
  leases: deviceLeases,
  gesture: (serial, gesture) => deviceEngine().gesture(serial, gesture),
  screen: (serial) => deviceEngine().screen(serial),
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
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
  resetScreenReads();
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

/** The Device panel acts as the user, who may use any device. */
export const panelContext = (userId: string): DeviceToolContext => ({
  userId,
  threadId: `${PANEL_PREFIX}${userId}`,
});
const PANEL_PREFIX = 'panel:';
const isPanel = (ctx: DeviceToolContext) => ctx.threadId.startsWith(PANEL_PREFIX);

/** The sandbox's own Android, waited for while it boots. */
function sandboxSerial(
  ctx: DeviceToolContext,
  deps: DeviceAdbDeps,
): ResultAsync<string, DeviceToolError> {
  const state = stateOf(ctx.threadId);
  return deps.listConnectedDevices().andThen((devices) => {
    const online = devices.some((d) => d.state === 'device' && d.serial === state.serial);
    if (state.serial && online) return okAsync(state.serial);
    return waitForSandboxAndroid(deps).andTee((serial) => {
      state.serial = serial;
    });
  });
}

/** The device a call acts on: for an agent, one reserved for its thread. */
function resolveTargetSerial(
  ctx: DeviceToolContext,
  explicitSerial: string | undefined,
  deps: DeviceAdbDeps,
): ResultAsync<string, DeviceToolError> {
  const needsNoLease = isAndroidSandbox() || isPanel(ctx);
  if (explicitSerial && needsNoLease) return okAsync(explicitSerial);
  if (isAndroidSandbox()) return sandboxSerial(ctx, deps);
  return deps.leases().use(ctx, explicitSerial);
}

// ── device_status & device_list ─────────────────────────────

type Overview = Awaited<ReturnType<DeviceLeases['overview']>>;

/** Who uses each device, how many emulators run and who waits. */
function reservationLines(threadId: string, overview: Overview): string[] {
  const holder = (lease: Overview['leases'][number]) =>
    lease.threadId === threadId ? 'this thread' : `thread "${lease.title}"`;
  return [
    `emulators running: ${overview.running} of ${overview.limit} allowed at once`,
    ...overview.leases.map((lease) => `- ${lease.serial} is used by ${holder(lease)}`),
    ...overview.line.map(
      (waiter, i) =>
        `- ${i + 1} in line: ${waiter.threadId === threadId ? 'this thread' : `thread "${waiter.title}"`}`,
    ),
  ];
}

export function deviceStatus(
  ctx: DeviceToolContext,
  deps: DeviceAdbDeps = defaultDeps,
): ToolResult {
  const adbPath = deps.resolveAdbBinary();
  const emulatorPath = deps.resolveEmulatorBinary();
  return ResultAsync.combine([deps.listConnectedDevices(), deps.listAvds()]).andThen(
    ([devices, avds]) => {
      const lines = [
        `adb: ${adbPath ?? 'not found'}`,
        `emulator: ${emulatorPath ?? 'not found'}`,
        `connected devices (${devices.length}):`,
        ...(devices.length ? devices.map(formatDeviceLine) : ['  (none)']),
        `available AVDs (${avds.length}):`,
        ...(avds.length ? avds.map((name) => `- ${name}`) : ['  (none)']),
      ];
      if (isAndroidSandbox()) return okAsync([text(lines.join('\n'))]);
      return ResultAsync.fromSafePromise(deps.leases().overview(ctx.userId, devices)).map(
        (overview) => [text([...lines, ...reservationLines(ctx.threadId, overview)].join('\n'))],
      );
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
  waitForBoot: z
    .boolean()
    .optional()
    .describe('Wait for the boot (default true). With false, you are woken when it is ready.'),
  timeoutMs: z
    .number()
    .int()
    .min(5_000)
    .max(180_000)
    .optional()
    .describe('How long this call waits for the boot, in ms (default 90000).'),
};

function startText(avd: string, answer: StartAnswer): string {
  switch (answer.kind) {
    case 'ready': {
      const other =
        answer.avd && answer.avd !== avd
          ? ` Your thread already had it; to use "${avd}" instead, call device_stop first.`
          : '';
      const lent = answer.reused
        ? ' It was already running, so it may hold apps and data.'
        : ' It starts from the AVD as the user left it: apps you installed on an earlier emulator are not there.';
      return `${readyText(answer)}${lent}${other}`;
    }
    case 'booting':
      return (
        `${answer.serial} is booting and reserved for this thread. End your turn: funny wakes ` +
        'this thread when it is ready. Do not wait with sleep.'
      );
    case 'queued':
      return [
        `No emulator is free, so this thread is number ${answer.position} in line for "${avd}". End your turn: funny wakes this thread when its emulator has booted. Do not wait with sleep, do not start an emulator from a shell and do not use another thread's. You can do other work first, or leave the line with device_stop.`,
        ...(answer.holders.length ? ['In use now:', ...answer.holders.map((h) => `- ${h}`)] : []),
      ].join('\n');
  }
}

export function deviceStart(
  ctx: DeviceToolContext,
  args: { avd: string; headless?: boolean; waitForBoot?: boolean; timeoutMs?: number },
  deps: DeviceAdbDeps = defaultDeps,
): ToolResult {
  return deps.listAvds().andThen((avds) => {
    if (avds.length > 0 && !avds.includes(args.avd)) {
      return fail(
        'invalid-arguments',
        `Unknown AVD "${args.avd}". Available AVDs: ${avds.join(', ')}`,
      );
    }
    const { userId, threadId } = ctx;
    const waitMs = args.waitForBoot === false ? 0 : (args.timeoutMs ?? DEFAULT_BOOT_TIMEOUT_MS);
    return deps
      .leases()
      .start({ userId, threadId, avd: args.avd, headless: args.headless }, waitMs)
      .map((answer) => {
        log.info('Android emulator asked for', {
          namespace: NS,
          threadId,
          avd: args.avd,
          outcome: answer.kind,
        });
        const before = answer.notice ? `${answer.notice}\n` : '';
        return [text(`${before}${startText(args.avd, answer)}`)];
      });
  });
}

export const stopArgs = {
  serial: z
    .string()
    .min(1)
    .optional()
    .describe('Device serial (emulator-5554). Defaults to the device of this thread.'),
};

export function deviceStop(
  ctx: DeviceToolContext,
  args: { serial?: string },
  deps: DeviceAdbDeps = defaultDeps,
): ToolResult {
  return deps
    .leases()
    .stop(ctx.threadId, args.serial)
    .map((done) => [text(done)]);
}

// ── device_connect_phone ────────────────────────────────────

export const connectPhoneArgs = {
  reason: z
    .string()
    .max(300)
    .optional()
    .describe('What you need the phone for, in one line. The user reads it on the card.'),
};

/** Its first line names the request: the thread's card reads it (`phone-request-output.ts`). */
const phonePendingText = (id: string, asked: boolean) =>
  `phone_request: ${id}\n${asked ? 'No phone is free, so the user was asked to connect one.' : 'You already asked for a phone; the user has not connected one yet.'} ` +
  'End your turn, or do other work first: funny wakes this thread when a phone is reserved for ' +
  'it, when the user declines, or after 30 minutes. Do not wait with sleep and do not run adb ' +
  'pair or adb connect from a shell. device_stop withdraws the request.';

export function deviceConnectPhone(
  ctx: DeviceToolContext,
  args: { reason?: string },
  deps: DeviceAdbDeps = defaultDeps,
): ToolResult {
  const { userId, threadId } = ctx;
  return deps
    .leases()
    .askForPhone({ userId, threadId }, args.reason)
    .map((answer) => {
      log.info('Android phone asked for', { namespace: NS, threadId, outcome: answer.kind });
      const outcome =
        answer.kind === 'ready'
          ? phoneReadyText(answer.serial)
          : phonePendingText(answer.id, answer.asked);
      return [text(answer.notice ? `${outcome}\n${answer.notice}` : outcome)];
    });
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

const HELPER_NOTE =
  'A small helper app was installed on the device to read its screen and play gestures. funny removes it when you give the device back, unless the user keeps it.';

/** Whether the engine may read this screen: never when that puts an app on the user's phone. */
function mayReadWithEngine(
  serial: string,
  deps: DeviceAdbDeps,
): ResultAsync<boolean, DeviceToolError> {
  if (isAndroidSandbox()) return okAsync(true);
  return ResultAsync.fromSafePromise(deps.leases().mayReadWithEngine(serial));
}

/** Call before the engine works on a device: answers whether that puts its helper app there. */
function noteHelper(
  ctx: DeviceToolContext,
  serial: string,
  deps: DeviceAdbDeps,
): ResultAsync<boolean, DeviceToolError> {
  // A sandbox's Android is thrown away with it.
  if (isAndroidSandbox()) return okAsync(false);
  const leases = deps.leases();
  return ResultAsync.fromSafePromise(
    isPanel(ctx) ? leases.beforePanelGesture(serial) : leases.beforeGesture(serial),
  );
}

/** The screen as text for the agent, whose refs become the thread's. */
function showScreen(ctx: DeviceToolContext, serial: string, read: ScreenRead): string {
  stateOf(ctx.threadId).refs = read.refs;
  const notes = [
    read.truncated && ' (truncated)',
    read.keyboardShown && ' · the keyboard is open; its keys are left out',
  ].filter(Boolean);
  return `Device ${serial} · ${read.refs.size} refs${notes.join('')}\n${read.text}`;
}

export function deviceSnapshot(
  ctx: DeviceToolContext,
  args: { serial?: string; interactiveOnly?: boolean },
  deps: DeviceAdbDeps = defaultDeps,
): ToolResult {
  return resolveTargetSerial(ctx, args.serial, deps).andThen((serial) =>
    inUiTurn(serial, () =>
      mayReadWithEngine(serial, deps).andThen((engine) =>
        (engine ? noteHelper(ctx, serial, deps) : okAsync(false)).andThen((installs) =>
          readScreen(serial, { interactiveOnly: args.interactiveOnly }, deps, engine).map(
            (read) => ({ read, installed: installs && read.byEngine }),
          ),
        ),
      ),
    )
      .map(({ read, installed }) => [
        text([showScreen(ctx, serial, read), ...(installed ? [HELPER_NOTE] : [])].join('\n')),
      ])
      .mapErr((error) => {
        // They name places of a screen that may be gone: a tap must not use them.
        stateOf(ctx.threadId).refs = new Map();
        return error;
      }),
  );
}

// ── device_act ──────────────────────────────────────────────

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

/** The two-finger gesture that was asked for, with where it is centered. */
function twoFingerGesture(
  ctx: DeviceToolContext,
  args: DeviceActArgs,
): Result<TwoFingerGesture, DeviceToolError> {
  const invalid = (message: string) => err({ code: 'invalid-arguments' as const, message });
  const { x, y, toX, toY, scale, degrees, durationMs } = args;
  if (args.action === 'two_finger_pan') {
    if (x === undefined || y === undefined || toX === undefined || toY === undefined) {
      return invalid('two_finger_pan needs x, y, toX, and toY.');
    }
    return ok({ kind: 'pan', from: { x, y }, to: { x: toX, y: toY }, durationMs });
  }
  const named = args.ref !== undefined || x !== undefined || y !== undefined;
  const center = named ? resolvePoint(ctx, args) : null;
  if (center && 'code' in center) return err(center);
  const at = center?.point;
  if (args.action === 'rotate') {
    return degrees ? ok({ kind: 'rotate', degrees, at }) : invalid('rotate needs degrees, not 0.');
  }
  return scale && scale > 0
    ? ok({ kind: 'pinch', scale, at })
    : invalid('pinch needs scale, above 0.');
}

function runTwoFingerAction(
  ctx: DeviceToolContext,
  serial: string,
  args: DeviceActArgs,
  deps: DeviceAdbDeps,
): ToolResult {
  return twoFingerGesture(ctx, args).asyncAndThen((gesture) =>
    inUiTurn(serial, () =>
      noteHelper(ctx, serial, deps).andThen((installs) =>
        deps.gesture(serial, gesture).map(() => {
          const done = `Played ${args.action} with two fingers on ${serial}.`;
          return [text(installs ? `${done}\n${HELPER_NOTE}` : done)];
        }),
      ),
    ),
  );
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

/** How long the screen gets to finish moving before it is read, which decides the coordinates. */
const SETTLE_MS = 600;
const LAUNCH_SETTLE_MS = 1_000;
/** An answer to an action is shorter than a snapshot, which the agent asks for. */
const MAX_ACT_SCREEN_CHARS = 10_000;
const READ_IT_YOURSELF = 'The screen was not read: call device_snapshot to see it.';

/**
 * The screen after an action, or a line that says it was not read: the action is
 * done either way. Only the engine is asked, since `uiautomator` takes seconds and
 * fails on a screen that moves.
 */
function screenAfter(
  ctx: DeviceToolContext,
  serial: string,
  settleMs: number,
  deps: DeviceAdbDeps,
): ResultAsync<string, never> {
  if (!engineReads(serial)) return okAsync(READ_IT_YOURSELF);
  return mayReadWithEngine(serial, deps)
    .andThen((engine) =>
      engine ? readAfter(ctx, serial, settleMs, deps) : okAsync(READ_IT_YOURSELF),
    )
    .orElse(() => okAsync(READ_IT_YOURSELF));
}

function readAfter(
  ctx: DeviceToolContext,
  serial: string,
  settleMs: number,
  deps: DeviceAdbDeps,
): ResultAsync<string, DeviceToolError> {
  return ResultAsync.fromSafePromise(deps.sleep(settleMs)).andThen(() =>
    inUiTurn(serial, () =>
      noteHelper(ctx, serial, deps).andThen((installs) =>
        readWithEngine(serial, { maxChars: MAX_ACT_SCREEN_CHARS }, deps).map((read) => {
          const screen = showScreen(ctx, serial, read);
          return installs ? `${screen}\n${HELPER_NOTE}` : screen;
        }),
      ),
    ),
  );
}

export function deviceAct(
  ctx: DeviceToolContext,
  args: DeviceActArgs,
  deps: DeviceAdbDeps = defaultDeps,
): ToolResult {
  return resolveTargetSerial(ctx, args.serial, deps).andThen((serial) => {
    const acted = ACTIONS[args.action](ctx, serial, args, deps);
    // The panel shows the screen itself, and installing changes nothing on it.
    if (args.screen === false || args.action === 'install_apk' || isPanel(ctx)) return acted;
    const settleMs = args.action === 'launch_app' ? LAUNCH_SETTLE_MS : SETTLE_MS;
    return acted.andThen((content) =>
      screenAfter(ctx, serial, settleMs, deps).map((screen) => [...content, text(screen)]),
    );
  });
}

type ActionRunner = (
  ctx: DeviceToolContext,
  serial: string,
  args: DeviceActArgs,
  deps: DeviceAdbDeps,
) => ToolResult;

const ACTIONS: Record<DeviceActArgs['action'], ActionRunner> = {
  tap: runPointerAction,
  long_press: runPointerAction,
  swipe: (_ctx, serial, args, deps) => runSwipeAction(serial, args, deps),
  pinch: runTwoFingerAction,
  rotate: runTwoFingerAction,
  two_finger_pan: runTwoFingerAction,
  type: runTypeAction,
  key: (_ctx, serial, args, deps) => runKeyAction(serial, args, deps),
  launch_app: runAppAction,
  stop_app: runAppAction,
  install_apk: runAppAction,
};

// ── device_performance ──────────────────────────────────────

const DEFAULT_SAMPLE_MS = 3_000;

export const performanceArgs = {
  serial: z.string().min(1).optional().describe('Target device serial (optional).'),
  packageName: z.string().min(1).describe('Package of the running app to measure.'),
  sampleMs: z
    .number()
    .int()
    .min(500)
    .max(15_000)
    .optional()
    .describe(`How long frames are counted, in ms (default ${DEFAULT_SAMPLE_MS}).`),
};

export function devicePerformance(
  ctx: DeviceToolContext,
  args: { serial?: string; packageName: string; sampleMs?: number },
  deps: DeviceAdbDeps = defaultDeps,
): ToolResult {
  const named = packageArg(args.packageName);
  if (named.isErr()) return errAsync(named.error);
  const packageName = named.value;
  return resolveTargetSerial(ctx, args.serial, deps).andThen((serial) => {
    const dumpsys = (...rest: string[]) =>
      deps.runAdb(['shell', 'dumpsys', ...rest], { serial, timeoutMs: 20_000 });
    return dumpsys('meminfo', packageName).andThen((output): ToolResult => {
      const memory = parseMeminfo(output);
      if (!memory) return okAsync([text(`"${packageName}" is not running on ${serial}.`)]);
      const startedAt = Date.now();
      return dumpsys('gfxinfo', packageName, 'reset')
        .andThen(() => ResultAsync.fromSafePromise(deps.sleep(args.sampleMs ?? DEFAULT_SAMPLE_MS)))
        .andThen(() => dumpsys('gfxinfo', packageName))
        .map((gfx) => {
          const sampledMs = Math.max(Date.now() - startedAt, 1);
          const frames = parseGfxinfo(gfx);
          return [text(performanceReport({ packageName, serial, memory, frames, sampledMs }))];
        });
    });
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
