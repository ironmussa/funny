## MODIFIED Requirements

### Requirement: Downloads land in the user's runner downloads folder

A browser session SHALL save every allowed download to a downloads folder on the runner that belongs to the session's user, for persistent and ephemeral sessions alike. Two users of one runner SHALL never share the folder. A file that would overwrite another of the same name SHALL get a distinct name.

#### Scenario: Same folder on both hosts

- **WHEN** a persistent session and an ephemeral session of the same user each download `report.csv`
- **THEN** both files SHALL be saved in that user's runner downloads folder, under two distinct names

#### Scenario: Another user's folder

- **WHEN** user B's session downloads a file on a runner user A also uses
- **THEN** the file SHALL NOT be saved in, nor listed from, user A's folder
