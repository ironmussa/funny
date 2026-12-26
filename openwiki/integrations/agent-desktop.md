# Agent desktop (`funny_desktop`)

Agents can operate the desktop apps of the user's own computer (the runner) through
[agent-desktop](https://github.com/vercel-labs/agent-desktop). It reads each app's
accessibility tree (AT-SPI on Linux, AX on macOS, UI Automation on Windows) and acts on
elements by ref: no screenshots needed, the mouse does not move and the window does not
need focus. Linux (GNOME, X11 and Wayland) is the platform tested so far.

## Turning it on

- The CLI comes with funny: `agent-desktop` is an optional dependency of `packages/runtime`
  (pinned to the version the schemas are tested with) and is in the root `trustedDependencies`,
  so `bun install` runs its postinstall. That list replaces bun's default allowlist, so it also
  names the packages bun trusted by default (`@bufbuild/buf`, `esbuild`, `lefthook`, `node-pty`).
  The runner looks for the binary in this order (`findBinary` in `desktop-cli.ts`):
  `FUNNY_AGENT_DESKTOP_BIN`, then the installed package's native
  `bin/agent-desktop-<platform>-<arch>` (`.exe` on Windows; never its Node launcher), then
  `agent-desktop` on `PATH` (e.g. `bun add -g --trust agent-desktop`). On Windows the native
  `.exe` is used, never a package manager's `.cmd` shim.
- Run the runner inside the user's graphical session (Linux needs `DISPLAY` /
  `WAYLAND_DISPLAY`, `DBUS_SESSION_BUS_ADDRESS` and the AT-SPI bus).
- Each user turns it on for their own agents in **Preferences › General › Let agents use my
  desktop** (`user_profiles.desktop_tools_enabled`, off by default). The runner reads the thread
  owner's profile at every agent start (`withDesktopMcpServer` in
  `runtime/services/agent-startup/agent-profile.ts`), so it applies to the next start without a
  restart. Beside the switch, `GET /api/desktop/availability` (`runtime/routes/desktop.ts`,
  `desktop-availability.ts`) says whether the runner can offer the tools and why not:
  `not-installed`, `no-graphical-session` or `no-accessibility`.
- The server is added only when all hold: the owner's switch is on, the runner can offer it
  (binary found, graphical session), and `canUseDesktop` (`runtime/services/thread-context.ts`)
  allows the thread: never read-only roles, automations or factory runs, nor a sandbox without a
  desktop of its own.
- Known gap: a steer sharee's follow-up starts the owner's agent with the owner's tools, desktop
  included (the runtime does not yet know at agent start who sent the message).

## Code

`packages/runtime/src/services/desktop-automation/`:

| File                      | Role                                                                                                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `desktop-availability.ts` | Whether the runner can offer the tools (binary, graphical session, `status`).                                                                                                                                |
| `desktop-cli.ts`          | Finds the binary, runs one command, parses its envelope, maps error codes. Never passes `--force`; `--headed` only for a call the user allowed (see below).                                                  |
| `desktop-schemas.ts`      | zod schemas of the CLI output funny reads.                                                                                                                                                                   |
| `desktop-tree.ts`         | Snapshot tree → compact text with `[ref=@<snapshot>:eN]`, plus ref labels.                                                                                                                                   |
| `desktop-tools.ts`        | The tools, the per-user lock (one thread holds the desktop for 2 min), the panel events.                                                                                                                     |
| `desktop-mcp-server.ts`   | The MCP spec served by `agent-mcp-http.ts` at `/mcp/funny_desktop`.                                                                                                                                          |
| `desktop-window-shot.ts`  | `desktop_screenshot` with `app` on Linux/macOS: one still of that app's window through the stream's capture helper. On Windows the tool calls `agent-desktop screenshot --app` instead (`desktop-tools.ts`). |

In a sandbox of the `desktop` variant the same tools operate the sandbox's own virtual display, without the Preferences and with headed actions on (`sandbox-desktop.ts`, see [Sandbox variants](../operations/deployment-and-auth.md#sandbox-variants)). A `windows` sandbox does the same on its signed-in desktop, without the live view: the panel shows the capture that follows each action.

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
a refusal or timeout turns captures off until the runner restarts. Each user turns the
captures off in **Preferences › General › Show my screen in the desktop panel**
(`desktopFramesEnabled`, on by default, read at each agent start); `desktop_screenshot`, which
the agent asks for, still works.

