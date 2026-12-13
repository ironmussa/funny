# Browser Profiles

Named persistent browser cookie and storage profiles assignable per project to balance login convenience with session isolation.

## ADDED Requirements

### Requirement: Default shared profile and named persistent profiles

Funny SHALL provide a `default` persistent browser profile so a user who logs into a website once stays logged in across threads and app restarts. Users SHALL also be able to create, rename, and delete named persistent profiles (e.g. `Personal Cloud`, `Staging`, `Client X`), each backed by an isolated cookie and storage partition.

#### Scenario: Logging in once persists across threads in the same profile

- **WHEN** a user logs into `https://github.com` in a thread using profile `Personal Cloud`
- **THEN** a second thread assigned to `Personal Cloud` opens with the same active GitHub session
- **AND** a thread assigned to `default` or another named profile does not share those cookies

#### Scenario: Deleting a named profile clears its storage

- **WHEN** a user deletes a named profile `Client X`
- **THEN** projects previously assigned to `Client X` fall back to the `default` profile
- **AND** the runner/desktop clears the deleted profile's partition/user-data directory on disk

### Requirement: Per-project profile assignment

Each project SHALL support an optional `browserProfileId` setting (defaulting to `default`). When a thread opens a persistent browser session, the runner SHALL resolve the thread's project profile ID and open the session in that profile's partition. Ephemeral sessions (`profile: "ephemeral"`) SHALL continue to use an isolated in-memory context regardless of the project's assigned profile.

#### Scenario: Project-assigned profile is applied on session open

- **WHEN** project `infra` is configured to use browser profile `Personal Cloud` (`id: "prof_1"`)
- **THEN** opening a browser session in any thread of project `infra` attaches to the persistent partition `persist:funny-browser-profile:prof_1` (in Electron) or the `prof_1` user-data directory (in headless Chromium)
- **AND** the funny UI window's own session partition remains completely isolated from every browser profile

### Requirement: Electron and headless Chromium parity

Both the Electron embedded browser host (`EmbeddedTabManager`) and the headless Chromium host (`BrowserHost`) SHALL support named persistent profiles using deterministic, sanitized profile identifiers so switching between desktop embedded mode and headless fallback preserves profile isolation.

#### Scenario: Sanitized profile identifier prevents path traversal

- **WHEN** a profile identifier is mapped to an Electron partition or a headless Chromium user-data directory
- **THEN** only validated server-issued profile IDs (alphanumeric, `-`, `_`) are accepted and path traversal characters are rejected
