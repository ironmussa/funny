# Spec Delta

## MODIFIED Requirements

### Requirement: Device tools in an Android sandbox

The agent of a thread in an `android` sandbox SHALL be offered the device tools, acting on that machine's Android, without the tools that start or stop an emulator. A call SHALL wait for Android to finish booting. Any other sandbox and a read-only thread SHALL NOT be offered them.

#### Scenario: Install and capture

- **WHEN** the agent installs an APK and asks for a screenshot without naming a device
- **THEN** both act on the sandbox's own Android

#### Scenario: Android still booting

- **WHEN** the first device call comes before Android has booted
- **THEN** the call waits for it, and fails with a message saying so if it does not boot in time

#### Scenario: Base sandbox

- **WHEN** a thread runs in a `base` sandbox
- **THEN** its agent is offered neither device nor desktop tools

## ADDED Requirements

### Requirement: Desktop variant

A `desktop` sandbox SHALL be a Linux machine with a virtual display that is ready before the agent starts. It SHALL NOT need a desktop image from the provider. When the display cannot be set up, the sandbox SHALL fail with that reason and SHALL NOT start an agent.

#### Scenario: Provider without a desktop image

- **WHEN** a `desktop` sandbox is created on a provider that offers only plain Linux machines and declares the variant
- **THEN** the agent starts with a working display

#### Scenario: Display missing

- **WHEN** the display does not start
- **THEN** the thread shows a sandbox error that names the display, and no agent starts

### Requirement: Windows variant

A `windows` sandbox SHALL run Windows Server 2025 with the project checked out in one directory that git, the agent's shell and its file tools all see. The variant picker SHALL name the Windows version. A thread that must run read-only SHALL NOT start its agent there, and SHALL show the reason.

#### Scenario: Same files everywhere

- **WHEN** the agent writes a file with its file tool in a `windows` sandbox
- **THEN** its shell and `git status` show the file in the project

#### Scenario: Plan without Windows

- **WHEN** the provider refuses the machine because the account's plan has no Windows
- **THEN** the thread shows that reason, and no machine of another variant is created

#### Scenario: Read-only thread

- **WHEN** a read-only thread is started in a `windows` sandbox
- **THEN** its agent does not start and the thread says that read-only threads need Linux

### Requirement: The factory does not run on Windows sandboxes

The server SHALL refuse to run a project's factory in a sandbox while the project's variant is `windows`, and SHALL refuse to change to `windows` while the factory runs in a sandbox.

#### Scenario: Turn on factory in sandbox

- **WHEN** a user turns on the factory's sandbox for a project set to `windows`
- **THEN** it is refused with the reason and nothing is stored
