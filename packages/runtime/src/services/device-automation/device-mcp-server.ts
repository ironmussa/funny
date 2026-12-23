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
import type { DeviceToolError } from './device-adb.js';
import {
  actArgs,
  deviceAct,
  deviceList,
  deviceLogs,
  deviceScreenshot,
  deviceSnapshot,
  deviceStart,
  deviceStatus,
  deviceStop,
  logsArgs,
  screenshotArgs,
  snapshotArgs,
  startArgs,
  stopArgs,
  type DeviceToolContent,
  type DeviceToolContext,
} from './device-tools.js';
import { isAndroidSandbox } from './sandbox-android.js';

const DEVICE_MCP_SERVER_NAME = 'funny_device';

const DEVICE_INSTRUCTIONS =
  'These tools operate Android emulators and connected physical Android devices via adb. ' +
  'Flow: call device_list to see connected devices and available AVDs → if none is running, ' +
  'call device_start with an AVD name → install/launch your app with device_act ' +
  '(install_apk / launch_app) → inspect native UI via device_snapshot (returns @eN refs with ' +
  'coordinates) or take device_screenshot for visual/game/WebGL screens → act with device_act ' +
  '(tap by ref or x/y, swipe, type, key) → verify with device_snapshot, device_screenshot, or ' +
  'device_logs (adb logcat). Always stop emulators you started when finished unless the user ' +
  'wants to keep them open.';

const SANDBOX_DEVICE_INSTRUCTIONS =
  'These tools operate the Android that runs in this sandbox via adb. It is always on and is ' +
  'chosen for you: do not pass a serial, and the first call may wait while it boots. Flow: ' +
  'install/launch your app with device_act (install_apk / launch_app) → inspect native UI via ' +
  'device_snapshot (returns @eN refs with coordinates) or take device_screenshot for ' +
  'visual/game/WebGL screens → act with device_act (tap by ref or x/y, swipe, type, key) → ' +
  'verify with device_snapshot, device_screenshot, or device_logs (adb logcat). It runs x86_64 ' +
  'apps only (an APK with ARM-only native libraries does not install) and has no Google Play ' +
  'services and no GPU.';

/** The sandbox has one Android, always on: stopping it would leave the agent without it. */
const EMULATOR_LIFECYCLE_TOOLS = new Set(['device_start', 'device_stop']);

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
        'Check adb/emulator availability, connected Android devices, and available AVDs.',
      schema: {},
      run: (_args, extra) => respond(deviceStatus(ctx), extra),
    },
    {
      name: 'device_list',
      description: 'List connected Android devices (emulators and physical) and available AVDs.',
      schema: {},
      run: (_args, extra) => respond(deviceList(ctx), extra),
    },
    {
      name: 'device_start',
      description: 'Start an Android Virtual Device (AVD) and wait for it to finish booting.',
      schema: startArgs,
      run: (args, extra) => respond(deviceStart(ctx, args), extra),
    },
    {
      name: 'device_stop',
      description: 'Stop a running Android emulator (emulator-* serial only).',
      schema: stopArgs,
      run: (args, extra) => respond(deviceStop(ctx, args), extra),
    },
    {
      name: 'device_screenshot',
      description:
        'Capture a PNG screenshot of the Android device screen and save it for inline preview.',
      schema: screenshotArgs,
      run: (args, extra) => respond(deviceScreenshot(ctx, args), extra),
    },
    {
      name: 'device_snapshot',
      description:
        'Read the Android UI Automator accessibility tree with @eN refs and tap coordinates for device_act.',
      schema: snapshotArgs,
      run: (args, extra) => respond(deviceSnapshot(ctx, args), extra),
    },
    {
      name: 'device_act',
      description:
        'Perform an action on the Android device: tap (by ref or x/y), long_press, swipe, type, key (home/back/recents/enter/...), launch_app, stop_app, or install_apk.',
      schema: actArgs,
      run: (args, extra) => respond(deviceAct(ctx, args), extra),
    },
    {
      name: 'device_logs',
      description:
        'Read or clear adb logcat logs, optionally filtered by packageName, tag, or level.',
      schema: logsArgs,
      run: (args, extra) => respond(deviceLogs(ctx, args), extra),
    },
  ];
}

/** The `funny_device` server as served to agents (`agent-mcp-http.ts`). */
export const DEVICE_MCP_SERVER: AgentMcpServerSpec = {
  name: DEVICE_MCP_SERVER_NAME,
  instructions: () => (isAndroidSandbox() ? SANDBOX_DEVICE_INSTRUCTIONS : DEVICE_INSTRUCTIONS),
  tools: (ctx) => {
    const tools = deviceToolDefinitions(ctx);
    return isAndroidSandbox()
      ? tools.filter((tool) => !EMULATOR_LIFECYCLE_TOOLS.has(tool.name))
      : tools;
  },
};
