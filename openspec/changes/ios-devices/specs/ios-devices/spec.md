# Spec Delta

## Purpose

Lets an agent and the user of a Mac runner work with iOS simulators and iPhones through the device tools and the Device panel.

## ADDED Requirements

### Requirement: iOS devices of a Mac runner

The system SHALL offer the iOS simulators and connected iPhones of a runner that is a Mac with Xcode, and SHALL offer nothing about iOS on any other runner.

#### Scenario: A Mac with Xcode

- **WHEN** the devices of a Mac runner with Xcode are listed
- **THEN** its running simulators and connected iPhones are listed beside the Android devices
- **AND** its simulators that are off can be started

#### Scenario: Any other runner

- **WHEN** the runner is not a Mac, or has no Xcode
- **THEN** no Apple tool is run and the device tools say nothing of iOS

#### Scenario: A Mac without the Android SDK

- **WHEN** a Mac has Xcode and no adb
- **THEN** its iOS devices can still be used

### Requirement: Simulators are reserved

The system SHALL reserve a simulator for one thread at a time, count it in the user's emulator limit, and never erase it.

#### Scenario: A simulator another thread holds

- **WHEN** a thread asks for a simulator that another thread holds
- **THEN** it joins the line and is woken when its turn comes

### Requirement: The same tools

The system SHALL let an agent read the screen, act, take a screenshot and measure an app on its iOS device with the tools it uses on Android, with every coordinate in points.

#### Scenario: Tap a ref

- **WHEN** an agent taps a ref of its latest snapshot of a simulator
- **THEN** the tap is played at the center of that element
- **AND** the answer holds the screen after it

#### Scenario: Something iOS does not have

- **WHEN** an agent asks for an Android key, an `.apk`, or the volume of a simulator
- **THEN** the tool refuses, says what iOS takes, and the device is not touched

#### Scenario: A password field

- **WHEN** the screen has a password field with text
- **THEN** its text is not in the snapshot

### Requirement: An iPhone only when asked for

The system SHALL give a physical iPhone to an agent only when the agent asks for an iOS phone, and SHALL never turn one off.

#### Scenario: One is connected and free

- **WHEN** an agent calls `device_connect_phone` with platform `ios`
- **THEN** the iPhone is reserved for its thread

#### Scenario: None is connected

- **WHEN** there is no free iPhone
- **THEN** the agent is told how the user can connect one

### Requirement: The Device panel

The system SHALL show the screen of an iOS device in the Device panel and play the user's gestures on it.

#### Scenario: Drag

- **WHEN** the user drags on the screen of a simulator
- **THEN** the drag is played when the button is let go

#### Scenario: Controls it does not have

- **WHEN** the shown device is an iPhone
- **THEN** the panel shows Home and the app switcher, and no emulator controls, zoom, helper app or log
