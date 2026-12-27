# Design

## Context

See proposal.md for the motivation. What shapes the approach:

- `device-tools.ts` keeps a serial per thread in memory. It remembers the thread's choice; it stops nobody else. With one device online, every thread resolves to it.
- `deviceStart` always spawns. For an AVD that is already running the new process exits, no new serial appears, and the agent waits for the whole timeout to read `boot-timeout`.
- The emulator is spawned detached with its output ignored, so it outlives the runner and leaves no reason when it dies.
- Agents also run `adb` and `emulator` from Bash and `funny_run_command`. funny does not see those calls.
- The runner has no database. It keeps its own process records in files under the data directory (`job-files.ts`), and wakes a thread with `sendMessage`, which starts an idle agent or queues behind a running one (`agent-watcher-manager.ts`).
- `emulator -help-read-only`: "allow running multiple instances of emulators on the same AVD, but cannot save snapshot". Console ports are even, 5554 to 5584.

## Goals / Non-Goals

**Goals:**

- One place on the runner decides who may use a device.
- A waiting thread costs no tokens and is not forgotten when the runner restarts.

**Non-Goals:**

- Blocking `adb` typed in a shell. The instructions tell the agent to pass the serial it was given; nothing enforces it.
- Choosing the limit from free memory. The user sets it.
- Queuing Gradle or other heavy builds. `funny_run_checks` has a queue for that.
- Sharing an emulator across runners, or changing the sandbox's Android.

## Decisions

### D1. A reservation module on the runner, kept in a file

`device-automation/device-leases.ts` (the entry; `device-lease-*.ts` hold its book, line, boots and file) owns two lists: reservations (`threadId`, `serial`, `avd`, `origin`, `pid`, `state`, times) and waiters (`threadId`, `avd`, start options, `since`). They are written atomically to `<data dir>/device-leases.json`. At startup the runner compares them with `adb devices` and each emulator's AVD name: it keeps the reservations whose emulator still runs, drops the others, and serves the line.

_Alternatives:_ memory only, as `commandQueues` does: a restart would leave waiting threads asleep for good. A server table: the devices, the processes and the decision are all the runner's, so it would add a round trip and a second copy of the truth.

`commandQueues` is not reused: its place is a promise held by a running call, and here the holder is a thread that ends its turn.

### D2. Reservation states in one table

`starting → ready → releasing → (removed)`; an emulator that exits removes its reservation from any state. There is no `lost` state: what the thread must be told (it exited, the user released it) is a notice kept beside the lists and given once, so the place is free at once. A pure `nextLeaseState(state, event)` decides, following `docs/architecture/state-machines.md`. Every change goes through one serialized step in the module, so two `device_start` calls cannot take the same place.

### D3. Waiting ends the turn; funny wakes the thread

When no place is free, `device_start` returns "queued, 2nd in line; end your turn, you will be woken". When a place frees, funny starts the emulator, waits for it to boot, and only then sends the wake with the serial. If the boot fails, the wake says so and the place goes to the next in line.

_Alternative:_ hold the tool call open. The MCP connection closes after 120 idle seconds and a wait can last an hour; it would also keep the thread busy, unable to read messages.

A second `device_start` from a waiting thread answers its current place. From a thread that already holds an emulator, it answers that emulator.

### D4. Agents' emulators are read-only instances

funny starts them with `-read-only` and a console port it picked (`-port`), so the serial is known before the boot. Several can share an AVD, and each starts from the AVD as the user left it. A handover stops the emulator and starts a new one rather than passing it on: threads of one project install the same application id, so a used emulator carries another build's data. It costs one boot, about 30 seconds on the AVD where this was seen.

An emulator the user starts from the Device panel stays writable, as now. If it holds the AVD and is free, `device_start` reserves that one instead of starting another. The emulator refuses a read-only instance beside a writable one, whatever the limit, so while another thread holds the user's emulator a thread that wants that AVD waits for it. The reverse is refused too: the user's Start of an AVD agents run copies of answers which thread has it.

