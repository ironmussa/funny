# device-emulator-queue Specification

## Purpose

Decides which thread may use which Android device on a runner, how threads wait for an emulator, how many emulators run at once, and when a thread's reservation ends.

## Requirements

### Requirement: A device is used by one thread at a time

On a runner that is not a sandbox, an agent's device tools SHALL act only on a device its thread has reserved. Using a free device SHALL reserve it. A call on a device another thread holds MUST change nothing and MUST name the thread that holds it. The user's own actions in the Device panel SHALL NOT need a reservation.

#### Scenario: Another thread's emulator

- **WHEN** thread B's agent installs an APK on an emulator thread A holds
- **THEN** nothing is installed
- **AND** the answer names thread A and tells the agent to call `device_start`

#### Scenario: A free phone

- **WHEN** the only online device is a phone nobody holds and an agent takes a screenshot
- **THEN** the screenshot is taken and the phone is reserved for that thread

#### Scenario: The user looks at a reserved device

- **WHEN** the user taps in the Device panel on an emulator a thread holds
- **THEN** the tap reaches the emulator

### Requirement: Starting an emulator reserves it or joins the line

`device_start` SHALL reserve an emulator when a place is free. Otherwise it SHALL return without waiting, with the thread's place in line. Places SHALL be given in order of arrival. A thread SHALL have at most one emulator and one place in line.

#### Scenario: Free place

- **WHEN** an agent calls `device_start` and fewer emulators run than the limit
- **THEN** the emulator boots and the answer gives its serial

#### Scenario: Every place taken

- **WHEN** the limit is 1, thread A holds the emulator and thread B calls `device_start`
- **THEN** B's call returns at once saying it is 1st in line and to end the turn
- **AND** A's emulator is not touched

#### Scenario: Calling twice

- **WHEN** a thread that already holds a running emulator calls `device_start` again
- **THEN** it gets the serial of that emulator and no other is started

### Requirement: A waiting thread is woken when its emulator is ready

When a waiting thread gets a place, the system SHALL start its emulator, wait for it to boot, and then wake the thread with the serial. If the emulator does not boot, the system SHALL wake the thread with the reason and give the place to the next in line. The line and the reservations MUST survive a restart of the runner.

#### Scenario: Handover

- **WHEN** thread A stops its emulator while thread B is first in line
- **THEN** a new emulator boots without A's apps or data
- **AND** B is woken with its serial

#### Scenario: Runner restarts with a thread waiting

- **WHEN** the runner restarts while A holds a running emulator and B waits
- **THEN** A still holds it and B is still first in line

#### Scenario: Emulator gone during the restart

- **WHEN** the runner starts and the emulator of a reservation no longer runs
- **THEN** the reservation ends and the line is served

#### Scenario: A waiting thread is archived

- **WHEN** a thread in line is archived or deleted
- **THEN** it leaves the line and those behind it move up

### Requirement: The user sets how many emulators run at once

The user SHALL be able to set, from 1 to 8 and with 1 as default, how many emulators run at the same time on their runner. Every running or starting emulator SHALL count, whoever started it; physical devices SHALL NOT. A change SHALL apply without restarting the runner and SHALL NOT stop a running emulator. The limit SHALL NOT prevent the user from starting an emulator in the Device panel. When agents run copies of that same AVD, which the emulator does not allow beside the user's, the start SHALL be refused with the name of a thread that uses one.

#### Scenario: Two threads, one AVD

- **WHEN** the limit is 2, there is one AVD and two threads call `device_start`
- **THEN** each gets its own emulator, with its own serial and its own installed apps

#### Scenario: The user's emulator is taken

- **WHEN** the limit is 2, thread A holds the emulator the user started and thread B asks for the same AVD
- **THEN** B joins the line and gets that emulator when A is done

#### Scenario: Raising the limit

- **WHEN** a thread waits and the user raises the limit from 1 to 2
- **THEN** that thread's emulator starts and the thread is woken

#### Scenario: Lowering the limit

- **WHEN** two emulators run and the user lowers the limit to 1
- **THEN** both keep running and no other starts until fewer than one runs

### Requirement: An agent stops only its own emulator

`device_stop` SHALL stop an emulator that was started for the calling thread. It MUST NOT stop another thread's emulator. For an emulator the user started, or a physical device, it SHALL only end the reservation.

#### Scenario: Another thread's emulator

- **WHEN** thread A calls `device_stop` with the serial of thread B's emulator
- **THEN** the emulator keeps running and the answer names thread B

#### Scenario: An emulator the user started

- **WHEN** a thread holding an emulator the user started calls `device_stop`
- **THEN** the emulator keeps running and is free for another thread

### Requirement: A reservation ends when its thread is done with it

A reservation SHALL last while its thread works, a running command included. After the turn ends it SHALL end within a few minutes when another thread waits, and after a longer idle time when none does. It SHALL end at once when the user releases it, and within half a minute when the thread is archived or deleted. Ending it SHALL stop an emulator started for an agent.

#### Scenario: Forgotten emulator with a thread waiting

- **WHEN** thread A's turn ends without `device_stop` and thread B waits
- **THEN** A's emulator is stopped after the short wait and B gets its own

#### Scenario: Long build

- **WHEN** a thread holding an emulator runs a 20-minute build and another thread waits
- **THEN** the first thread keeps its emulator

#### Scenario: The user releases it

- **WHEN** the user releases thread A's reservation in the Device panel
- **THEN** the next waiting thread is served
- **AND** A's next device call says the user released its emulator

### Requirement: The Device panel shows who uses and who waits

The Device panel SHALL show the thread that holds each device, the threads in line in order, and how many emulators run out of the limit. It SHALL let the user open those threads, release a reservation and take a thread out of the line. A thread taken out SHALL be told.

#### Scenario: A thread waits

- **WHEN** thread A holds the emulator and thread B waits
- **THEN** the panel shows A beside the emulator and B in the line

### Requirement: An emulator that exits says why

When a reserved emulator exits by itself, the thread's next device call SHALL say that it exited, with the last lines of its output, and its place SHALL be free. An emulator started with no window SHALL use the machine's GPU when it has one.

#### Scenario: Crash while opening an app

- **WHEN** the emulator crashes while a thread uses it
- **THEN** the next call reports the exit and its last output, not only that no device is online
