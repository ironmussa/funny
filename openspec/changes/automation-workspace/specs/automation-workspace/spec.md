## Purpose

Defines where the runs of an automation work, so that each one sees the project's current default branch and never a member's own checkout.

## ADDED Requirements

### Requirement: Each run has its own workspace

Each run SHALL work in a workspace made for it, a new worktree or a new sandbox, at the head of the project's default branch as its remote has it when the workspace is prepared. A run SHALL NOT read or change the member's main checkout. The check and the agent of a run SHALL work in the same workspace.

#### Scenario: The member is working on another branch

- **WHEN** a run starts while its owner's main checkout has another branch and unsaved work
- **THEN** its check and its agent see the default branch, and the checkout is not changed

#### Scenario: The branch moves during a run

- **WHEN** the default branch gets a new commit after the check ran and before the agent starts
- **THEN** the agent works on the commit the check ran on

### Requirement: An automation says where it runs

An automation SHALL accept `runs_in` with the value `worktree` or `sandbox`, in its file and in its settings in funny. Without it, runs SHALL use a worktree on a runner of the owner. With `sandbox`, runs SHALL use the owner's own sandbox settings for the project. Any other value SHALL be refused.

#### Scenario: Not given

- **WHEN** an automation without `runs_in` runs
- **THEN** its thread is in a new worktree on its owner's runner

#### Scenario: Sandbox

- **WHEN** an automation with `runs_in: sandbox` runs
- **THEN** its check and its agent run in a new sandbox of its owner, also while the owner's own runners are offline

### Requirement: A workspace that is not available fails the run

When the chosen workspace is not configured or cannot be prepared, the run SHALL fail with the reason, and SHALL NOT use another kind of workspace. Choosing `sandbox` with a provider sandboxes cannot run SHALL be refused.

#### Scenario: No sandbox configured

- **WHEN** a run with `runs_in: sandbox` starts and its owner has no sandbox for the project
- **THEN** the run fails saying so, and nothing runs on the owner's machine

#### Scenario: Unsupported provider

- **WHEN** a member saves an automation on Codex with `runs_in: sandbox`
- **THEN** it is refused with the reason

### Requirement: A run removes its workspace

A run SHALL remove its workspace once it has ended. When its agent never started, its thread SHALL be deleted too, and the run SHALL stay in the history with its summary. When its agent started, the thread SHALL stay readable. A removal that fails SHALL be tried again.

#### Scenario: Nothing new

- **WHEN** the check of a run gives nothing new
- **THEN** its thread and workspace are deleted, and the run is in the history as completed

#### Scenario: The agent is asked again

- **WHEN** the agent's answer is not valid and it is asked once more
- **THEN** the workspace is there until the run has ended

#### Scenario: The runner stops during a run

- **WHEN** the agent of a run in a worktree is interrupted because its runner stopped
- **THEN** the worktree is kept three days for the owner to continue the thread, and then removed

#### Scenario: The runner is offline at the end

- **WHEN** the worktree of an ended run cannot be removed because the runner is not connected
- **THEN** it is removed after the runner is back

#### Scenario: A message after the end

- **WHEN** the owner writes in the thread of an ended run
- **THEN** the agent does not work in the main checkout
