/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: application-service
 * @domain layer: application
 * @domain depends: ios-engine, ios-simctl, device-tool-state
 *
 * What the `funny_device` tools do on an iPhone or an iOS simulator (openspec
 * `ios-devices`, D4). `device-tools.ts` decides which device a call may use and
 * comes here with its UDID; the answers have the shape of the Android ones.
 */

import { existsSync } from 'fs';
import { resolve } from 'path';

import { isIosSimulator } from '@funny/shared/ios-device';
import { err, errAsync, ok, okAsync, type Result, ResultAsync } from 'neverthrow';

import type { DeviceActArgs } from './device-act-args.js';
import type { DeviceToolError } from './device-adb.js';
import {
  type DeviceToolContext,
  fail,
  forgetRefs,
  resolvePoint,
  showScreen,
  showScreenshot,
  text,
  type ToolResult,
} from './device-tool-state.js';
import { buildDeviceTree, type DeviceTreeOptions } from './device-tree.js';
import { type IosEngine, IOS_KEYS, iosEngine, type IosInput, type IosKey } from './ios-engine.js';
import { type Simctl, simctl, type SimulatorLogQuery } from './ios-simctl.js';

export interface IosToolDeps {
  engine: () => Pick<
    IosEngine,
    | 'screen'
    | 'screenshot'
    | 'input'
    | 'followHome'
    | 'launch'
    | 'stopApp'
    | 'install'
    | 'performance'
    | 'openApp'
  >;
  simctl: () => Pick<Simctl, 'logs' | 'clearLogs'>;
}

export const iosToolDeps: IosToolDeps = { engine: iosEngine, simctl };

/** Shorter than this, a swipe is a flick. */
const FLICK_MS = 300;
const LONG_PRESS_MS = 700;
/** An app's identifier: unlike an Android package it may hold a hyphen. */
const BUNDLE_ID = /^[A-Za-z0-9][\w-]*(\.[\w-]+)+$/;

const invalid = (message: string): Result<never, DeviceToolError> =>
  err({ code: 'invalid-arguments', message });

function bundleId(value: string | undefined, action: string): Result<string, DeviceToolError> {
  if (value && BUNDLE_ID.test(value)) return ok(value);
  return invalid(`${action} needs packageName: the app's bundle id (e.g. com.example.app).`);
}

export function iosScreenshot(
  ctx: DeviceToolContext,
  udid: string,
  deps: IosToolDeps = iosToolDeps,
): ToolResult {
  return deps
    .engine()
    .screenshot(udid)
    .andThen(({ png, width }) =>
      // In points, so a place on the picture is the x and y of a tap.
      ResultAsync.fromPromise(inPoints(png, width), (error): DeviceToolError => ({
        code: 'command-failed',
        message: `Could not scale the screenshot: ${String(error)}`,
      })),
    )
    .map((png) => showScreenshot(ctx, udid, png));
}

async function inPoints(png: Buffer, width: number): Promise<Buffer> {
  const image = new Bun.Image(png);
  if ((await image.metadata()).width === width) return png;
  return Buffer.from(await image.resize(width).png().bytes());
}

function readIosScreen(
  ctx: DeviceToolContext,
  udid: string,
  options: DeviceTreeOptions,
  deps: IosToolDeps,
): ResultAsync<string, DeviceToolError> {
  return deps
    .engine()
    .screen(udid)
    .map(({ nodes, keyboardShown }) =>
      showScreen(ctx, udid, { ...buildDeviceTree(nodes, options), keyboardShown }),
    )
    .mapErr((error) => {
      forgetRefs(ctx);
      return error;
    });
}

export const iosSnapshot = (
  ctx: DeviceToolContext,
  udid: string,
  options: DeviceTreeOptions,
  deps: IosToolDeps = iosToolDeps,
): ToolResult => readIosScreen(ctx, udid, options, deps).map((screen) => [text(screen)]);

/** The screen after an action, or why it was not read: the action is done either way. */
export const iosScreenAfter = (
  ctx: DeviceToolContext,
  udid: string,
  maxChars: number,
  deps: IosToolDeps,
): ResultAsync<string, never> =>
  readIosScreen(ctx, udid, { maxChars }, deps).orElse((error) =>
    okAsync(`The screen was not read: ${error.message}`),
  );

