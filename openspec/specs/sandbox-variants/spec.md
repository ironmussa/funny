# sandbox-variants Specification

## Purpose

TBD - created by archiving change sandbox-variants. Update Purpose after archive.

## Requirements

### Requirement: Providers declare sandbox variants

A sandbox provider SHALL declare the variants it can run, always including `base`, and the memory a variant needs. A sandbox SHALL NOT be created with a variant its provider does not declare, nor with a size smaller than the variant needs.

#### Scenario: Android on InstaBox

- **WHEN** an `android` sandbox is created on InstaBox without a ready runner template
- **THEN** the machine is created from InstaBox's `android` template

#### Scenario: Unsupported variant

- **WHEN** an `android` sandbox is requested on a provider that declares only `base`
- **THEN** the request is refused and no machine is created

### Requirement: Variant chosen per project

A user SHALL be able to choose the variant of their project sandbox among those its connection's provider declares, `base` by default. New sandbox threads of the project SHALL use it. Choosing another connection SHALL start again at `base` and that provider's default size.

#### Scenario: Choose Android

- **WHEN** the user picks `android` for a project whose connection is InstaBox
- **THEN** it is stored and the next sandbox thread runs on an Android machine

#### Scenario: Size too small

- **WHEN** a configuration names `android` and a size with less memory than it needs
- **THEN** the request is refused as invalid and nothing is stored

#### Scenario: Other settings keep the variant

- **WHEN** the user changes the thread mode or the factory switch of a project set to `android`
- **THEN** the variant stays `android`

#### Scenario: Provider with one variant

- **WHEN** the project's connection is on a provider that declares only `base`
- **THEN** the project settings show no variant choice

### Requirement: Templates kept per variant

The server SHALL keep one runner template per provider account, variant and build. The server SHALL record each template it builds. Once a template of the current build is ready, the server SHALL delete the templates it recorded for other builds, of every variant. It SHALL NOT delete a template it did not record, since another funny server may use the same provider account, nor another variant's template of the current build. A template found ready SHALL be used and SHALL NOT be recorded. A record SHALL be removed only once the provider confirms the deletion, or with its connection. A variant's template SHALL be built only for a connection a project uses with that variant.

#### Scenario: Both variants in use

- **WHEN** the `android` template of the current build is built while the `base` one is ready
- **THEN** both exist afterwards and those this server built for earlier builds are gone

#### Scenario: Two servers on one account

- **WHEN** two servers on different builds use the same provider account and each builds its template
- **THEN** both templates exist afterwards, and each server later deletes only its own older one

#### Scenario: Deletion fails

- **WHEN** the provider does not delete a server's older template
- **THEN** the current template is used, the record is kept, and the deletion is tried again the next time the server prepares a template on that connection

#### Scenario: Nobody uses Android

- **WHEN** no project uses `android` on a connection
- **THEN** no `android` template is built there

### Requirement: Replacement keeps the variant

A retry or a recovery of a thread's sandbox SHALL provision the variant the thread's last sandbox had.

#### Scenario: Project switched meanwhile

- **WHEN** a thread's `android` sandbox is lost and the project was since set to `base`
- **THEN** the recovered sandbox is `android`

### Requirement: Device tools in an Android sandbox

The agent of a thread in an `android` sandbox SHALL be offered the device tools, acting on that machine's Android, without the tools that start or stop an emulator. A call SHALL wait for Android to finish booting. A `base` sandbox and a read-only thread SHALL NOT be offered them, and no sandbox SHALL be offered the desktop tools.

#### Scenario: Install and capture

- **WHEN** the agent installs an APK and asks for a screenshot without naming a device
- **THEN** both act on the sandbox's own Android

#### Scenario: Android still booting

- **WHEN** the first device call comes before Android has booted
- **THEN** the call waits for it, and fails with a message saying so if it does not boot in time

#### Scenario: Base sandbox

- **WHEN** a thread runs in a `base` sandbox
- **THEN** its agent is offered neither device nor desktop tools
