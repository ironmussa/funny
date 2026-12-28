# Design

## Context

See proposal.md for the motivation. What shapes the approach:

- Every device tool resolves its target with `resolveTargetSerial` (`device-tools.ts`), which is the reservation check. All of them run `adb`.
- `agent-device` 0.22.18 works through a daemon. `ensureDaemon({ stateDir })` starts it, and a client attaches to the daemon of its `stateDir`.
- Checked on 2026-12-28: under Bun, with no Node on the `PATH`, the daemon starts with the same `bun` executable and lists the devices (about 0.4 s to start).
- Its daemon refuses a state directory that others can write to. Its device claims go to `~/.agent-device`, whatever the two folders are.
- It installs a small helper app on the device (`com.callstack.agentdevice.snapshothelper`). Android lets one process at a time hold UI Automation, so `uiautomator dump`, which `device_snapshot` uses, and a gesture cannot run at the same moment.
- It has its own sessions and claims, and knows nothing of funny's reservations.

## Goals / Non-Goals

**Goals:** one place in funny that knows `agent-device`; no way around a reservation; nothing left on a user's phone.

**Non-Goals:** replacing the `adb` tools that work; the Device panel's live video and touch, which stay on funny's own stream; the engine starting or stopping emulators, or connecting phones.

## Decisions

### D1. An engine under our tools, not its MCP server

`agent-device mcp` would be quicker to add, but it lets an agent open any device, another thread's included, and boot emulators outside the queue. The agent would also have two overlapping sets of tools. So one module, `device-engine.ts`, wraps the client behind a small interface (`gesture`, `stop`), and it is the only file that imports the package. Tests give the tools a fake engine through `DeviceAdbDeps`.

### D2. The serial comes from the reservation, on every call

A tool calls `resolveTargetSerial` first and passes that exact serial to the engine. The engine's own allowlist (`AGENT_DEVICE_ANDROID_DEVICE_ALLOWLIST`) is read when the daemon starts, so it cannot follow reservations that change; it is not used as a guard.

### D3. One daemon per runner, started on first use

The state folder and `AGENT_DEVICE_HOME` are private folders (0700) in the system's temporary directory, one pair per funny data directory, so an isolated instance has its own daemon. They are not in the data directory: the engine refuses a folder whose parents a group can write to, which `~/.funny-dev` is with umask 002 (found with a real thread). Its device claims always go to `~/.agent-device/device-claims`, shared with the user's own `agent-device`, so the two never act on one device at once.

The daemon gets a built environment (`PATH`, `HOME`, the Android variables, the two folders, no update notices), never the runner's: it needs no funny secret. It leaves by itself after five idle minutes, and the runner stops the one it started when it shuts down.

The in-process alternative was removed upstream in 0.22. Running the CLI for each call would work, but starts a process each time and parses text.

### D4. A session per gesture, opened without an app

Checked on an emulator on 2026-12-28: opening and closing a session costs about 0.1 s of a gesture's 1 s. So each gesture has its own, and nothing outlives a call: there is no session to end with the reservation or to find again after a restart. The session is opened with no app, because closing one that opened an app kills that app.

### D5. The helper app

An emulator started for an agent keeps nothing, so nothing is done there. On a phone, or an emulator of the user, funny asks before a gesture whether the helper is there. If not, it notes the device in the reservation book, and the tool's answer says that a helper is installed. The helper is taken off when the device is connected and nobody holds it: at the end of the reservation, whatever ended it, or when a phone that was unplugged is listed again. The note is in the book's file, so a restart does not lose it. The engine's test keyboard is always off.

### D6. One user of UI Automation at a time

`uiautomator dump` works right after a gesture and the other way round. At the same moment, one of the two crashes. funny makes them wait for each other per device (`device-ui-turn.ts`).

### D7. Performance comes from adb, not from the engine

The engine measures only an app that its session opened, which brings it to the front and kills it at the end. It reads `dumpsys meminfo` and `dumpsys gfxinfo`, which funny can read itself, with nothing installed. So `device_performance` needs no engine.

In the trial, Android counted about 56 frames per second for a WebView game that itself drew 16. The figures count the app's window, not the page's drawing, and the tool says so when the app shows a WebView. A native game that draws on its own surface counts no frames, which is said too.

### D8. Packaging

An exact version in `optionalDependencies` of `packages/runtime`, since the client and daemon must match and the package is still at 0.x. The two binary build scripts leave it out. A missing package gives the error `engine-unavailable` with what to install, and only for the gestures.

### D9. The engine reads the screen, `uiautomator` stays behind it

Measured on 2026-12-28 with the same task: `uiautomator dump` takes 2.0 s on an emulator and 2.6 s on a Pixel 10, and fails after 11 s while anything on the screen moves (it then prints an error, writes nothing and exits 0). The engine takes 0.5 s and 1.1 s, moving or not. Its raw view had the same elements at the same points on the three screens compared, so the list an agent reads keeps its format (`device-tree.ts` builds it from either source). The system bars and the keyboard's keys are left out.

`uiautomator` reads when the engine is missing or fails, and the engine is then not asked about that device for a minute (`device-screen-read.ts`). On a phone it reads only when the user keeps the helper app there (D11).

### D10. An action answers with the screen after it

An agent looked again after every action, so `device_act` waits 0.6 s (1 s after a launch) and answers with the screen, whose refs replace the earlier ones. On the emulator every read that began 0.7 s or more after a tap, a back or typed text was already the final screen, coordinates included, and with 0.3 s some were not. One read, since on a phone each takes a second. `screen: false` leaves it out, for games and quick series. Only the engine is asked here: without it the action is as fast as before and its answer says to call `device_snapshot`. The Device panel never asks.

The engine's own `--settle` was tried and not used. It was no faster than a tap and a `uiautomator` dump, and its diff leaves out elements of the new screen whose text was also on the one before.

### D11. On a phone the helper app stays, with one yes

Checked on a Pixel 10 (Android 17) on 2026-12-28. At the install Google Play Protect may open a dialog over the app, and the install waits for it: 17 s in one run, which was over the 15 s a read may take, 5 s in the next, and no dialog in a third. Its install-time scan allowed the app; `com.google.android.odad`, on the phone, logs it as harmful. The file is the one of the npm package. With the app there, 12 of 12 answers of `device_act` were the settled screen, in 1.9 to 3.2 s.

Taking the app off with each reservation would bring that dialog back every time. So a read never installs it on a phone: the engine reads there only when the app is on it, else `uiautomator` does. The Device panel asks once per phone, with what Google may say. A yes installs it, waiting up to 90 s for the user, and it stays; the panel's toolbar takes it off. The answer is kept with the known phones, by hardware serial. Forgetting a phone takes the app off, and removing it on the phone counts as a no. Emulators are read as before.

A gesture still installs it when it is used, and D5 takes it off, unless the user keeps it. The tool instructions and the zoom buttons say that Google may ask.

## Risks / Trade-offs

- [Upstream supports Node, not Bun] → The tests include one that starts the real daemon under Bun, so an upgrade that breaks it fails before landing.
- [0.x releases change the API] → Exact version, one file that imports it.
- [The engine's gesture fails on some phones] → The tool reports the engine's error; the one-finger `adb` actions do not depend on it.
- [A runner killed by force leaves the helper on the phone] → The book remembers it, and it is removed when the phone is next connected; until then a 58 KB app with no icon stays there.
- [A second tool takes UI Automation, for example the user's own test runner] → The tool names the conflict and does not retry in a loop.

## Migration Plan

Runner deploy only. To go back, remove the dependency: the gestures then answer `engine-unavailable` and the rest works as before.