/** What the fingers do for an action, and what to say once it is done. */
type Planned = Result<{ input: IosInput; done: string }, DeviceToolError>;
type Planner = (ctx: DeviceToolContext, args: DeviceActArgs) => Planned;

/** Two places: a swipe, or a pan with two fingers. */
const planDrag: Planner = (_ctx, { action, x, y, toX, toY, durationMs }) => {
  if (x === undefined || y === undefined || toX === undefined || toY === undefined) {
    return invalid(`${action} needs x, y, toX, and toY.`);
  }
  const from = { x, y };
  const to = { x: toX, y: toY };
  const flick = action === 'swipe' && (durationMs ?? 0) < FLICK_MS;
  return ok({
    input: flick
      ? { kind: 'swipe', from, to }
      : { kind: 'pan', from, to, durationMs, fingers: action === 'swipe' ? 1 : 2 },
    done: `Played ${action} (${x},${y}) -> (${toX},${toY})`,
  });
};

/** Around the place that was named, or the center of the screen. */
const planAround: Planner = (ctx, args) => {
  const { action, scale, degrees } = args;
  const named = args.ref !== undefined || args.x !== undefined || args.y !== undefined;
  const place = named ? resolvePoint(ctx, args) : null;
  if (place && 'code' in place) return err(place);
  const at = place?.point;
  const done = `Played ${action} with two fingers`;
  if (action === 'pinch') {
    if (!scale || scale < 0) return invalid('pinch needs scale, above 0.');
    return ok({ input: { kind: 'pinch', scale, at }, done });
  }
  if (!degrees) return invalid('rotate needs degrees, not 0.');
  return ok({ input: { kind: 'rotate', degrees, at }, done });
};

const planPress: Planner = (ctx, args) => {
  const place = resolvePoint(ctx, args);
  if ('code' in place) return err(place);
  const { point: at, label } = place;
  if (args.action !== 'long_press')
    return ok({ input: { kind: 'tap', at }, done: `Tapped ${label}` });
  const durationMs = args.durationMs ?? LONG_PRESS_MS;
  return ok({
    input: { kind: 'long_press', at, durationMs },
    done: `Long-pressed ${label} (${durationMs}ms)`,
  });
};

type Action = (
  ctx: DeviceToolContext,
  udid: string,
  args: DeviceActArgs,
  deps: IosToolDeps,
) => ToolResult;

const touch =
  (plan: Planner): Action =>
  (ctx, udid, args, deps) =>
    plan(ctx, args).asyncAndThen(({ input, done }) =>
      deps
        .engine()
        .input(udid, input)
        .map(() => [text(`${done} on ${udid}.`)]),
    );
const tap = touch(planPress);

function type(
  ctx: DeviceToolContext,
  udid: string,
  args: DeviceActArgs,
  deps: IosToolDeps,
): ToolResult {
  const { text: value } = args;
  if (!value) return fail('invalid-arguments', 'type needs text.');
  const focused: ResultAsync<unknown, DeviceToolError> = args.ref
    ? tap(ctx, udid, { ...args, action: 'tap' }, deps)
    : okAsync(undefined);
  return focused
    .andThen(() => deps.engine().input(udid, { kind: 'type', text: value }))
    .map(() => [text(`Typed text on ${udid}.`)]);
}

const isIosKey = (key: string): key is IosKey => IOS_KEYS.some((known) => known === key);

function press(
  _ctx: DeviceToolContext,
  udid: string,
  args: DeviceActArgs,
  deps: IosToolDeps,
): ToolResult {
  const key = args.key?.trim().toLowerCase() ?? '';
  if (!isIosKey(key)) {
    return fail('invalid-arguments', `key must be one of: ${IOS_KEYS.join(', ')}.`);
  }
  if (key.startsWith('volume_') && isIosSimulator(udid)) {
    return fail('invalid-arguments', 'A simulator has no volume buttons; a physical iPhone does.');
  }
  return (
    deps
      .engine()
      .input(udid, { kind: 'key', key })
      // The home screen is read as an app of its own; when that fails, the key was sent all the same.
      .andThen(() =>
        key === 'home'
          ? deps
              .engine()
              .followHome(udid)
              .orElse(() => okAsync(undefined))
          : okAsync(undefined),
      )
      .map(() => [text(`Sent key ${key} to ${udid}.`)])
  );
}