Checked with emulator 37.1.11 (task 1.1): two `-read-only -no-window -gpu host` instances of one AVD, started at the same moment, booted in 15 seconds each, and a setting written in one was not in the other. Each used about its `hw.ramSize` plus 100 MB (2.1 GB with 2 GB; the 4 GB AVD of the recorded session uses 4 GB). Beside a writable one, or a writable one beside them, the new process exits with "Another emulator instance is running". An AVD that never booted must boot once before two copies start together: both try to create its disks and one fails.

### D5. What counts towards the limit

Every emulator online or starting counts, whoever started it, since the limit protects the machine's memory. The user's own Start in the panel is never refused. Lowering the limit stops nothing; new starts wait until the count is below it. Physical phones do not count, but are reserved like the rest: the first thread to use a free phone holds it.

### D6. When a reservation ends

| Situation                                              | Result                                                             |
| ------------------------------------------------------ | ------------------------------------------------------------------ |
| `device_stop`                                          | Ends at once                                                       |
| Thread archived or deleted                             | Ends at the next scan, every 15 seconds                            |
| Thread working (turn running, or a command holding it) | Kept, however long                                                 |
| Turn over, someone waiting                             | Ends after 2 minutes                                               |
| Turn over, nobody waiting                              | Ends after 15 minutes; a panel showing the device resets the clock |
| Released by the user in the panel                      | Ends at once; the thread's next device call says so                |

Ending a reservation stops the emulator only when funny started it for an agent. A user's emulator or a phone is just freed.

The server does not tell the runner that a thread was archived or deleted, so the scan reads each thread's stored state. A thread that waits for the user's answer is not working: with a line behind it, it loses its emulator after 2 minutes like any other.

A working thread is never cut off for inactivity, because its `adb` calls from Bash are invisible and would look like idleness. The user's Release covers an agent that hangs.

### D7. The setting is the user's, applied per runner

`deviceMaxEmulators` on the profile, beside the desktop preferences (`user_profiles`, default 1). The runner reads it at each decision (at most every 10 seconds, since an open panel asks every 3), and serves the line again when it changes or, at the latest, at its next scan. When it cannot be read, the last value known is used, else 1.

_Alternatives:_ `.funny.json`, like `setup.queues`: that is per project, and the emulators of all projects share one machine. Per runner: more exact for a user with two machines, but no other setting works that way, and it can be added later as an override.

### D8. The panel bypasses reservations

The Device panel acts as the user (`panel:<userId>`), who may always look at and touch any device. `GET /api/device/status` gains the reservations, the line and the limit; a runner event tells the panel to read it again. The panel's Stop on a held emulator is a release, so its thread is told the user did it and not that it crashed.

The agent's `device_start` loses `wipeData`: its instances already start clean, and wiping would erase the AVD the user prepared.

### D9. Rendering and exit reason

With no window and a render device present, the emulator starts with `-gpu host`; otherwise with the AVD's own setting. In the recorded session `-gpu swiftshader_indirect` crashed twice when the game opened (once seen as a segmentation fault), and `-gpu host` ran it through. The emulator's output goes to a file in the data directory, and the notice of an emulator that exited carries its last lines.

## Risks / Trade-offs

- [An agent uses `adb` from Bash on another thread's emulator] → The instructions and every `device_start` answer name the serial to use. Not enforced.
- [An agent starts an emulator from Bash, past the limit] → It counts towards the limit once `adb` lists it, and the instructions say to use `device_start`.
- [State does not survive between emulators] → Said in the tool's description. The user can prepare the AVD from the panel, and every instance starts from it.
- [Two emulators exhaust the memory] → Default 1; the setting's text says each uses several GB.
- [A long build keeps an unused emulator] → The instructions say to call `device_start` when the APK is ready, not before.
- [A wake arrives while the user has moved the thread on] → The reservation ends after 2 minutes if someone waits.

## Migration Plan

One additive column with a default. An older runner ignores it and works as today; a new runner on an older server gets no value and uses 1. Rolling back the runner leaves an unused file and, at most, emulators to stop by hand. The runner must restart to take the change.
