# browser-downloads Specification

## Purpose

Where a browser session's downloads are saved, how each download is captured with its outcome, how the agent and the Browser Panel learn of it, and how long the files are kept, on both the embedded and the headless host.

## Requirements

### Requirement: Downloads land in the user's runner downloads folder

A browser session SHALL save every allowed download to a downloads folder on the runner that belongs to the session's user, whatever the session's host (embedded or headless). Two users of one runner SHALL never share the folder. A file that would overwrite another of the same name SHALL get a distinct name.

#### Scenario: Same folder on both hosts

- **WHEN** a page in an embedded session and a page in a headless session of the same user each download `report.csv`
- **THEN** both files SHALL be saved in that user's runner downloads folder, under two distinct names

#### Scenario: Another user's folder

- **WHEN** user B's session downloads a file on a runner user A also uses
- **THEN** the file SHALL NOT be saved in, nor listed from, user A's folder

### Requirement: Each download is captured with its outcome

The runner SHALL record each download of a session with its suggested name, the page URL it came from, its saved path on the runner, its size in bytes, and its outcome: `completed`, `canceled` or `failed` (with the reason). A download SHALL be recorded as in progress until it ends.

#### Scenario: Completed download

- **WHEN** a page downloads a 12 KB file that finishes
- **THEN** the session SHALL record it as `completed` with its name, source URL, saved path and size 12288

#### Scenario: Canceled download

- **WHEN** the runner refuses a download (the session denies downloads)
- **THEN** the session SHALL record it as `canceled`, and no file SHALL remain on the runner

### Requirement: The agent is told about downloads

The result of the browser tool call during which a download started SHALL name the download and its outcome, or say that it is still in progress. A download that ends after that call SHALL be reported in the result of the agent's next browser tool call in the same session. The report SHALL give the saved path so the agent can read the file with its file tools.

#### Scenario: Download caused by a click

- **WHEN** the agent clicks a link whose response is a file download that completes during the click
- **THEN** the click's tool result SHALL name the downloaded file, its size and its saved path

#### Scenario: Slow download

- **WHEN** a download is still in progress when the tool call that started it returns
- **THEN** that result SHALL say the download is in progress, and the agent's next browser tool call SHALL report its outcome

### Requirement: The Browser Panel lists a session's downloads

The Browser Panel SHALL list the downloads of the session it shows, newest first, with name, size and outcome, updated as each download progresses and ends. For a completed download the user SHALL be able to save the file to their own computer through the runner. A download of another user's session SHALL never be listed or served.

#### Scenario: Download appears in the panel

- **WHEN** a page in the panel's session downloads a file
- **THEN** the panel SHALL list it as in progress and then as completed, with a control that saves it

### Requirement: Downloads are kept for a limited time

Downloaded files SHALL be removed when the user clears the session's browser profile, and by the runner's machine-wide retention for downloads, like captures and logs.

#### Scenario: Profile cleared

- **WHEN** the user clears the browser profile of the host a session uses
- **THEN** that user's downloads on the runner SHALL be removed and the panel SHALL no longer list them

### Requirement: Read-only and sandbox rules still apply

A browser session of a read-only thread SHALL NOT download files. A session in a sandbox SHALL keep its downloads inside the sandbox, and serving one to the panel SHALL go through the thread's own sandbox runner.

#### Scenario: Read-only thread

- **WHEN** a page in a read-only thread's browser session starts a download
- **THEN** the download SHALL be canceled and reported as `canceled` with the reason that the thread is read-only
