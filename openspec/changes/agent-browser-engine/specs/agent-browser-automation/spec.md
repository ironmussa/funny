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

### Requirement: One browser engine for every session

Every browser session SHALL run on the same engine on every runner, whatever the client that shows it (web client or desktop app). The Browser Panel SHALL show every session as a streamed viewport with the agent's pointer and action effects drawn over it, and the user's input in the panel SHALL be forwarded to the page. A user's persistent sessions SHALL share that user's persistent profile, so a login made in one is available in the next; ephemeral sessions SHALL start with no saved state and leave none.

#### Scenario: Desktop app shows the same session as the web client

- **WHEN** an agent opens a session and the user watches it both in the desktop app and in the web client
- **THEN** both SHALL show the same streamed page, the same agent pointer and the same action effects

#### Scenario: Login kept across sessions

- **WHEN** the user signs in to a site in a persistent session, the session closes, and the agent opens a new persistent session on the same thread
- **THEN** the site SHALL show the user as signed in

#### Scenario: Ephemeral session leaves nothing

- **WHEN** an ephemeral session signs in to a site and closes
- **THEN** a new persistent or ephemeral session SHALL NOT show the user as signed in from that login

### Requirement: Dev-server preview opens in the Browser Panel

In the desktop app, opening the preview of a running command's port SHALL open it in the Browser Panel instead of a separate window. When the thread already has a ready browser session, the preview SHALL navigate that session. Otherwise it SHALL start a new session.

#### Scenario: Open preview

- **WHEN** the user opens, in the desktop app, the preview of a command listening on port 5173 on the app's local runner
- **THEN** the Browser Panel SHALL show `http://localhost:5173`
