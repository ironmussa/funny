## MODIFIED Requirements

### Requirement: Agent browser tool set

Every agent spawn on a runner SHALL have access to a browser tool server bound to the spawn's thread and user. Phase 1 SHALL provide these tools:

| Tool               | Behaviour                                                                                                                                             |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `browser_open`     | Open (or reuse) the thread's browser session and optionally navigate to a URL. Accepts `profile: 'persistent' \| 'ephemeral'` (default `persistent`). |
| `browser_navigate` | Navigate to a URL, or go `back` / `forward` / `reload`.                                                                                               |
| `browser_snapshot` | Return the accessibility snapshot of the current page with element references; optionally include a viewport screenshot.                              |
| `browser_act`      | Perform one action: `click`, `double_click`, `hover`, `type`, `fill`, `select`, `press`, `scroll`, `drag`.                                            |
| `browser_evaluate` | Run a JavaScript expression in the page and return its JSON-serialisable result.                                                                      |
| `browser_wait_for` | Wait for text to appear or disappear, a URL match, a reference to become visible, or a fixed delay, up to a bounded timeout.                          |
| `browser_status`   | Report session state: open/closed, URL, title, viewport, controller, pending dialog, last console errors.                                             |
| `browser_resize`   | Set the viewport size.                                                                                                                                |
| `browser_close`    | Close the thread's browser session.                                                                                                                   |

Phase 2 SHALL add `browser_dialog`, `browser_set_appearance`, `browser_recording_start` and `browser_recording_stop`, and the `upload` action on `browser_act`. The feedback tools of `browser-feedback-tools` SHALL be part of the same tool server.

The thread and user a tool acts for SHALL come from the spawn, never from tool arguments. The agent SHALL reach the browser only through these tools: the runner SHALL NOT expose the browser engine's own command line, MCP server, debugging port or stream endpoint to the agent as a tool.

#### Scenario: Tools available without configuration

- **WHEN** an agent starts on any thread of a user with a connected runner
- **THEN** the browser tools SHALL be callable without the user adding an MCP server

#### Scenario: Model cannot choose another thread

- **WHEN** a tool call includes a `threadId`, `sessionId` or `userId` argument
- **THEN** the argument SHALL be rejected or ignored, and the call SHALL act on the spawn's own thread session

#### Scenario: Scratch threads

- **WHEN** an agent on a scratch thread calls `browser_open`
- **THEN** the session SHALL open exactly as for a project thread

#### Scenario: No engine tool for the agent

- **WHEN** an agent lists its tools
- **THEN** it SHALL find the `browser_*` tools and SHALL NOT find a tool that runs browser-engine commands for an arbitrary session

### Requirement: Session isolation by user and thread

A browser tool call SHALL only reach a session owned by the spawn's user and bound to the spawn's thread. Sessions SHALL NOT be shared between users, and a thread SHALL NOT reach another thread's session. On a runner used by several funny users, each user's browser processes, profile, downloads and control sockets SHALL be kept apart, and a user's control sockets SHALL NOT be readable by other OS users.

#### Scenario: Another thread's session

- **WHEN** thread A has an open session and an agent on thread B of the same user calls `browser_snapshot`
- **THEN** the call SHALL fail with `no-browser-session` and SHALL NOT read thread A's page

#### Scenario: Panel messages for a foreign session

- **WHEN** a client sends a `browser-session:*` message for a session owned by a different user
- **THEN** the runner SHALL refuse it and SHALL NOT forward input, frames or results

#### Scenario: Two users on one runner

- **WHEN** users A and B of one runner each open a persistent session
- **THEN** each session SHALL use its own user's profile, and neither user's session SHALL be listed or controllable through the other's

## ADDED Requirements

### Requirement: One browser engine, two browser modes

Every browser session SHALL run on the agent-browser engine, in one of two modes chosen by the runner without the user's input:

- **Embedded**: when the funny desktop app on the runner's machine and OS user offers its embedded browser, the session SHALL be a tab of the desktop app (see `embedded-browser`), driven by the engine through the app's relay.
- **Headless**: otherwise, the session SHALL be a tab of the engine's own browser on the runner, which every client sees streamed.

The agent's tools, their results and errors SHALL be the same in both modes. A user's persistent headless sessions SHALL share that user's persistent profile, so a login made in one is available in the next; embedded sessions SHALL use the desktop app's profile; ephemeral sessions SHALL start with no saved state and leave none. Controlling the user's desktop applications (`funny_desktop`) SHALL stay a separate tool set, not a browser mode.

#### Scenario: Desktop app open

- **WHEN** the desktop app is running with its embedded browser on, and an agent on a thread whose runner is that app's local runner opens a session
- **THEN** the session SHALL be an embedded tab, and `browser_snapshot` SHALL describe that tab

#### Scenario: No desktop app

- **WHEN** an agent opens a session on a runner with no desktop app (a server runner, a sandbox, or the app closed)
- **THEN** the session SHALL be headless and the Browser Panel SHALL show it streamed

#### Scenario: Login kept across headless sessions

- **WHEN** the user signs in to a site in a persistent headless session, the session closes, and the agent opens a new persistent session on the same thread of a runner without the desktop app
- **THEN** the site SHALL show the user as signed in

#### Scenario: Ephemeral session leaves nothing

- **WHEN** an ephemeral session signs in to a site and closes
- **THEN** a new persistent or ephemeral session SHALL NOT show the user as signed in from that login

### Requirement: The agent's actions are visible in the page

The agent's pointer and the effects of its actions (move, click, double click, typing, scrolling, drag) SHALL be drawn inside the page itself, as an overlay the page cannot interact with, so that they appear wherever the page appears: the embedded tab's native view, the streamed panel, screenshots and recordings. The overlay SHALL NOT receive pointer or keyboard events, SHALL NOT change the page's layout or behaviour, and SHALL NOT appear in accessibility snapshots. The user's own input SHALL NOT draw it.

#### Scenario: Click seen in the native view

- **WHEN** the agent clicks a button by reference on an embedded session that the user watches in the desktop app
- **THEN** the user SHALL see the agent's pointer move to the button and the click marked on it in the live tab

#### Scenario: Click seen in the stream

- **WHEN** the agent clicks at a point of a headless session watched in the web client
- **THEN** the streamed frames SHALL show the agent's pointer at that point and the click marked

#### Scenario: Overlay is not part of the page

- **WHEN** the agent takes a snapshot after its pointer has been drawn, and then clicks the element under the pointer
- **THEN** the snapshot SHALL NOT list the overlay, and the click SHALL reach the element under it
