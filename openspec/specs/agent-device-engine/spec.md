# agent-device-engine Specification

## Purpose

Lets an agent make two-finger gestures and measure an app's performance on the Android device reserved for its thread, without reaching other devices or leaving anything on the user's phone.

## Requirements

### Requirement: Two-finger gestures

The system SHALL let an agent pinch, rotate and pan with two fingers on its reserved device, at a point it names or at the center of the screen.

#### Scenario: Pinch in a game

- **WHEN** an agent with a reserved device asks for a pinch with scale 1.6
- **THEN** the app in the foreground receives two contacts that move apart
- **AND** the result names the gesture and the device

#### Scenario: Invalid gesture

- **WHEN** the scale is zero or negative, or a value the gesture needs is missing
- **THEN** the tool refuses with the reason and the device is not touched

### Requirement: Zoom from the Device panel

The system SHALL let the user zoom in and out on a phone shown in the Device panel, where the mouse is one finger. It SHALL remove the helper app a while after the last zoom, unless a thread holds the phone or the helper was there before.

#### Scenario: Zoom on a phone

- **WHEN** the user presses Zoom in on a phone
- **THEN** a two-finger pinch is played at the center of its screen, whether or not a thread reserved it

#### Scenario: The user stops

- **WHEN** five minutes pass after the last zoom and no thread holds the phone
- **THEN** the helper app is uninstalled

### Requirement: Performance measurements

The system SHALL report the memory and the frame figures of a named app on the reserved device, and SHALL say what the frame figures measure.

#### Scenario: Memory of an app

- **WHEN** an agent asks for the performance of a running app
- **THEN** the result has its memory in use and its frame figures

#### Scenario: App that shows a web page

- **WHEN** the app draws its content in a WebView
- **THEN** the result says that the figures are of the app's window and that the game's own frame rate may be lower

#### Scenario: App not running

- **WHEN** the named app is not running
- **THEN** the tool says so and gives no figures

### Requirement: Only the reserved device

The system MUST perform every gesture and measurement on the device reserved for the calling thread, and MUST NOT start, stop or reserve a device through the engine.

#### Scenario: Device of another thread

- **WHEN** an agent names a device reserved for another thread
- **THEN** the call is refused as for any other device tool, and the engine is not asked

#### Scenario: No reservation

- **WHEN** an agent with no reserved device asks for a gesture
- **THEN** it is told how to get a device, and no emulator is started

### Requirement: Nothing is left on the user's phone

The system SHALL remove from a phone the helper app that funny's use installed when the reservation ends, whatever ended it, unless the user keeps it there. It MUST NOT close the app the user or the agent has open. It MUST NOT change the phone's keyboard.

#### Scenario: Reservation ends

- **WHEN** the agent gives back a phone, or its reservation ends for another reason
- **THEN** the helper app is uninstalled, and the apps and the keyboard are as before

#### Scenario: Helper was already there

- **WHEN** the helper app was on the phone before the thread used it
- **THEN** it is left installed

#### Scenario: Phone unplugged first

- **WHEN** the phone is gone when its reservation ends
- **THEN** the reservation still ends, and the helper is removed when that phone is connected again

#### Scenario: Agent is told

- **WHEN** a call installs the helper on a phone
- **THEN** its result says that a helper app was installed and will be removed

### Requirement: The user decides whether the helper app stays

The system MUST NOT install the helper app on a phone to read its screen unless the user agreed for that phone. It SHALL ask once per phone, saying that Google may ask about the app or mark it as harmful. An app the user agreed to SHALL stay until they remove it.

#### Scenario: No answer, or a no

- **WHEN** an agent reads the screen of a phone whose user has not agreed
- **THEN** the screen is read without the helper app, and nothing is installed

#### Scenario: The user agrees

- **WHEN** the user agrees in the Device panel and accepts the app on the phone
- **THEN** the app is installed once, agents read with it, and it stays after their reservations end

#### Scenario: The user takes it off

- **WHEN** the user removes it in the panel, or forgets the phone
- **THEN** it is uninstalled at once, or when the phone is next connected

### Requirement: Screen reading keeps working

The system SHALL let an agent read the screen's elements at any time while it holds the device, before and after gestures and measurements, in the same format.

#### Scenario: A screen that never stops moving

- **WHEN** the screen shows a running timer or an animation
- **THEN** the agent gets its elements as they are now, or an error, and never those of an earlier screen

#### Scenario: Snapshot and pinch at once

- **WHEN** an agent asks for a snapshot while a pinch is played
- **THEN** the snapshot waits and both succeed

#### Scenario: Snapshot after a pinch

- **WHEN** an agent pinches and then asks for a snapshot
- **THEN** it gets the elements with references it can tap

### Requirement: An action shows its result

The system SHALL answer an agent's action with the elements on the screen after it, with references the next action can use, unless the agent asks not to. An action that was done MUST be reported as done when the screen cannot be read.

#### Scenario: Tap that opens a screen

- **WHEN** an agent taps a button that opens another screen
- **THEN** the answer lists the elements of the new screen, without the keys of an open keyboard

#### Scenario: Game

- **WHEN** an agent acts with `screen: false`
- **THEN** the action is done and the screen is not read

### Requirement: Works without the engine

The system SHALL keep the existing device tools working when the engine is not installed or does not start, and SHALL say what is missing when a new one is called.

#### Scenario: Engine missing

- **WHEN** the engine is not installed on the runner
- **THEN** screenshot, snapshot, tap, swipe, typing, logs and performance work as before
- **AND** a pinch answers that the engine is unavailable and how to install it
