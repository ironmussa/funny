# desktop-app Specification

## Purpose

The funny desktop app: a native shell that starts or connects to a funny server, optionally starts a local runner, shows the web client in a native window, and offers desktop-only services such as the embedded browser.

## Requirements

### Requirement: Server lifecycle

By default the desktop app SHALL start the bundled funny server bound to the loopback interface and SHALL stop it when the app quits. The server SHALL receive the same environment bootstrap as the CLI (saved values from the funny data directory, a generated runner secret when none exists). When the server fails to start or exits unexpectedly, the app SHALL show the error and offer a restart instead of a blank window.

#### Scenario: Normal start and quit

- **WHEN** the user opens the desktop app with the default settings
- **THEN** the app SHALL start the server on `127.0.0.1`, wait until it answers, and show the client
- **AND WHEN** the user quits the app
- **THEN** the server process SHALL be stopped

#### Scenario: Server crash

- **WHEN** the server process exits while the app is open
- **THEN** the app SHALL show that the server stopped, with its last output, and a restart action

#### Scenario: Port already in use

- **WHEN** the configured server port is taken by another process
- **THEN** the app SHALL report the conflict and SHALL NOT show a client connected to that other process

### Requirement: Remote server mode

The desktop app SHALL offer a setting to use a remote funny server URL instead of starting the bundled server. In remote mode the app SHALL NOT start a server, SHALL load the client from the remote origin, and SHALL accept only `https` origins, or `http` on loopback.

#### Scenario: Remote server configured

- **WHEN** the user sets a remote server URL `https://funny.example.com` and restarts the app
- **THEN** the app SHALL load the client from that origin and SHALL NOT start the bundled server

#### Scenario: Insecure remote URL refused

- **WHEN** the user enters `http://funny.example.com`
- **THEN** the setting SHALL be refused with an explanation

### Requirement: Local runner lifecycle

When the desktop app starts the bundled server, it SHALL also start a local runner connected to that server by default, and SHALL stop it when the app quits. A setting SHALL turn the local runner off. The runner SHALL run as the same OS user as the app and SHALL be subject to the same isolation rules as any other runner.

#### Scenario: Local runner started

- **WHEN** the app starts with the bundled server and the local runner setting on
- **THEN** a runner SHALL connect to that server and be shown as the user's runner

#### Scenario: Local runner off

- **WHEN** the user turns the local runner setting off
- **THEN** the app SHALL NOT start a runner, and the user's existing runners SHALL keep working

### Requirement: Restricted preload API

The client window SHALL run with context isolation and without Node.js integration. The only desktop services visible to the page SHALL be the ones the preload exposes. Each IPC handler in the main process SHALL check that the sender is the app's client window and that it shows the configured server origin, and SHALL refuse any other sender. The one exception is the server restart of the recovery screen: while recovery is active, its handler also accepts the client window showing the in-app recovery page. Navigation of the client window to another origin SHALL open in the system browser instead.

#### Scenario: Page code has no Node access

- **WHEN** script in the client window evaluates `typeof require`
- **THEN** the result SHALL be `"undefined"`

#### Scenario: IPC from a browser tab refused

- **WHEN** a page loaded in an embedded browser tab sends an IPC message meant for the client window
- **THEN** the main process SHALL refuse it

#### Scenario: External link

- **WHEN** the client window tries to navigate to `https://github.com/...`
- **THEN** the URL SHALL open in the system browser and the client window SHALL stay on funny

### Requirement: Desktop terminals and fonts use the shared paths

Terminals in the desktop app SHALL use the runner's terminal sessions, as the web client does. The font picker SHALL list installed fonts through the browser font API. The desktop app SHALL grant the local-fonts permission only to the client window's origin.

#### Scenario: Terminal in the desktop app

- **WHEN** the user opens a terminal in the desktop app
- **THEN** the terminal SHALL be a runner terminal session, visible from the web client too

#### Scenario: Font list

- **WHEN** the user opens Settings > Appearance in the desktop app
- **THEN** the font picker SHALL list the system's font families without asking for a permission

### Requirement: Desktop packages

The project SHALL build desktop installers for Windows (x64), Linux (x64: deb, rpm, AppImage) and macOS (arm64, x64) from CI on a version tag, and SHALL publish them to a draft release. A manual run SHALL build without publishing. Each installer SHALL contain the server binary for its platform.

#### Scenario: Tag build

- **WHEN** a `v*` tag is pushed
- **THEN** CI SHALL build every installer and attach them to a draft release

#### Scenario: Installed app starts offline

- **WHEN** an installed app starts on a machine without network access
- **THEN** the bundled server SHALL start and the client SHALL load from it
