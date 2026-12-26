# Spec Delta

## Purpose

Gives the agent of a sandbox thread a desktop of its own to open and check graphical programs, and lets the thread's owner watch it without mixing it with the owner's own computer.

## ADDED Requirements

### Requirement: Desktop tools act on the sandbox's own desktop

The agent of a thread in a sandbox whose variant has a desktop SHALL be offered the desktop tools, headed actions included, acting on that machine only. The owner's Preferences about their own desktop SHALL NOT change this. A read-only thread and a thread whose tool policy leaves the desktop out SHALL NOT be offered them.

#### Scenario: Desktop tools off in Preferences

- **WHEN** a thread starts in a `desktop` sandbox and its owner never allowed agents to use their desktop
- **THEN** its agent is offered the desktop tools, and they act on the sandbox

#### Scenario: Factory thread

- **WHEN** a factory step that writes code runs in a `desktop` sandbox
- **THEN** its agent is offered the desktop tools

#### Scenario: Reviewer

- **WHEN** a read-only thread runs in a `desktop` sandbox
- **THEN** its agent is not offered them

#### Scenario: Electron program

- **WHEN** the agent opens an Electron program and asks for its elements
- **THEN** the program is listed, and the agent can press a button and type in a field

### Requirement: The Desktop panel shows the thread's desktop

For a thread in a sandbox with a desktop, the Desktop panel SHALL show that sandbox's desktop. It SHALL NOT show the user's own desktop there, also when the sandbox cannot be reached. A `desktop` sandbox SHALL offer live video. A `windows` sandbox SHALL show the capture taken after each action and say that live video is not available.

#### Scenario: Two desktops

- **WHEN** a user opens a local thread that uses their own desktop and then a thread in a `desktop` sandbox
- **THEN** the panel changes from the user's desktop to the sandbox's

#### Scenario: Sandbox offline

- **WHEN** the panel is open for a sandbox thread whose machine is stopped
- **THEN** the panel says the desktop is not available and shows no other desktop

### Requirement: Desktop events accepted from a sandbox

The server SHALL accept a desktop event from a sandbox only when the sandbox's stored variant has a desktop and the event names that sandbox's own thread. It SHALL deliver it to the thread's owner only.

#### Scenario: Event for another thread

- **WHEN** a `desktop` sandbox sends a desktop event that names another thread or none
- **THEN** the event is dropped and no browser receives it

#### Scenario: Base sandbox

- **WHEN** a `base` sandbox sends a desktop event for its own thread
- **THEN** the event is dropped
