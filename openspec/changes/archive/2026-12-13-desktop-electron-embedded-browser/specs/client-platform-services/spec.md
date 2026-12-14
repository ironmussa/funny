## REMOVED Requirements

### Requirement: Web and Tauri compatibility

**Reason**: The desktop shell moves from Tauri (`tauri://` / `localhost` port transport) to Electron loading the client from the funny server's origin, so the Tauri-specific transport branch is removed.
**Migration**: Replaced by `Web and desktop compatibility`, where the desktop app uses the same-origin browser transport and exposes desktop-only services through the preload API.

## ADDED Requirements

### Requirement: Web and desktop compatibility

The browser and desktop platform implementation SHALL preserve the existing persistence keys, route interpretation, same-origin browser transport behavior, lifecycle reactions, and user-visible effects. The desktop app SHALL load the client from the funny server's origin and SHALL use the same-origin browser transport. Desktop-only services SHALL be reached through the desktop host's preload API, never through a host-specific global checked at call sites.

#### Scenario: Browser transport resolution

- **WHEN** the client runs in a regular browser
- **THEN** API requests SHALL continue to use the same-origin API path and the primary realtime connection SHALL use the page origin

#### Scenario: Desktop transport resolution

- **WHEN** the client runs inside the desktop app, against its local server or a configured remote server
- **THEN** API requests SHALL use the same-origin API path of the server the window loaded and the primary realtime connection SHALL use that origin

#### Scenario: Desktop services unavailable in a browser

- **WHEN** the client runs in a regular browser
- **THEN** desktop-only affordances (native browser presentation, desktop settings) SHALL be hidden and the client SHALL behave as before

#### Scenario: Existing persisted preferences

- **WHEN** the new web platform implementation reads preferences written by the current client
- **THEN** it SHALL resolve the same values without requiring a data migration or changing storage keys
