# Tasks

## 1. Engine

- [x] 1.1 Add `agent-device` as an exact optional dependency of `packages/runtime` and leave it out of the bundle and the two binary builds; verify the install and `bun run build`
- [x] 1.2 Write `device-engine.ts` (daemon on first use, private folders, built environment, typed errors as `ResultAsync`); verify with unit tests for the environment and for `engine-unavailable`
- [x] 1.3 Add a test that starts the real daemon under Bun and stops it; verify it leaves no process
- [x] 1.4 On an emulator, check UI Automation conflicts and what closing a session does; result in design.md (D4, D6, D7)

## 2. What a gesture leaves

- [x] 2.1 Note the devices funny put the helper on, and take it off at the end of a reservation, for an unplugged phone that returns, and after a restart; verify with tests for each case and for a helper that was there before

## 3. Gestures

- [x] 3.1 Add `pinch`, `rotate` and `two_finger_pan` to `device_act` with validated values; verify with tests that a refused reservation never reaches the engine
- [x] 3.2 Make gestures and snapshots wait for each other per device; verify with a test
- [x] 3.3 Update the instructions of the MCP server and `openwiki`; verify the tool definitions test

## 4. Performance

- [x] 4.1 Add `device_performance` (memory and frames, WebView and own-surface notices, app not running); verify with tests for each answer
- [x] 4.2 Count engine calls by operation and outcome in telemetry; verify the signal arrives in Abbacchio

## 5. Real check

- [x] 5.1 On an isolated instance, have a thread pinch, rotate and measure a game on an emulator; verify the answers and that the helper is gone afterwards
- [x] 5.2 The same on a real phone, with the user's permission; verify that its package list and keyboard are the same before and after

## 6. Zoom in the Device panel

- [x] 6.1 Zoom in and out buttons for a phone, over the panel's input route; the helper is taken off five minutes after the last one. Verify with tests of the panel, the route and the helper

## 7. Reading the screen

- [x] 7.1 Never answer with an earlier screen when `uiautomator` wrote none; verify with a test and with a running stopwatch
- [x] 7.2 Compare the engine with `uiautomator`, and `--settle` with a read after the action, on an emulator and a phone; result in design.md (D9, D10)
- [x] 7.3 Read with the engine and fall back to `uiautomator`; verify with tests and with the real tools on an emulator
- [x] 7.4 Answer `device_act` with the screen after the action; verify the same way
- [x] 7.5 The same on a real phone; result in design.md (D11)

## 8. The helper app on a phone

- [x] 8.1 Never install it to read a phone; ask once per phone in the Device panel, keep it with a yes and take it off on request; verify with tests of the reservations, the tools, the route and the panel
- [x] 8.2 Install, read and remove it from the panel on a real phone: on a locked Pixel 10 it was installed in 7 s, read by the engine, and gone after Remove; a later read did not bring it back
