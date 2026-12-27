# Proposal

## Why

Several threads of one project often need an Android emulator at the same time, and funny does not know who is using which one. On 2026-12-26 five threads of one game shared the only AVD: one thread stopped the emulator while another was building the APK it was about to install there, the message asking it not to do so arrived after the fact, and every thread installed its build over the others' because they share an application id. A machine with enough memory could have run two emulators, but `device_start` cannot start a second instance of an AVD, and nothing limits how many are started.

## What Changes

- An agent's emulator is **reserved for its thread**. `device_start` reserves one, and the other device tools refuse a device another thread holds, naming that thread.
- **A queue.** When every place is taken, `device_start` answers at once with the thread's place in line. The agent ends its turn, and funny wakes the thread when its emulator has booted.
- **A setting for how many emulators run at once** (Settings > General, "Emulators at the same time", 1 to 8, default 1). A change applies without a restart.
- **Several emulators from one AVD.** An emulator started for an agent is an instance that does not write to the AVD, so two threads can use the same AVD, and each starts from a clean copy of it. **BREAKING** for agents: an app installed by one is not there in the next emulator.
- **Release.** A reservation ends with `device_stop`, when the thread is archived or deleted, or some time after its turn ends. An agent can no longer stop an emulator of another thread or one the user started.
- **The Device panel** shows which thread holds each device and who waits, and lets the user release a reservation or take a thread out of the line.
- `device_start` uses the machine's GPU for an emulator with no window when there is one, and says why an emulator exited. In the same session the game crashed the emulator on software rendering.

## Capabilities

### New Capabilities

- `device-emulator-queue`: which thread may use which Android device on a runner, the line for an emulator, the limit on how many run, and how a reservation ends.

### Modified Capabilities

None. The Android of a sandbox (`sandbox-variants`) belongs to one thread already and does not change.

## Impact

- `packages/runtime`: `services/device-automation/` (new reservation module, `device-tools.ts`, `device-adb.ts`, the MCP server's instructions), `routes/device.ts`, thread lifecycle handlers, runner startup.
- `packages/shared`, `packages/server`: one column on the user's profile (both database dialects, one migration), its contract and mapping; the runner event type for the panel.
- `packages/client`: the setting and its index entry, the Device panel.
- Docs: `openwiki/architecture/agent-execution.md`, CLAUDE.md.
- Not included: the ports agents inherit from funny (`PORT`), and per-worktree ports. They are a separate change.