function launch(
  _ctx: DeviceToolContext,
  udid: string,
  args: DeviceActArgs,
  deps: IosToolDeps,
): ToolResult {
  if (args.activity) return fail('invalid-arguments', 'activity is only for Android.');
  return bundleId(args.packageName, 'launch_app').asyncAndThen((app) =>
    deps
      .engine()
      .launch(udid, app)
      .map(() => [text(`Launched ${app} on ${udid}.`)]),
  );
}

function stop(
  _ctx: DeviceToolContext,
  udid: string,
  args: DeviceActArgs,
  deps: IosToolDeps,
): ToolResult {
  return bundleId(args.packageName, 'stop_app').asyncAndThen((app) =>
    deps
      .engine()
      .stopApp(udid, app)
      .map(() => [text(`Stopped ${app} on ${udid}.`)]),
  );
}

function install(
  ctx: DeviceToolContext,
  udid: string,
  args: DeviceActArgs,
  deps: IosToolDeps,
): ToolResult {
  const built = isIosSimulator(udid)
    ? 'a simulator takes the .app folder of a build for the simulator (Products/Debug-iphonesimulator)'
    : 'a physical iPhone takes a signed .ipa or .app';
  if (!args.apkPath || !/\.(app|ipa)\/?$/i.test(args.apkPath)) {
    return fail('invalid-arguments', `install_apk needs apkPath: ${built}.`);
  }
  const path = resolve(ctx.cwd ?? '.', args.apkPath);
  if (!existsSync(path)) return fail('invalid-arguments', `App not found: ${path}`);
  return deps
    .engine()
    .install(udid, path)
    .map((app) => [text(`Installed ${path} on ${udid}.${app ? ` Its bundle id is ${app}.` : ''}`)]);
}

const ACTIONS: Record<DeviceActArgs['action'], Action> = {
  tap,
  long_press: tap,
  swipe: touch(planDrag),
  pinch: touch(planAround),
  rotate: touch(planAround),
  two_finger_pan: touch(planDrag),
  type,
  key: press,
  launch_app: launch,
  stop_app: stop,
  install_apk: install,
};

export const iosAct = (
  ctx: DeviceToolContext,
  udid: string,
  args: DeviceActArgs,
  deps: IosToolDeps = iosToolDeps,
): ToolResult => ACTIONS[args.action](ctx, udid, args, deps);

/** The engine measures the app its session opened, so it must be the one that is asked about. */
export function iosPerformance(
  udid: string,
  packageName: string,
  deps: IosToolDeps = iosToolDeps,
): ToolResult {
  return bundleId(packageName, 'device_performance').asyncAndThen((app) => {
    const engine = deps.engine();
    if (engine.openApp(udid) !== app) {
      return errAsync({
        code: 'invalid-arguments' as const,
        message: `Only an app opened here can be measured: open ${app} with device_act launch_app first.`,
      });
    }
    const measured = (area: 'memory' | 'frames') =>
      engine
        .performance(udid, area)
        .map((figures) => `${area}: ${figures}`)
        .orElse((error) => okAsync(`${area}: not measured (${error.message})`));
    return measured('memory').andThen((memory) =>
      measured('frames').map((frames) => [
        text(
          [
            `Performance of ${app} on ${udid}`,
            memory,
            frames,
            ...(isIosSimulator(udid)
              ? ['A simulator runs on the Mac: its figures are not those of an iPhone.']
              : []),
          ].join('\n'),
        ),
      ]),
    );
  });
}

export function iosLogs(
  udid: string,
  query: SimulatorLogQuery & { clear?: boolean },
  deps: IosToolDeps = iosToolDeps,
): ToolResult {
  if (!isIosSimulator(udid)) {
    return fail(
      'invalid-arguments',
      'The log of a physical iPhone cannot be read here. Use a simulator, or Console on the Mac.',
    );
  }
  const { clear, ...asked } = query;
  if (clear) {
    deps.simctl().clearLogs(udid);
    return okAsync([text(`The log of ${udid} is shown from now on.`)]);
  }
  if (asked.app && !BUNDLE_ID.test(asked.app)) {
    return fail('invalid-arguments', 'packageName must be a bundle id (e.g. com.example.app).');
  }
  return deps
    .simctl()
    .logs(udid, asked)
    .map((output) => [text(output || `(no matching log lines on ${udid})`)]);
}
