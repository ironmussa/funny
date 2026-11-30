# Agent desktop (`funny_desktop`)

Agents can operate the desktop apps of the user's own computer (the runner) through
[agent-desktop](https://github.com/vercel-labs/agent-desktop). It reads each app's
accessibility tree (AT-SPI on Linux, AX on macOS, UI Automation on Windows) and acts on
elements by ref: no screenshots needed, the mouse does not move and the window does not
need focus. Linux (GNOME, X11 and Wayland) is the platform tested so far.

## Turning it on

- Install the CLI on the runner: `npm install -g agent-desktop` (or set
  `FUNNY_AGENT_DESKTOP_BIN`). On Windows the native `.exe` is used, never npm's `.cmd` shim.
- Start the runner with `FUNNY_DESKTOP_TOOLS=1`, inside the user's graphical session
  (Linux needs `DISPLAY` / `WAYLAND_DISPLAY`, `DBUS_SESSION_BUS_ADDRESS` and the AT-SPI bus).
- Only threads allowed by `canUseDesktop` (`runtime/services/thread-context.ts`) get the
  server: never read-only roles, sandboxes, automations or factory runs.

## Code

`packages/runtime/src/services/desktop-automation/`:

| File                    | Role                                                                                                             |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `desktop-cli.ts`        | Finds the binary, runs one command, parses its envelope, maps error codes. Never passes `--force` or `--headed`. |
| `desktop-schemas.ts`    | zod schemas of the CLI output funny reads.                                                                       |
| `desktop-tree.ts`       | Snapshot tree → compact text with `[ref=@<snapshot>:eN]`, plus ref labels.                                       |
| `desktop-tools.ts`      | The tools, the per-user lock (one thread holds the desktop for 2 min), the panel events.                         |
| `desktop-mcp-server.ts` | The MCP spec served by `agent-mcp-http.ts` at `/mcp/funny_desktop`.                                              |

Tools (`mcp__funny_desktop__*`): `desktop_status`, `desktop_list_apps`, `desktop_list_windows`,
`desktop_launch`, `desktop_snapshot`, `desktop_act` (click, fill, type, select, toggle, …, press),
`desktop_wait`, `desktop_screenshot`. A ref must come from the thread's latest snapshot
(`stale-ref` otherwise). `funny_desktop` is in `PERMISSION_GATED_MCP_SERVERS`, so Claude's calls
follow the thread's permission mode.

## What the user sees

Every call emits `desktop-session:action` and, after a call that may change the screen,
`desktop-session:frame` (a capture saved in the user's assets dir, last 3 kept per thread).
Both are user-scoped events relayed only to the runner owner (`isRunnerUserEventType`). The
client keeps them in `stores/desktop-panel-store.ts` and shows them in the **Desktop** right
panel (`components/DesktopPane.tsx`, dock id `desktop`), which opens by itself the first time
the open thread's agent acts. On Wayland the first capture shows the desktop's consent dialog;
a refusal or timeout turns captures off until the runner restarts. `FUNNY_DESKTOP_FRAMES=0`
turns them off.

## Known limits (Linux)

- An action can answer `ok` and do nothing (GTK4 drops a click within ~250 ms of the previous
  one); the tools wait 350 ms after each action and tell the agent to verify.
- Wayland: no double click, hover, drag or window focus; key presses need GNOME's Mutter.
- Electron and Chromium apps may expose no content until accessibility is on (GNOME
  `toolkit-accessibility`, Chrome `--force-renderer-accessibility`).
