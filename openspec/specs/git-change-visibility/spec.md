# git-change-visibility Specification

## Purpose

When and how a change made to a checkout, by an agent, by the user in a terminal or an editor, or by another tool, reaches the views of funny that show it.

## Requirements

### Requirement: The checkout of a thread open on screen is followed

While a thread's conversation is shown in a visible document, the runner SHALL report changes to its checkout's `HEAD`, refs and index, whether or not its agent runs. The client SHALL renew the request while the thread is shown; the runner SHALL stop following a checkout that no agent and no viewer needs.

#### Scenario: Staging in a terminal on an idle thread

- **WHEN** a thread is open, its agent is stopped, and the user runs `git add` in its checkout
- **THEN** the thread's git status is sent to its owner without any action in funny

#### Scenario: The agent ends while the thread is open

- **WHEN** a thread's agent run completes and the thread is still open
- **THEN** its checkout is still followed

#### Scenario: Nobody renews

- **WHEN** the tab that showed the thread is gone and 90 seconds pass
- **THEN** the checkout is no longer followed

#### Scenario: One of two viewers closes

- **WHEN** a thread is open in two tabs and one of them closes it
- **THEN** the checkout is still followed

### Requirement: Edits that are not staged are reported for open checkouts

For the checkout of a thread open on screen, the runner SHALL report changes to files that git does not ignore. It SHALL NOT watch the folders git ignores, SHALL watch at most 8 checkouts and 8192 folders in each, and SHALL report one checkout at most once every 3 seconds. A checkout above a limit SHALL keep every other guarantee.

#### Scenario: Edit in an editor on an idle thread

- **WHEN** the user saves a tracked file, or creates a file git does not ignore, in the checkout of an open thread whose agent is stopped
- **THEN** the thread's git status is sent to its owner

#### Scenario: Ignored file

- **WHEN** a process writes files that git ignores
- **THEN** nothing is reported

#### Scenario: Thread not on screen

- **WHEN** a file is edited and not staged in the checkout of a thread nobody has open
- **THEN** nothing is reported

#### Scenario: Checkout too large

- **WHEN** a checkout has more folders than the limit
- **THEN** its files are not watched and staging in it is still reported

### Requirement: Git status is refreshed without any notice from the runner

The client SHALL read the git status again when its window gets the focus, and at least every 60 seconds while Changes or History is visible. Changes SHALL load its files again when the status moved.

#### Scenario: Back from the editor beside funny

- **WHEN** the window gets the focus and the tab was never hidden
- **THEN** the open thread's status and changes are read again

#### Scenario: Runner without the native git module

- **WHEN** the runner cannot follow repositories and a file is edited while Changes is visible
- **THEN** Changes shows it at the next poll

#### Scenario: Hidden tab

- **WHEN** the document is hidden
- **THEN** no poll runs

### Requirement: Threads in the list follow their repository

When any branch, tag, remote-tracking ref or stash of a project moves, the client SHALL read again the status of the project's threads on screen, idle ones included, at most once every 10 seconds.

#### Scenario: Commit from a terminal on an idle thread's branch

- **WHEN** a commit is made in a terminal on the branch of an idle thread shown in the list
- **THEN** its status in the list is read again
