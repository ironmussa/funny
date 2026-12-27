# Tasks

## 1. Check the emulator's behavior

- [ ] 1.1 With no thread using a device, run two `-read-only` instances of one AVD on chosen ports, one `-read-only` beside a writable one, and one with `-no-window -gpu host`; verify each has its own installed apps, and write the results and memory used in design.md D4 and D9 (change D4 if a read-only instance fails beside a writable one)

## 2. Setting

- [x] 2.1 Add `device_max_emulators` (default 1) to the profile in both dialects, with a migration named by its UTC minute, the contract (integer, 1 to 8) and the mapping in the profile service and port; verify with profile tests for the default, a saved value and a refused 0 and 9
- [x] 2.2 Add "Emulators at the same time" to Settings > General with its settings-index entry and translations; verify with a component test and `fitness:settings-index`

## 3. Reservations and line

- [x] 3.1 Write `nextLeaseState` as one transition table and add it to `docs/architecture/state-machines.md`; verify with a table test of every state and event
- [x] 3.2 Write `device-leases.ts` (reserve, join, leave, release, serve the line, atomic file) with injected clock, adb and file; verify with tests for order, one place per thread, two simultaneous calls for one place, and a changed limit
- [x] 3.3 Reconcile the file with `adb devices` at runner startup; verify with tests for a surviving emulator, a gone one, a reused serial with another AVD, and an unreadable file
- [x] 3.4 End reservations after the turn (2 and 15 minutes), on archive and on delete, never while the thread works or a command holds it; verify with fake-clock tests for each row of the design's D6 table
- [x] 3.5 Record the wait time, line length and reservations ended by reason; verify in the module's tests

## 4. Device tools

- [x] 4.1 Start agents' emulators with `-read-only`, a chosen `-port`, `-gpu host` when there is no window and a render device exists, and output to a file; verify with argument tests
- [x] 4.2 Make `device_start` reserve, reuse a free emulator of that AVD, or join the line, and make the other tools and `device_stop` follow the reservation, leaving sandboxes as they are; verify with tests for every scenario of the spec's first, second and fifth requirements, including one that fails today: thread B stopping A's emulator
- [x] 4.3 Wake the waiting thread through `sendMessage` once its emulator booted, or with the reason it did not; verify with tests for an idle thread, a busy one and a failed boot
- [x] 4.4 Report an emulator that exited with its last output; verify with a test that kills the fake process
- [x] 4.5 Rewrite the MCP server's instructions (start when the APK is ready, always pass the given serial to `adb`, never start an emulator from Bash, end the turn when queued) and document the rules in `openwiki/architecture/agent-execution.md` and CLAUDE.md; verify the instructions name only existing tools

## 5. Device panel

- [x] 5.1 Add reservations, line and limit to `GET /api/device/status`, routes to release and to leave the line, and the change event (listed in `isRunnerUserEventType`); verify with route tests, including that the panel still acts on a reserved device
- [x] 5.2 Show the holder, the line and the count in the panel, with Release and Remove; verify with component tests and a Storybook story in a light and a dark theme

## 6. Integration

- [ ] 6.1 On an isolated instance with a real AVD, run three threads with the limit at 1 and then at 2; verify the order, the wakes, separate installed apps, and that a runner restart loses neither the holder nor the line
- [ ] 6.2 Run `bun run lint`, `bun run typecheck` and the affected suites; verify they pass
