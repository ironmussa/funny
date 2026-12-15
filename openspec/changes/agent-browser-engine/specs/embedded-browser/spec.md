## MODIFIED Requirements

### Requirement: Same tools and session rules on both hosts

The agent's browser tools (including the feedback tools of `browser-feedback-tools`), their results and errors, session isolation by user and thread, one session per thread, references and their expiry, shared control, dialogs, uploads, appearance, recording, downloads and the agent's visible pointer SHALL behave the same on the embedded host as on the headless browser. On the agent-browser engine, the engine SHALL drive an embedded tab through the app's relay, attached to the tab the app created for the session, and SHALL NOT create, list or close any other tab of the app.

#### Scenario: Snapshot and act on an embedded tab

- **WHEN** the agent calls `browser_snapshot` and then `browser_act { action: "click", ref }` on an embedded session
- **THEN** the results SHALL have the same shape as on a headless session and the click SHALL happen in the visible tab

#### Scenario: Another thread's embedded session

- **WHEN** thread A has an embedded session and an agent on thread B calls `browser_snapshot`
- **THEN** the call SHALL fail with `no-browser-session`

#### Scenario: Feedback on an embedded tab

- **WHEN** a page in an embedded session logs `saved` after the agent clicks a button, and the agent calls `browser_console`
- **THEN** the result SHALL include that message, as on a headless session
