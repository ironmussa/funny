# Proposal

## Why

Funny's browser stack (Playwright over our own headless Chromium, plus the Electron app's tabs behind a CDP relay) gives the agent a page to act on but little feedback about what its actions did: no console, no page errors, no network log, no before/after diff. Vercel's `agent-browser` (Apache-2.0) ships those as commands and manages Chrome itself. The member asked to move the agent's browser onto `agent-browser`, with three ways for the agent to work: the desktop app's embedded browser, a headless browser, and control of the user's desktop (`funny_desktop`, on `agent-desktop`, unchanged). Whatever the mode, the user must see the agent's cursor and actions.

## What Changes

- The runner drives every browser session through `agent-browser`, in one of two modes chosen without the user's input: **embedded** (the desktop app's tab, reached through the app's existing loopback CDP relay) when the desktop app on the runner's machine offers it, **headless** (`agent-browser`'s own Chrome, streamed to the panel) otherwise. Playwright stops being the engine and is deleted at the end of the rollout (`BrowserHost`, the Playwright side of `EmbeddedBrowserHost`, `BrowserHostPool`).
- The desktop app keeps its embedded tabs, its relay and the native view. Controlling the user's desktop apps stays the separate `funny_desktop` tool set.
- **The agent's actions are visible in the page.** The agent's pointer and the effects of its clicks, typing, scrolling and drags are drawn inside the page as an inert overlay, so they show in the embedded tab's native view, in the streamed panel, in screenshots and in recordings.
- The panel's frames and the user's input go through funny's own CDP client (`ChromeSession`) attached to the session's tab, relayed by the runner to the server over the existing `browser.v1` browser-session messages, as today. The browser never reaches the client directly.
- The agent keeps funny's `browser_*` MCP tools (thread binding, ownership, permission mode, shared control are unchanged) and gains feedback tools backed by `agent-browser`: console messages, page errors, network requests, a snapshot or screenshot diff, element highlight, and web vitals. Agents do not get the `agent-browser` CLI or its MCP server directly.
- Headless persistent profiles move to `agent-browser --profile <dir>` under the user's runner directory; ephemeral sessions run without a profile; embedded sessions keep the desktop app's profile. Downloads go to the user's downloads folder.
- `agent-browser` is pinned and installed by the runner (its Chrome for Testing included); `--action-policy` and `--content-boundaries` are applied by the runner where they fit funny's permission model.

## Capabilities

### New Capabilities

- `browser-feedback-tools`: the agent's tools that report what the page did after its actions: console messages, page errors, network requests, diff between two snapshots or screenshots, element highlight and web vitals, bound to the thread's session like the other browser tools.

### Modified Capabilities

- `agent-browser-automation`: one engine (`agent-browser`), two browser modes (embedded, headless) chosen by the runner; the agent's actions drawn inside the page; the agent never reaches `agent-browser` directly.
- `embedded-browser`: the embedded host is driven by `agent-browser` through the relay, with the same tools and rules as headless, the feedback tools included.
- `browser-downloads`: downloads are saved into the user's folder and reported over CDP for both modes.

## Impact

- **Runtime**: `services/browser-engine/*` (the `agent-browser` adapter, install, engine), `services/browser-session/*`, `services/browser-session-manager.ts`, `browser-tools.ts` (through a per-engine `PageDriver`), the feedback tools; `@funny/core/chrome` (`ChromeSession`) keeps the panel's screencast and input and gains page events.
- **Desktop**: the relay may need to allow the CDP methods `agent-browser` uses on a tab; the embedded tabs and the native view stay.
- **Client**: the agent pointer moves from an HTML overlay over the panel into the page; tool cards for the feedback tools.
- **Shared / server**: `browser.v1` browser-session messages keep their shape.
