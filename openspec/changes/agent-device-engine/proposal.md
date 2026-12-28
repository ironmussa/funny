# Proposal

## Why

An agent that debugs a game through funny can only tap, swipe with one finger, type and press keys. It cannot pinch or rotate, and it cannot measure memory or frames. Callstack's `agent-device` (MIT) already does both on Android. A trial on a real phone (Pixel 10, Android 17) opened a game, pinched it with two fingers and read its memory. Using it is less work than writing and maintaining our own touch injection.

## What Changes

- `agent-device` becomes an engine **under** the existing `funny_device` tools. No second MCP server is added, and an agent never talks to it directly.
- `device_act` gets two-finger gestures: `pinch`, `rotate`, `two_finger_pan`.
- A new tool, `device_performance`, reports (through `adb`, with nothing installed) an app's memory and frames, and says when the frame figures do not describe the game itself (a WebView app).
- Everything keeps funny's reservations: the engine only ever acts on the device reserved for the thread, and nothing of it outlives a call.
- On a real phone, the helper app the engine installs is announced to the agent and removed when the reservation ends.
- Where the engine is missing, the tools that exist today work as before and only the new ones say they are unavailable.

Out of scope, each a possible later change: video recording to a file, typing accents and emoji (it swaps the phone's keyboard), CPU and system traces, iPhone (it needs a Mac with Xcode; now the change `ios-devices`), and reading a game's own frame counter through the WebView's debugging port.

## Capabilities

### New Capabilities

- `agent-device-engine`: two-finger gestures and performance measurements on the device reserved for a thread, and what the engine behind them may touch and must leave behind.

### Modified Capabilities

None. The reservation rules of `device-emulator-queue` and the connection of `device-connect-phone` (neither archived yet) stay as they are.

## Impact

- **Runtime:** new modules in `services/device-automation/`; `device-tools.ts`, `device-mcp-server.ts` and the end of a reservation change.
- **Dependencies:** `agent-device`, pinned to an exact version, as an optional dependency of `packages/runtime` (7.7 MB unpacked, no dependencies of its own). Left out of the standalone and server binaries, like `agent-desktop`.
- **Client, server, database:** no change.
- **Deploy:** runner only.