The panel's activity list shows, beside the agent's actions and newest first, each capture
taken after an action ("Screen captured", or why it was not), and the live view starting
(with its source) and stopping (with why). The captures belong to the thread; the live view
is one per user, so its starts and stops show in every thread's list
(`streamNotes` in `stores/desktop-panel-store.ts`, kept while the page lives).

## The agent's cursor on the user's screen

The agent acts through the accessibility tree, so on its own the screen changes without
a pointer or a hint of what is happening. agent-desktop's **cursor overlay** fills that
gap on the user's own screen: the agent's cursor, a ripple and an outline on the element
it acts on, and a label with the action (`click button "7"`). It is presentation only:
it sends no input, takes no focus and leaves the user's pointer alone.

- `desktop-overlay.ts` keeps **one agent-desktop session per user**, started on the first
  desktop call and ended when the runner shuts down. Every tool call runs in it
  (`--session`, `RunDesktopOptions.session`), whether or not the overlay is shown, so
  turning the overlay on or off never invalidates a ref. Without a session (the CLI
  refused one) the tools run in the default namespace, as before.
- Before a call that changes the screen (act, press, launch), `run` in `desktop-tools.ts`
  sets the label with `cursor-overlay enable --label` and waits for it; reads keep a
  shown cursor up. After 30 s without desktop calls (`HIDE_AFTER_MS`) the overlay is
  hidden with `cursor-overlay disable`, which stops its renderer and keeps the session.
- Each user turns it off in **Preferences › General › Show the agent's cursor on my screen**
  (`user_profiles.desktop_cursor_enabled`, on by default, read at each agent start as
  `ctx.desktopCursor`).
- Where agent-desktop cannot draw it (Wayland; see below for Windows) the first attempt
  fails or answers `rendered: false`, and the user's overlay stays off until the runner
  restarts. The overlay never fails a tool.
