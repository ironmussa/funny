# embedded-browser Specification

## Purpose

Lets a browser session run in real Chromium tabs inside the funny desktop app's window, which the user browses directly and the agent drives with the same browser tools as before, while every other viewer and every runner without the desktop app keeps the streamed headless browser.

## Requirements

### Requirement: Embedded browser host

The desktop app SHALL be able to host browser sessions as native browser tabs inside its window. It SHALL offer them to runners on the same machine and OS user through a CDP relay that listens only on the loopback interface. A client SHALL present itself to the relay with a secret token generated at each app start. The relay SHALL publish its address and token only to the runner the app started, and in a descriptor file in the funny data directory that only the app's OS user can read. The relay SHALL stop, and the descriptor SHALL be removed, when the app quits.

#### Scenario: Relay available to the local runner

- **WHEN** the desktop app is running with the embedded browser on and starts its local runner
- **THEN** that runner SHALL be able to reach the relay with the current token

#### Scenario: Wrong or missing token

- **WHEN** a process connects to the relay without the current token
- **THEN** the connection SHALL be refused before any CDP message is accepted

#### Scenario: App quits

- **WHEN** the user quits the desktop app
- **THEN** the relay SHALL stop, the descriptor file SHALL be deleted, and the sessions it hosted SHALL close as if their browser had exited

### Requirement: Relay exposes browser tabs only

Only embedded browser tabs SHALL be CDP targets of the relay. The client window and any other window of the app SHALL NOT be listed, attached to, evaluated in, or closed through the relay. The relay SHALL refuse closing the whole app, and SHALL refuse unknown browser-level methods with an error.

#### Scenario: Target list

- **WHEN** a relay client lists targets
- **THEN** the list SHALL contain the embedded tabs only

#### Scenario: Attach to the client window

- **WHEN** a relay client tries to attach to the client window's target id
- **THEN** the relay SHALL answer that no such target exists

#### Scenario: Close the browser

- **WHEN** a relay client sends a command to close the browser
- **THEN** the relay SHALL refuse it and the app SHALL keep running

### Requirement: Host selection per session

When a browser session opens, the runner SHALL use the embedded host when a desktop app relay is available to it and the user has not turned the embedded browser off, and the headless browser otherwise. The choice SHALL be fixed for the life of the session and SHALL be reported with the session as its host kind (`embedded` or `headless`) and, for `embedded`, the id of the hosting desktop app instance. Sandbox runners and runners on other machines SHALL never use an embedded host.

#### Scenario: Local runner with the desktop app

- **WHEN** an agent on a thread whose runner is the desktop app's local runner calls `browser_open`
- **THEN** the session SHALL open as an embedded tab in that app and report host `embedded`

#### Scenario: Remote runner

- **WHEN** an agent on a thread whose runner is on another machine calls `browser_open`
- **THEN** the session SHALL open in that runner's headless browser and report host `headless`

#### Scenario: Embedded browser turned off

- **WHEN** the user turns the embedded browser setting off in the desktop app
- **THEN** sessions opened afterwards SHALL use the headless browser

#### Scenario: Desktop app quits during a session

- **WHEN** the desktop app quits while an embedded session is open
- **THEN** the session SHALL close, the agent's next page call SHALL fail with `no-browser-session`, and a new `browser_open` SHALL open a headless session

### Requirement: Same tools and session rules on both hosts

The agent's browser tools, their results and errors, session isolation by user and thread, one session per thread, references and their expiry, shared control, dialogs, uploads, appearance and recording SHALL behave the same on the embedded host as on the headless browser.

#### Scenario: Snapshot and act on an embedded tab

- **WHEN** the agent calls `browser_snapshot` and then `browser_act { action: "click", ref }` on an embedded session
- **THEN** the results SHALL have the same shape as on a headless session and the click SHALL happen in the visible tab

#### Scenario: Another thread's embedded session

- **WHEN** thread A has an embedded session and an agent on thread B calls `browser_snapshot`
- **THEN** the call SHALL fail with `no-browser-session`

### Requirement: Native and streamed presentation

The Browser Panel SHALL show an embedded session natively, as the live tab placed in the panel's area, only when the viewer is the desktop app instance that hosts it. Every other viewer of the same session (the web client, another desktop app, a steer sharee) SHALL see it streamed, as for a headless session. A user MAY switch the hosting app's panel to the streamed presentation.

#### Scenario: Hosting app views the session

