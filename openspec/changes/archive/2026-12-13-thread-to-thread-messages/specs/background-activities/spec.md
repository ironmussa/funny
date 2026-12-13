## MODIFIED Requirements

### Requirement: Tracked operations are recorded as activities

The system SHALL record one activity for each run of a tracked operation, from the moment it starts.
The tracked operations are:

- operations a user starts that keep going in the background: cloning a repository, setting up a
  worktree for a thread, a git workflow started from the review pane (commit, push, create PR,
  merge) and provisioning a sandbox;
- writes to GitHub a user starts from the review pane: merging a pull request, publishing a
  repository and reverting a file in a pull request;
- git commands a user runs that throw work away: discarding changes, resetting hard to a commit,
  dropping a stash and rewinding a thread's code;
- changes funny makes to a workspace on its own: cleaning up a thread's workspace, removing orphan
  worktree directories, and switching the branch of the user's checkout or stashing its changes;
- actions the server takes on its own: stopping, waking and destroying a sandbox, merging a factory
  pull request and deleting its branch, disabling a factory whose enabler lost access, stopping
  agents because a project's runner binding changed, skipping an automation run because the
  previous one is still running, and leaving an automation unscheduled because its schedule cannot
  be read.
- messages one thread sends to another: each message an agent sends to another thread of its owner,
  from the moment it is accepted until it is delivered, discarded or fails.

An activity SHALL carry its kind, a title, its status, the project and thread it concerns when there
is one, the time it started and the time it ended.

#### Scenario: Clone starts

- **WHEN** a user starts cloning a repository
- **THEN** an activity of kind clone exists for that user with status `running` and a title naming
  the repository

#### Scenario: Activity survives a reload

- **WHEN** a user starts a clone, reloads the page and opens the activity panel
- **THEN** the panel lists that clone with its current status

#### Scenario: Activity is visible in another tab

- **WHEN** a user starts a git push in one tab and has the app open in a second tab
- **THEN** the second tab lists the push without a reload

#### Scenario: An action funny takes on its own

- **WHEN** creating a thread switches the branch of the user's checkout
- **THEN** an activity records the switch, naming the branch it left and the branch it checked out

#### Scenario: Pull request merged from the review pane

- **WHEN** a user merges a pull request from the review pane
- **THEN** a user-started activity records the merge with the merged pull request as its effect

#### Scenario: Changes discarded

- **WHEN** a user discards the changes to three files
- **THEN** an activity records the discard, lists the three files and names the undo snapshot

#### Scenario: A message from another thread

- **WHEN** an agent in thread A sends a message to thread B and it is held
- **THEN** an activity of the owner names A and B and shows the message as held; it ends succeeded
  when the message is delivered or the owner discards it (saying which), and failed when it can no
  longer be delivered because thread B was deleted or archived
