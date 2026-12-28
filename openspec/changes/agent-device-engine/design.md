# Design

## Context

See proposal.md for the motivation. What shapes the approach:

- Every device tool resolves its target with `resolveTargetSerial` (`device-tools.ts`), which is the reservation check. All of them run `adb`.
- `agent-device` 0.22.18 works through a daemon. `ensureDaemon({ stateDir })` starts it, and a client attaches to the daemon of its `stateDir`.
- Checked on 2026-12-28: under Bun, with no Node on the `PATH`, the daemon starts with the same `bun` executable and lists the devices (about 0.4 s to start).
- Its daemon refuses a state directory that others can write to. Its device claims go to `AGENT_DEVICE_HOME`, even when a state directory is given.
- It installs a small helper app on the device (`com.callstack.agentdevice.snapshothelper`). Android lets one process at a time hold UI Automation, so `uiautomator dump`, which `device_snapshot` uses, can fail while the helper runs.
- It has its own sessions and claims, and knows nothing of funny's reservations.

## Goals / Non-Goals

**Goals:** one place in funny that knows `agent-device`; no way around a reservation; nothing left on a user's phone.

**Non-Goals:** replacing the `adb` tools that work; the Device panel's live video and touch, which stay on funny's own stream; the engine starting or stopping emulators, or connecting phones.

## Decisions

### D1. An engine under our tools, not its MCP server

`agent-device mcp` would be quicker to add, but it lets an agent open any device, another thread's included, and boot emulators outside the queue. The agent would also have two overlapping sets of tools. So one module, `device-engine.ts`, wraps the client behind a small interface (`gesture`, `memory`, `frames`, `snapshot`, `endSession`), and it is the only file that imports the package. Tests give the tools a fake engine through `DeviceAdbDeps`.

### D2. The serial comes from the reservation, on every call

A tool calls `resolveTargetSerial` first and passes that exact serial to the engine. The engine's own allowlist (`AGENT_DEVICE_ANDROID_DEVICE_ALLOWLIST`) is read when the daemon starts, so it cannot follow reservations that change; it is not used as a guard.

### D3. One daemon per runner, started on first use

The state directory and `AGENT_DEVICE_HOME` are private folders (0700) under funny's data directory, so an isolated instance has its own daemon and the user's own `agent-device`, if any, is not touched. The daemon gets a built environment (`PATH`, `HOME`, the Android SDK variables, the two folders, no update notices), never the runner's: it needs no funny secret. It exits by itself when idle, and the runner stops the one it started when it shuts down.

The in-process alternative was removed upstream in 0.22. Running the CLI for each call would work, but starts a process each time and parses text.

### D4. A session belongs to a reservation

The session's name is made from the thread and the device. It opens on the first engine call and closes when the reservation ends, for any reason (`device_stop`, idle, thread gone, released in the panel). This hooks into the one place where reservations end (`device-lease-emulators.ts`), before an emulator is stopped. The session attaches to a device that is already running, so closing it never stops an emulator. A failed close is logged and does not hold the reservation back.

If the runner restarts, the sessions left in the daemon are compared with the reservation book and the ones without a reservation are closed.

### D5. The helper app on a real phone

An emulator of an agent keeps nothing, so nothing is done there. On a phone, funny records whether the helper was installed before the session. If it was not, it is uninstalled when the session closes. The result of the first call that installs it says so. If the phone's maker blocks the install or asks the user, the tool answers with that instruction. The engine's test keyboard is always off.

### D6. `device_snapshot` while a session is open

While a session is open on the device, `device_snapshot` reads the screen through the engine, which already holds UI Automation. Otherwise it uses `uiautomator dump`, as today. Both are turned into the same tree and `@eN` references, so the agent sees no difference. The alternative, closing the session after each gesture, would reinstall and restart the helper all the time.

### D7. Frame figures that do not mislead

In the trial, Android counted about 56 frames per second for a WebView game that itself drew 16. The figures count the app's window, not the page's drawing. So `device_performance` always names what was measured, and when the app shows a WebView it adds that the game's own frame rate may be lower and must be read inside the page. Memory was coherent and carries no warning.

### D8. Packaging

An exact version in `optionalDependencies` of `packages/runtime`, since the client and daemon must match and the package is still at 0.x. The two binary build scripts leave it out. A missing package gives the error `engine-unavailable` with what to install, and only for the new tools.

## Risks / Trade-offs

- [Upstream supports Node, not Bun] → The tests include one that starts the real daemon under Bun, so an upgrade that breaks it fails before landing.
- [0.x releases change the API] → Exact version, one file that imports it.
- [The engine's gesture fails on some phones] → The tool reports the engine's error; the one-finger `adb` actions do not depend on it.
- [A runner killed by force leaves the helper on the phone] → The restart check of D4 also removes it when the phone is next connected; until then a 58 KB app with no icon stays there.
- [A second tool takes UI Automation, for example the user's own test runner] → The tool names the conflict and does not retry in a loop.

## Migration Plan

Runner deploy only. To go back, remove the dependency: the new tools then answer `engine-unavailable` and the others work as before.
