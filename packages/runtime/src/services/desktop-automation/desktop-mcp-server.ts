/**
 * @domain subdomain: Desktop Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: application
 * @domain depends: desktop-tools
 *
 * The `funny_desktop` tools, bound to one spawn's thread and user. Tool names
 * as seen by the model: `mcp__funny_desktop__desktop_<name>`. Served over
 * loopback HTTP (`agent-mcp-http.ts`) like `funny_browser`, and listed in
 * `PERMISSION_GATED_MCP_SERVERS` (sdk-claude) so Claude's calls follow the
 * thread's permission mode.
 */

import type { ResultAsync } from 'neverthrow';

import type {
  AgentMcpServerSpec,
  AgentToolDefinition,
  AgentToolExtra,
  AgentToolResult,
} from '../agent-mcp-http.js';
import type { DesktopToolError } from './desktop-cli.js';
import {
  actArgs,
  desktopAct,
  desktopLaunch,
  desktopListApps,
  desktopListWindows,
  desktopScreenshot,
  desktopSnapshot,
  desktopStatus,
  desktopWait,
  launchArgs,
  screenshotArgs,
  listAppsArgs,
  listWindowsArgs,
  snapshotArgs,
  waitArgs,
  type DesktopToolContent,
  type DesktopToolContext,
} from './desktop-tools.js';

const DESKTOP_MCP_SERVER_NAME = 'funny_desktop';

const DESKTOP_INSTRUCTIONS =
  "These tools operate the desktop apps of the user's own computer (the runner) " +
  'through the accessibility tree: no screenshots needed and no mouse moved. The ' +
  'user watches every action in funny. Flow: desktop_list_apps → desktop_snapshot ' +
  'with app=<name> → desktop_act with a ref from the LATEST snapshot → ' +
  'desktop_snapshot again to VERIFY (an action can report success and do nothing). ' +
  'Prefer fill over type for text fields. Use desktop_launch to open an app. Do ' +
  'not close apps, quit them or send destructive shortcuts; ask the user. Never ' +
  'read or type passwords: ask the user to do it. ' +
  'Every action is headless (no mouse, no focus). Some controls ignore it: the action ' +
  'fails with policy-denied, or reports success and changes nothing (custom dropdowns ' +
  'and menus in web pages). Each action result says whether the user allows headed ' +
  'actions. If they do, retry that one action with headed: true once it failed or a ' +
  'fresh snapshot shows it had no effect, and tell the user you are taking their ' +
  'mouse; if they do not, ask them to do the step. Never use headed: true first. For ' +
  'web pages prefer the funny_browser tools when they are available. ' +
  'Show the user what happened: when you operate an app, take desktop_screenshot ' +
  'with app=<name> at the moments that matter (the result of the task, an error ' +
  'or unexpected state, a step that needs their decision), not after every action, ' +
  'and put the picture in your reply with the markdown image line the tool gives. ' +
  'The first capture of an app shows the desktop’s window picker: tell the user to ' +
  'pick that app’s window. Without app the capture is the whole screen as it looks, ' +
  'where other windows may cover the app.';

type CallToolResult = AgentToolResult;

function signalOf(extra: AgentToolExtra | undefined): AbortSignal | undefined {
  const signal = extra?.signal;
  return signal instanceof AbortSignal ? signal : undefined;
}

async function respond(
  outcome: ResultAsync<DesktopToolContent[], DesktopToolError>,
  extra: AgentToolExtra | undefined,
): Promise<CallToolResult> {
  const signal = signalOf(extra);
  const aborted = new Promise<CallToolResult>((resolve) => {
    if (!signal) return;
    const onAbort = () =>
      resolve({
        content: [{ type: 'text', text: 'cancelled: the call was interrupted.' }],
        isError: true,
      });
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  const settled = outcome.match(
    (content): CallToolResult => ({ content }),
    (error): CallToolResult => ({
      content: [{ type: 'text', text: `${error.code}: ${error.message}` }],
      isError: true,
    }),
  );
  return Promise.race([settled, aborted]);
}

/** The tools the thread is offered: without a shell, none that starts a program. */
function desktopToolDefinitions(ctx: DesktopToolContext): AgentToolDefinition[] {
  const tools = allDesktopTools(ctx);
  return ctx.desktopLaunch === false
    ? tools.filter((tool) => tool.name !== 'desktop_launch')
    : tools;
}

function allDesktopTools(ctx: DesktopToolContext): AgentToolDefinition[] {
  return [
    {
      name: 'desktop_status',
      description:
        'Is the desktop reachable: platform, session (X11 / Wayland), accessibility permissions, what works here.',
      schema: {},
      run: (_args, extra) => respond(desktopStatus(ctx), extra),
    },
    {
      name: 'desktop_list_apps',
      description: 'The apps open on the desktop, with the names desktop_snapshot takes.',
      schema: listAppsArgs,
      run: (args, extra) => respond(desktopListApps(ctx, args), extra),
    },
    {
      name: 'desktop_list_windows',
      description: 'The open windows (title, app, windowId), optionally of one app.',
      schema: listWindowsArgs,
      run: (args, extra) => respond(desktopListWindows(ctx, args), extra),
    },
    {
      name: 'desktop_launch',
      description: 'Open an installed app (or attach to it if it is running). Not a terminal.',
      schema: launchArgs,
      run: (args, extra) => respond(desktopLaunch(ctx, args), extra),
    },
    {
      name: 'desktop_snapshot',
      description:
        "Accessibility tree of an app's window with refs (@<snapshot>:eN) for desktop_act. A new snapshot replaces the previous one's refs.",
      schema: snapshotArgs,
      run: (args, extra) => respond(desktopSnapshot(ctx, args), extra),
    },
    {
      name: 'desktop_act',
      description:
        'One action on an element by ref: click, right_click, double_click, fill, type, clear, select, toggle, check, uncheck, expand, collapse, focus, scroll_to; or press a key combo. headed: true uses the user’s real mouse and keyboard (only when allowed, after the headless action failed or had no effect).',
      schema: actArgs,
      run: (args, extra) => respond(desktopAct(ctx, args), extra),
    },
    {
      name: 'desktop_wait',
      description: 'Wait for text or a window to appear, or a fixed pause.',
      schema: waitArgs,
      run: (args, extra) => respond(desktopWait(ctx, args), extra),
    },
    {
      name: 'desktop_screenshot',
      description:
        "A picture to show the user (saved where funny previews it) or to see what the accessibility tree does not tell. With app: only that app's window, even when covered; the first time, the user picks the window in the desktop's dialog. With windowId (from desktop_list_windows): that one window, for an app with several windows open. Without app: the whole screen as it looks. It costs many tokens: take it when it matters, not after every action.",
      schema: screenshotArgs,
      run: (args, extra) => respond(desktopScreenshot(ctx, args), extra),
    },
  ];
}

/** The `funny_desktop` server as served to every agent (`agent-mcp-http.ts`). */
export const DESKTOP_MCP_SERVER: AgentMcpServerSpec = {
  name: DESKTOP_MCP_SERVER_NAME,
  instructions: () => DESKTOP_INSTRUCTIONS,
  tools: desktopToolDefinitions,
};
