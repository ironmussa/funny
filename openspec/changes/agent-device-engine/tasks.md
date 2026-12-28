# Tasks

## 1. Engine

- [ ] 1.1 Add `agent-device` as an exact optional dependency of `packages/runtime` and leave it out of the two binary builds; verify `bun install --frozen-lockfile` and `bun run build`
- [ ] 1.2 Write `device-engine.ts` (daemon on first use, private folders, built environment, typed errors as `ResultAsync`); verify with unit tests for the environment (no funny variable reaches it) and for `engine-unavailable`
- [ ] 1.3 Add a test that starts the real daemon under Bun and stops it, skipped when the package is missing; verify it passes and leaves no process
- [ ] 1.4 On an emulator reserved for this work, confirm that a pinch, then `uiautomator dump`, conflicts as D6 assumes, and that closing the session keeps the emulator running; write the result in design.md

## 2. Sessions and reservations

- [ ] 2.1 Open a session per reservation and close it wherever a reservation ends, before an emulator stops; verify with tests for `device_stop`, idle, thread gone and release from the panel
- [ ] 2.2 Remove the helper from a phone when the session closes, unless it was there before, and when an unplugged phone returns; verify with tests for the three cases
- [ ] 2.3 Close sessions without a reservation after a runner restart, and stop the daemon at shutdown; verify with tests

## 3. Gestures

- [ ] 3.1 Add `pinch`, `rotate` and `two_finger_pan` to `device_act` with validated values; verify with tests that a refused reservation never reaches the engine
- [ ] 3.2 Read `device_snapshot` through the engine while a session is open, with the same tree and references; verify with a test on both sources
- [ ] 3.3 Update the instructions of the MCP server and `openwiki`; verify the tool definitions test

## 4. Performance

- [ ] 4.1 Add `device_performance` (memory and frames, WebView notice, app not running); verify with tests for each answer
- [ ] 4.2 Count engine calls by operation and outcome in telemetry, and document the tool in `openwiki`; verify the signal arrives in Abbacchio

## 5. Real check

- [ ] 5.1 On an isolated instance, have a thread pinch and measure a game on an emulator; verify by screenshot
- [ ] 5.2 The same on a real phone, with the user's permission; verify that its package list and keyboard are the same before and after
