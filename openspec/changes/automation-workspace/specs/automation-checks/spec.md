## MODIFIED Requirements

### Requirement: A check runs before the agent

When an automation has a check command, each run SHALL first execute it in the run's own workspace, while the agent of the run's thread is held. It SHALL NOT read or change the member's own checkout, and SHALL NOT receive project secrets or funny's credentials. An automation without a check SHALL start its agent directly.

#### Scenario: The member is working on another branch

- **WHEN** a check runs while the member's checkout has another branch and unsaved work
- **THEN** the check sees the default branch, and the checkout is not changed

#### Scenario: The owner's runner is offline

- **WHEN** a run with a check in a worktree starts and no eligible runner of the owner is available
- **THEN** the run is recorded as failed with that reason and no other user's runner is used
