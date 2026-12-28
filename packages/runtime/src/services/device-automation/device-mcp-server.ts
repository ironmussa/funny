/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: application
 * @domain depends: device-tools
 *
 * The `funny_device` MCP server, bound to one spawn's thread and user. Tool
 * names as seen by the model: `mcp__funny_device__device_<name>`. Served over
 * loopback HTTP (`agent-mcp-http.ts`) like `funny_browser` and `funny_desktop`,
 * and listed in `PERMISSION_GATED_MCP_SERVERS` (sdk-claude).
 */

import type { ResultAsync } from 'neverthrow';

import type {
  AgentMcpServerSpec,
  AgentToolDefinition,
  AgentToolExtra,
  AgentToolResult,
} from '../agent-mcp-http.js';
import { actArgs } from './device-act-args.js';
import type { DeviceToolError } from './device-adb.js';
import type { DeviceToolContent, DeviceToolContext } from './device-tool-state.js';
import {
  connectPhoneArgs,
  deviceAct,
  deviceConnectPhone,
  deviceList,
  deviceLogs,
  devicePerformance,
  deviceScreenshot,
  deviceSnapshot,
  deviceStart,
  deviceStatus,
  deviceStop,
  logsArgs,
  performanceArgs,
  screenshotArgs,
  snapshotArgs,
  startArgs,
  stopArgs,
} from './device-tools.js';
import { hasXcode } from './ios-xcode.js';
import { isAndroidSandbox } from './sandbox-android.js';

const DEVICE_MCP_SERVER_NAME = 'funny_device';

const DEVICE_INSTRUCTIONS =
  'These tools operate Android emulators and connected physical Android devices via adb. ' +
  'Other threads share this computer, so an emulator is reserved for one thread at a time. ' +
  'Flow: build your app first → when it is ready to install, call device_start with an AVD name ' +
  'from device_list, which gives you an emulator of your own → install/launch it with device_act ' +
  '(install_apk / launch_app) → inspect native UI via device_snapshot (returns @eN refs with ' +
  'coordinates) or take device_screenshot for visual/game/WebGL screens → act with device_act ' +
  '(tap by ref or x/y, swipe, pinch / rotate / two_finger_pan with two fingers, type, key), which ' +
  'answers with the screen after the action and its new refs, so do not call device_snapshot after it; ' +
  'in a game or canvas pass screen: false → verify with device_screenshot or ' +
  'device_logs (adb logcat), and measure memory and frames with device_performance → call device_stop as soon as you are done. ' +
  'When the task needs a real phone, call device_connect_phone: it reserves one that is connected, ' +
  'or asks the user to connect one. ' +
  'A phone is read more slowly, and its screen only by device_snapshot, unless the user keeps the helper app on it (the Device panel asks them). ' +
  'A two-finger gesture may put that app on the phone, and Google Play Protect may ask about it there: tell the user first. ' +
  'If device_start says you are in line, end your turn: funny wakes this thread when its ' +
  'emulator has booted. Your emulator starts from the AVD as the user left it and keeps nothing ' +
  'afterwards. If you run adb from a shell, always pass the serial you were given ' +
  '(adb -s emulator-5554 …), never the serial of another thread. Never start or stop an emulator ' +
  'from a shell.';

/** Added on a Mac with Xcode. */
const IOS_INSTRUCTIONS =
  ' This runner is a Mac with Xcode, so the same tools also operate iOS simulators and a connected ' +
  'iPhone, named by their UDID. device_start takes a simulator of device_list; it keeps its apps and ' +
  'data, and another thread waits while yours uses it. For an iPhone call device_connect_phone with ' +
  'platform "ios". On iOS packageName is the bundle id, install_apk takes the .app of a simulator ' +
  'build (an .ipa on an iPhone), and x and y are points, as in device_snapshot and ' +
  'device_screenshot. The first touch or snapshot of a new Xcode builds its test runner, which takes ' +
  'minutes: let it finish. On an iPhone open your app with launch_app before device_snapshot. In a ' +
  'shell always name the device (xcrun simctl … <udid>, never "booted"), and never boot, shut down ' +
  'or erase a simulator.';

const SANDBOX_DEVICE_INSTRUCTIONS =
  'These tools operate the Android that runs in this sandbox via adb. It is always on and is ' +
  'chosen for you: do not pass a serial, and the first call may wait while it boots. Flow: ' +
  'install/launch your app with device_act (install_apk / launch_app) → inspect native UI via ' +
  'device_snapshot (returns @eN refs with coordinates) or take device_screenshot for ' +
  'visual/game/WebGL screens → act with device_act (tap by ref or x/y, swipe, pinch / rotate / two_finger_pan with two fingers, type, key), ' +
  'which answers with the screen after the action and its new refs, so do not call device_snapshot after it; ' +
  'in a game or canvas pass screen: false → verify with device_screenshot or device_logs (adb logcat), and measure memory and frames with device_performance. It runs x86_64 ' +
  'apps only (an APK with ARM-only native libraries does not install) and has no Google Play ' +
  'services and no GPU.';