- **Windows:** agent-desktop only starts the overlay's renderer from an image named
  exactly `agent-desktop.exe`, and npm installs `agent-desktop-win32-x64.exe`
  ([vercel-labs/agent-desktop#619](https://github.com/vercel-labs/agent-desktop/issues/619),
  fixed after 1.4.0). `overlayCapableBinary` (`desktop-cli.ts`) therefore runs a copy
  named `agent-desktop.exe` in `<data dir>/bin/agent-desktop/`, refreshed when the
  installed binary's size or modification time changes. Remove it once the pinned
  version has the fix.

## Headed actions (the user's real mouse and keyboard)

Every action is headless by default. Some controls only answer to physical input or need
their window in front (custom dropdowns in Chrome, some menus); agent-desktop refuses
those headless with `POLICY_DENIED`. The user may allow the agent to retry such an action
headed, with their real pointer and keyboard:

- **Preferences › General › Let agents use my mouse and keyboard**
  (`user_profiles.desktop_headed_enabled`, migration 160, **off** by default, read at each
  agent start as `ctx.desktopHeaded`).
- The agent asks per action: `desktop_act { …, headed: true }`. Without the user's
  permission the call is refused with `policy-denied` before the CLI runs. With it,
  `runDesktop` adds `--headed` itself (`RunDesktopOptions.headed`); a `--headed` or
  `--force` inside the arguments is still refused, since they can carry the agent's values.
  `--force` is never passed.
- Some controls do not refuse a headless action: it answers `ok` and changes nothing
  (Cloudflare's token form dropdowns in Chrome). So both a headless `policy-denied` and
  every successful headless action's result say whether headed may be tried if it had no
  effect. The server's instructions tell the agent never to start headed, to retry headed
  only after the headless action failed or a fresh snapshot shows no effect, to tell the
  user before taking their mouse, and to prefer `funny_browser` for web pages.
- The panel's activity and the overlay label end with "(using your mouse)".

## Captures the agent shows

`desktop_screenshot` saves the picture in the user's assets dir and answers it with the
markdown line that puts it in the thread. With `app` it captures only that app's window, even
when other windows cover it (`desktop-window-shot.ts`): `agent-desktop screenshot` sees only
the screen as it looks, so it runs the live stream's helper in window mode for a moment, keeps
its second JPEG frame (cropped to the window) and stops it. The first capture of an app shows
the desktop's window picker; the portal's restore token, kept per user and app in the stream's
data dir, lets the next captures skip it while the window stays open (`pick: true` asks
again). On X11 the user clicks the window each time. Without `app` it is the whole screen, as
before. The server's instructions ask the agent to capture the app at the moments that matter
(the result, an error, a step that needs the user) and show it, not after every action; the
per-action frames for the panel are unchanged.

On **Windows** there is no streaming capture helper, but agent-desktop's own `screenshot --app`
already copies the window's surface there — it comes out even when another window covers it,
without raising the window or moving the pointer — so `desktop_screenshot` with `app` just calls
`agent-desktop screenshot --app <app> <path>` (in `appShot`, `desktop-tools.ts`) and keeps the PNG
it writes, at native resolution. There is no window picker and no restore token on Windows, and the
live screen stream (below) stays Linux-only. (The `screenshot --app` path is not used on Wayland,
where an app cannot read another app's window and the portal helper is needed instead.)

## The Desktop tab

The Desktop panel is a tool of the right workbench (openspec `unified-tool-workbench`): a
`tool:desktop` tab with a close button, which can be dragged, split beside another tool,
floated or popped out, like every tool tab. It opens from the workbench's launcher (`+`), from
the thread row's monitor icon and on the first desktop action of the open thread's agent, all
through `openTool('desktop')` (`components/workbench/workbench-controller.ts`); it is open while
its tab exists, and each composed view remembers it with its other tools. Closing it stops the
live stream.

## Threads that used the desktop

The sidebar marks a thread whose agent used the desktop with a monitor icon, beside the
browser icon (`DesktopInUseIcon` in `components/sidebar/ThreadItemRows.tsx`); clicking it opens
the Desktop panel. It works like the browser mark: the runner keeps the user's threads that
used the desktop since it started (`desktopThreadsOf` in `desktop-tools.ts`,
`GET /api/desktop/threads`), the client asks on every connect (`loadDesktopThreads`), and a
`desktop-session:action` event adds a thread meanwhile (`usedBy` in
`stores/desktop-panel-store.ts`). A deleted thread loses its mark. Unlike a browser, the
desktop has nothing to close, so the mark stays until the thread is deleted or the runner
restarts; it does not say which thread holds the desktop at this moment.

## Live stream of the screen

When the user turned on both desktop preferences, the Desktop panel can show the user's whole
screen live, but it opens with the live view **off**: the panel shows the capture after the
agent's last action, and the user starts the live view with its **Start** button (**Stop**
ends it). The agent acts
through the accessibility tree, without moving the pointer or raising the window, so the
screen changes in steps (one per action) and the app may not even be in view; a continuous
video of the whole screen costs CPU and sends everything else on the screen for little gain.
The live view is for watching something that moves by itself. It replaces the per-action
captures while it runs, and stops when the user stops it or the panel closes.

The live view shows the **whole screen** or **one window** (the selector beside Start, kept
while the page is open, `streamSource` in `stores/desktop-panel-store.ts`). With one window,
on Wayland the portal asks for `types: 2` and GNOME's dialog lists the windows to pick; its
restore token is kept apart from the screen's (`<user>.window.token`), so the next start
shows the same window without asking while it is open. On X11 the helper runs `xwininfo`
(x11-utils), which waits for the user to click the window, and captures it with
`ximagesrc xid=`. While one window streams, **Choose another window** restarts the stream
with that token forgotten (`pick: true`), so the desktop asks again. GNOME sends a window as a buffer the size of the monitor with the window inside and no crop
metadata (GStreamer 1.24), so the helper measures the window's opaque pixels (the buffer's
fourth byte is alpha: the shadow is translucent, the rest transparent) on the first frame and
every 2 s, and cuts the window out with `videocrop`. A window keeps the size
it had when the stream started (a resized window is scaled in, with borders), and closing it
ends the stream. Switching between the screen and a window restarts the stream.

The stream is **H.264 video** (at the default quality, Auto: up to 1280 px wide, 5 fps, a
keyframe every 2 s, constant quality under a 2.5 Mbit/s ceiling; measured at 15 fps on a mostly
still 1280×800 desktop: about 90 KB/s). It falls back to **JPEG frames** (960 px, 4 fps; about
1.4 MB/s at 8 fps on the same desktop)
when the runner's GStreamer has no `x264enc`, or when the panel's browser has no WebCodecs
(`VideoDecoder`): the panel says so on every start (`video: false`), and a running video
stream then restarts as JPEG and stays JPEG.

**Picture quality.** The panel's quality menu (Auto, High, Data saver; the same menu and store as
the Browser and Device panels, `components/StreamQualityMenu.tsx`, `stores/stream-quality-store.ts`)
sends its level with every start. The runner reads what a level means from the one table of all
three streams, `runtime/services/stream-profiles.ts` (High: up to 1920 px, 30 fps, 8 Mbit/s, for a
person working on the desktop from elsewhere; Data saver: 960 px, 3 fps, 0.8 Mbit/s), and a running
stream restarts when the level changes.

