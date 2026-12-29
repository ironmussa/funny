# missing-worktree-state Specification

## Purpose

How funny tells, shows and resolves a worktree thread whose checkout no longer exists: which of a few states it is in, what the user sees in place of the composer, and the actions that restore, recover or continue it.

## Requirements

### Requirement: One worktree state per worktree thread

For a worktree thread, the runner the thread runs on SHALL decide one worktree state from the repository:

- `present` when the thread's checkout exists;
- `restorable` when the checkout is missing and the thread's branch exists (locally, or as `origin/<branch>`);
- `integrated` when the checkout and branch are missing and the thread's last known commit's changes are in its base branch (the commit is an ancestor of the base, or merging it into the base changes nothing);
- `lost` when the checkout and branch are missing and the last known commit's changes are not in the base; it SHALL say whether that commit can still be recovered;
- `unknown` when the checkout and branch are missing and funny has no record of the branch's last commit.

The state SHALL be computed when asked, from the repository, and never from a value the browser sends.

#### Scenario: Worktree folder deleted, branch kept

- **WHEN** a worktree thread's folder was deleted and its branch still exists
- **THEN** its worktree state is `restorable`

#### Scenario: Branch squash-merged and deleted

- **WHEN** a worktree thread's worktree and branch were removed after its commits were squashed into the base branch
- **THEN** its worktree state is `integrated`

#### Scenario: Branch deleted without merging

- **WHEN** a worktree thread's worktree and branch were removed and its last commit's changes are not in the base
- **THEN** its worktree state is `lost` and says the commit can be recovered

#### Scenario: No record of the branch

- **WHEN** a worktree thread's worktree and branch are gone and funny never recorded its last commit
- **THEN** its worktree state is `unknown`

### Requirement: funny records each worktree thread's last commit

At the end of every agent turn of a worktree thread whose checkout exists, funny SHALL record the commit its branch points to in the repository, under a funny-owned ref that is not pushed. Archiving or deleting the thread SHALL remove that record; removing the worktree for any other reason SHALL keep it.

#### Scenario: Branch deleted after a turn

- **WHEN** an agent turn of a worktree thread ends and its branch is deleted later
- **THEN** funny still knows the commit the branch pointed to and can recover it

#### Scenario: Thread archived

- **WHEN** a worktree thread is archived
- **THEN** its recorded commit is removed from the repository

### Requirement: The composer is replaced by a notice

When the open thread's worktree state is not `present`, the thread view SHALL show, in place of the composer, a notice that says what is missing and what happened to the work, with the actions of its state:

- `restorable`: Restore worktree, Archive;
- `integrated`: Archive (primary), Continue in a new worktree;
- `lost`: Recover commits (only when the commit can be recovered), Continue in a new worktree, Archive; when the commit cannot be recovered the notice SHALL say the work is lost;
- `unknown`: Continue in a new worktree, Archive; the notice SHALL say funny cannot tell whether the work reached the base branch.

For a read-only thread, whose agent can never change files, the notice SHALL instead offer Continue in a new thread as the primary action (a normal thread in worktree mode, with a link to this one), then its state's restore or continue action worded as reopening it to ask questions, and SHALL NOT promise that this thread can make another change. The read-only thread SHALL stay read-only.

The conversation SHALL stay readable. The notice SHALL NOT say who or what removed the worktree.

#### Scenario: Opening a thread whose worktree was deleted

- **WHEN** the user opens a thread whose state is `restorable`
- **THEN** no composer is shown, and the notice offers Restore worktree and Archive

#### Scenario: Read-only thread of an automation

- **WHEN** the user opens an automation's read-only thread whose worktree funny removed
- **THEN** the notice offers Continue in a new thread first, and Reopen to ask questions

#### Scenario: Lost work that cannot be recovered

- **WHEN** the state is `lost` and the commit cannot be recovered
- **THEN** the notice says the work is lost and does not offer Recover commits

### Requirement: Restore and recover keep the same path

Restore worktree and Recover commits SHALL recreate the worktree at the thread's recorded path (Recover commits first recreates the branch at the recorded commit), so the agent's session resumes as before. Each SHALL be refused when the state no longer allows it (the checkout exists, or the branch or commit is gone), and when the path is occupied by something else. Uncommitted changes the worktree had SHALL NOT be claimed as recovered.

#### Scenario: Restore

- **WHEN** the user restores a `restorable` thread
- **THEN** its worktree exists again at the same path on its branch, the composer is back, and the next follow-up resumes the same agent session

#### Scenario: Restore when the branch is gone meanwhile

- **WHEN** the user restores a thread whose branch was deleted after the notice was shown
- **THEN** the restore is refused and the notice shows the thread's new state

### Requirement: A worktree funny removed is missing too

A worktree thread whose recorded path funny cleared when it removed the worktree (a storage cleanup, an archive, a move to done), or whose worktree could not be created, SHALL be treated as a thread whose checkout is missing, in every stage: the notice takes the composer's place and a follow-up is refused with `worktree-missing`. A thread whose worktree is still to come (being set up, or a backlog thread not started) and a sandbox thread SHALL NOT be.

Restore and Recover commits SHALL then create the worktree at a new path, on a new branch name when the thread's was cleared, and the agent's next start SHALL rebuild its context from the conversation. The thread's row in lists SHALL NOT report such a worktree as missing.

#### Scenario: Follow-up after a storage cleanup

- **WHEN** the user opens a thread in review or done whose worktree funny removed
- **THEN** the notice with its actions is shown instead of the composer

#### Scenario: Worktree still being set up

- **WHEN** the user opens a thread whose worktree is being created
- **THEN** no notice is shown

### Requirement: Continue in a new worktree keeps the thread

Continue in a new worktree SHALL create a new branch and worktree from the thread's current base branch, point the same thread at them, and keep its conversation; the agent's next start SHALL rebuild its context from the conversation. It SHALL be offered only when the branch is gone (`integrated`, `lost`, `unknown`).

#### Scenario: Another change after merging

- **WHEN** the user chooses Continue in a new worktree on an `integrated` thread
- **THEN** the thread has a new branch from the current base, its conversation is intact, and the composer is back

### Requirement: An integrated thread moves to done once

The first time a thread is found `integrated`, it SHALL move to the `done` stage through the board's stage writer, unless it is archived, already in `done`, or has been in `done` before. It SHALL never be archived on its own.

#### Scenario: Thread moved back by the user

- **WHEN** an integrated thread was moved to `done`, and the user moved it to `review`
- **THEN** opening it again leaves it in `review`

### Requirement: Nothing acts on its own when the thread is opened

Opening a thread whose checkout is missing SHALL NOT recreate the worktree, recreate the branch, or archive the thread.

#### Scenario: Opening a restorable thread

- **WHEN** the user opens a `restorable` thread
- **THEN** its worktree folder is not created until the user chooses Restore worktree

### Requirement: Git panels and badges show the missing worktree

For a thread whose checkout is missing, Changes and History SHALL say the thread has no worktree instead of showing an error; the branch chip SHALL be dimmed and SHALL NOT show diff numbers; the thread's row in the thread list SHALL show a distinct icon. The runner's refusal of a git request or follow-up for such a thread SHALL say the worktree is missing, without claiming who removed it or that its branch exists.

#### Scenario: History of a thread without worktree

- **WHEN** the user opens History for a thread whose checkout is missing
- **THEN** it says the thread has no worktree, not that the history failed to load

#### Scenario: Follow-up to a thread without worktree

- **WHEN** a follow-up is sent to a thread whose checkout is missing
- **THEN** the runner refuses it with `worktree-missing` and no agent is started