/**
 * Left out in a sandbox: it has one Android, always on, which stopping would leave
 * the agent without, and it reaches no phone.
 */
const HOST_ONLY_TOOLS = new Set(['device_start', 'device_stop', 'device_connect_phone']);

async function respond(
  outcome: ResultAsync<DeviceToolContent[], DeviceToolError>,
  extra: AgentToolExtra | undefined,
): Promise<AgentToolResult> {
  const signal = extra?.signal instanceof AbortSignal ? extra.signal : undefined;
  const cancelled: AgentToolResult = {
    content: [{ type: 'text', text: 'cancelled: the call was interrupted.' }],
    isError: true,
  };
  if (signal?.aborted) return cancelled;
  const settled = outcome.match<AgentToolResult>(
    (content) => ({ content }),
    (error) => ({
      content: [{ type: 'text', text: `${error.code}: ${error.message}` }],
      isError: true,
    }),
  );
  if (!signal) return settled;
  return Promise.race([
    settled,
    new Promise<AgentToolResult>((resolve) => {
      signal.addEventListener('abort', () => resolve(cancelled), { once: true });
    }),
  ]);
}

function deviceToolDefinitions(ctx: DeviceToolContext): AgentToolDefinition[] {
  return [
    {
      name: 'device_status',
      description:
        'Check adb/emulator availability, connected devices, and available AVDs and iOS simulators.',
      schema: {},
      run: (_args, extra) => respond(deviceStatus(ctx), extra),
    },
    {
      name: 'device_list',
      description:
        'List connected devices (emulators and physical), which thread uses each one, who waits in line, and the available AVDs and iOS simulators.',
      schema: {},
      run: (_args, extra) => respond(deviceList(ctx), extra),
    },
    {
      name: 'device_start',
      description:
        'Reserve an emulator for this thread: boots one from an AVD, or an iOS simulator on a Mac, or puts the thread in line when as many run as the user allows (end your turn then; you are woken when it is ready). Call it when your app is ready to install, not before.',
      schema: startArgs,
      run: (args, extra) => respond(deviceStart(ctx, args), extra),
    },
    {
      name: 'device_connect_phone',
      description:
        'Get a physical phone for this thread: reserves one that is connected and free, or shows the user a card to connect one (end your turn then; you are woken with the serial, or told that they declined or did not answer). Use it only when an emulator is not enough.',
      schema: connectPhoneArgs,
      run: (args, extra) => respond(deviceConnectPhone(ctx, args), extra),
    },
    {
      name: 'device_stop',
      description:
        'Give back the emulator or device this thread uses (an emulator started for it is stopped), leave the line for one, or withdraw the request for a phone. Never stops the emulator of another thread or of the user.',
      schema: stopArgs,
      run: (args, extra) => respond(deviceStop(ctx, args), extra),
    },
    {
      name: 'device_screenshot',
      description: 'Capture a PNG screenshot of the device screen and save it for inline preview.',
      schema: screenshotArgs,
      run: (args, extra) => respond(deviceScreenshot(ctx, args), extra),
    },
    {
      name: 'device_snapshot',
      description:
        'Read what is on the screen: its elements with @eN refs and tap coordinates for device_act. device_act already answers with this list: call it for the first look, or again when an app is still loading.',
      schema: snapshotArgs,
      run: (args, extra) => respond(deviceSnapshot(ctx, args), extra),
    },
    {
      name: 'device_act',
      description:
        'Perform an action on the device: tap (by ref or x/y), long_press, swipe, pinch (scale), rotate (degrees), two_finger_pan, type, key (home/back/recents/enter/...), launch_app, stop_app, or install_apk. Answers with the screen after the action, whose refs replace the earlier ones.',
      schema: actArgs,
      run: (args, extra) => respond(deviceAct(ctx, args), extra),
    },
    {
      name: 'device_performance',
      description:
        "Measure a running app: its memory, and the frames its window drew while you wait. Move something in the app meanwhile, or few frames are drawn. In a WebView game the figure is not the game's own frame rate.",
      schema: performanceArgs,
      run: (args, extra) => respond(devicePerformance(ctx, args), extra),
    },
    {
      name: 'device_logs',
      description:
        "Read or clear the device log (adb logcat, or a simulator's), optionally filtered by packageName, tag, or level.",
      schema: logsArgs,
      run: (args, extra) => respond(deviceLogs(ctx, args), extra),
    },
  ];
}

/** The `funny_device` server as served to agents (`agent-mcp-http.ts`). */
export const DEVICE_MCP_SERVER: AgentMcpServerSpec = {
  name: DEVICE_MCP_SERVER_NAME,
  instructions: () => {
    if (isAndroidSandbox()) return SANDBOX_DEVICE_INSTRUCTIONS;
    return hasXcode() ? DEVICE_INSTRUCTIONS + IOS_INSTRUCTIONS : DEVICE_INSTRUCTIONS;
  },
  tools: (ctx) => {
    const tools = deviceToolDefinitions(ctx);
    return isAndroidSandbox() ? tools.filter((tool) => !HOST_ONLY_TOOLS.has(tool.name)) : tools;
  },
};