- **Runner** (`services/desktop-automation/desktop-stream.ts`): one stream per user, started
  and renewed by the panel (`POST /api/desktop/stream`, every 15 s); a stream nobody renewed for
  45 s stops, so a closed tab never leaves the screen streaming. The capture is a Python +
  GStreamer helper (`desktop-stream-helper.ts`, written owner-only to
  `<data dir>/desktop-stream/`): on Wayland the ScreenCast portal (`pipewiresrc`), on X11
  `ximagesrc`. GNOME asks for consent the first time; the portal's restore token is kept in
  `<data dir>/desktop-stream/<user>.token` (0600), so later starts do not ask. The helper
  writes each frame with a 16-byte header (length, width, height, kind: JPEG, H.264 keyframe
  or H.264 delta frame); a video frame is one Annex B access unit, constrained baseline, no
  B-frames. Needs python3 with PyGObject and GStreamer's `pipewiresrc` / `ximagesrc`,
  `jpegenc`, `videoscale` (shipped with GNOME); `x264enc` (`gstreamer1.0-plugins-ugly`) for
  video. Linux only for now.
- **Server** (`services/desktop-stream-frames.ts`): a video frame goes on to the runner's
  user inline in the `desktop-session:stream` event (frames over 1 MB are dropped), because
  the decoder needs every frame in order. A JPEG frame becomes a 30-second resource of the
  runner's user in the browser panel's store, and the browser gets only its URL
  (`/api/browser-v1/resources/<id>`, which has its own rate limit).
- **Client** (`hooks/use-desktop-stream.ts`): the live view starts off each time the panel
  mounts; Start starts it, Stop or closing the panel stops the capture on the runner. Every
  start and renewal sends the source (`POST /api/desktop/stream { source, pick }`); the
  runner restarts its stream when the source changes or `pick` is set.
  - Video (`lib/realtime/stream-video.ts`, shared with the Device panel): WebCodecs decodes each frame and draws
    it on the panel's canvas. The codec string comes from the keyframe's parameter set.
    Decoding starts at a keyframe; after a gap in `seq`, a decoder error or a decoder more
    than 30 frames behind, frames are dropped until the next keyframe. There is no request
    for a keyframe: the two-second interval is the longest wait.
  - JPEG (`lib/realtime/desktop-stream-frames.ts`): one fetch at a time, a newer reference
    skips the ones in between.

- An action can answer `ok` and do nothing (GTK4 drops a click within ~250 ms of the previous
  one); the tools wait 350 ms after each action and tell the agent to verify.
- Wayland: no double click, hover, drag or window focus; key presses need GNOME's Mutter.
- Electron and Chromium apps may expose no content until accessibility is on (GNOME
  `toolkit-accessibility`, Chrome `--force-renderer-accessibility`).