- **WHEN** the user opens the Browser Panel in the desktop app that hosts the thread's embedded session
- **THEN** the panel SHALL show the live tab, and the user's clicks, typing, scrolling and text selection SHALL go to the page directly

#### Scenario: Same session from the web client

- **WHEN** the same user opens that thread in a regular browser
- **THEN** the panel SHALL show the session streamed, and actions there SHALL reach the same tab

#### Scenario: Native view follows the panel

- **WHEN** the panel is resized, moved, hidden, or another view is shown
- **THEN** the native tab SHALL follow the panel's area within one frame, or stop being shown, and SHALL never cover other parts of the client

### Requirement: Background tabs keep rendering

An embedded tab that is not shown (its panel closed, another tab or view active, the window minimized) SHALL keep rendering, so the agent's snapshots, screenshots, actions and recordings work on it as on a shown tab.

#### Scenario: Agent works while the panel is closed

- **WHEN** the user closes the Browser Panel and the agent calls `browser_act` and then a screenshot on the embedded session
- **THEN** both calls SHALL succeed within their normal timeouts

### Requirement: Client overlays above native tabs

Client menus, popovers, dialogs, toasts, and the annotation tools (Pin, Region, Draw, Inspect, test-id overlay) SHALL appear above an embedded tab. While one of them covers the tab's area, the panel SHALL show a still image of the tab in its place, and SHALL show the live tab again when nothing covers it. The annotation tools SHALL produce the same annotations as on a streamed session.

#### Scenario: Menu over the browser

- **WHEN** the user opens a dropdown menu whose area overlaps the embedded tab
- **THEN** the menu SHALL be fully visible and usable

#### Scenario: Pin on an embedded tab

- **WHEN** the user picks the Pin tool and clicks a point of the page
- **THEN** the annotation SHALL reference the element at that point, as on a streamed session

### Requirement: Embedded profiles and user agent

Persistent embedded sessions SHALL use a persistent profile of the desktop app per funny user, separate from the runner's headless profile. Ephemeral embedded sessions SHALL use an in-memory profile that is discarded when the session closes and is not visible to persistent sessions. Clearing the browser profile from the panel SHALL clear the profile of the host the panel's session uses. Pages in embedded tabs SHALL see a regular Chrome user agent matching the bundled Chromium, without the app's name or an `Electron` token.

#### Scenario: Ephemeral embedded session

- **WHEN** an ephemeral embedded session logs into a site
- **THEN** a persistent embedded session SHALL NOT see that login

#### Scenario: User agent

- **WHEN** a page in an embedded tab evaluates `navigator.userAgent`
- **THEN** the value SHALL contain `Chrome/<major>` and SHALL NOT contain `Electron` or `funny`

### Requirement: Pages get no permission of the computer

A page in the embedded browser SHALL be refused every browser permission but fullscreen and writing to the clipboard from a user's click, in the persistent profile and in an ephemeral context alike. The camera, the microphone, the screen, reading the clipboard, the location, notifications, devices and opening another app SHALL be refused.

#### Scenario: A page asks for the microphone

- **WHEN** a page opened in the embedded browser calls `getUserMedia`
- **THEN** the call is rejected and nothing is recorded

#### Scenario: A copy button

- **WHEN** the user clicks a page's copy button
- **THEN** the text is written to the clipboard

### Requirement: Popups and downloads stay in the embedded browser

A page in an embedded tab that opens a new window SHALL get a new tab of the same session's profile, never a native window. Downloads SHALL be saved to the session user's runner downloads folder and captured and reported as `browser-downloads` describes, the same as on the headless host; a download the runner denies SHALL be canceled.

#### Scenario: Popup

- **WHEN** a page in an embedded tab calls `window.open(url)`
- **THEN** a new embedded tab of the same profile SHALL open at `url`, and no new native window SHALL appear

#### Scenario: Download in an embedded tab

- **WHEN** a page in an embedded tab downloads a file
- **THEN** the file SHALL be saved in the session user's runner downloads folder and reported to the agent and the panel, as for a headless session

### Requirement: Dev-server preview opens in the embedded browser

In the desktop app, opening the preview of a running command's port SHALL open it in the Browser Panel instead of a separate window. When the thread already has a ready browser session, the preview SHALL navigate that session and keep its host. Otherwise it SHALL start a new session: embedded when the thread's runner can use the embedded host, streamed otherwise.

#### Scenario: Open preview

- **WHEN** the user opens, in the desktop app, the preview of a command listening on port 5173 on the app's local runner
- **THEN** the Browser Panel SHALL show `http://localhost:5173` in an embedded tab
