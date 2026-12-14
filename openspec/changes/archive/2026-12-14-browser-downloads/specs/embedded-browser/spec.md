## MODIFIED Requirements

### Requirement: Popups and downloads stay in the embedded browser

A page in an embedded tab that opens a new window SHALL get a new tab of the same session's profile, never a native window. Downloads SHALL be saved to the session user's runner downloads folder and captured and reported as `browser-downloads` describes, the same as on the headless host; a download the runner denies SHALL be canceled.

#### Scenario: Popup

- **WHEN** a page in an embedded tab calls `window.open(url)`
- **THEN** a new embedded tab of the same profile SHALL open at `url`, and no new native window SHALL appear

#### Scenario: Download in an embedded tab

- **WHEN** a page in an embedded tab downloads a file
- **THEN** the file SHALL be saved in the session user's runner downloads folder and reported to the agent and the panel, as for a headless session
