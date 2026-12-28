# git-checkout-state Specification

## Purpose

What funny shows about a Git checkout and its branches comes from one shared state per user session, so every view agrees, nothing is asked for twice, and one action or notice brings all of them up to date.

## Requirements

### Requirement: Every view shows the same state of a checkout

The client SHALL keep one state per checkout, and every view that shows a fact about that checkout SHALL show it from that state. A checkout SHALL be identified by where its folder is, not by the thread or view that asks.

#### Scenario: Graph and prompt bar

- **WHEN** the uncommitted lines of a checkout change while the History graph and the bar under the prompt both show it
- **THEN** both show the new numbers in the same update

#### Scenario: Project and local thread on the same folder

- **WHEN** a project is shown with no thread open and one of its local threads, working on the checked-out branch, is in the list
- **THEN** both show the same uncommitted changes from the same state

#### Scenario: Two threads in one worktree

- **WHEN** two threads of the user work in the same worktree folder
- **THEN** both show the same uncommitted changes

### Requirement: Separate checkouts are never mixed

The client SHALL keep apart the checkouts of different folders, of each sandbox, and of each runner owner, even when their project and branch have the same name.

#### Scenario: Sandbox thread

- **WHEN** a sandbox thread and a local thread are on a branch of the same name
- **THEN** a change in the sandbox does not alter what the local thread shows

#### Scenario: Thread shared by another user

- **WHEN** a user opens a thread another user shared with them, of a project they also have on their own runner
- **THEN** the shared thread's state is not shown as the state of their own checkout

#### Scenario: Worktree not created yet

- **WHEN** a worktree thread exists and its folder is still being prepared
- **THEN** it shows no Git state, and never the project folder's

### Requirement: Folder changes and branch comparison are separate facts

The client SHALL tell the uncommitted changes of a checkout from the comparison of a branch with its base branch (commits, lines, merged or not, pull request). A thread whose branch is not checked out SHALL show its branch's comparison, and SHALL NOT show the folder's uncommitted changes as its own.

#### Scenario: Thread on a branch that is not checked out

- **WHEN** a local thread is on branch `a` and the project folder has branch `b` checked out with uncommitted changes
- **THEN** the thread shows the committed difference of `a` and none of the changes made on `b`

#### Scenario: Two base branches

- **WHEN** two local threads on the checked-out branch have different base branches
- **THEN** each is compared with its own base, and both show the same uncommitted changes

### Requirement: One question is asked once

Views that need the same fact at the same time SHALL share one request. A checkout that an answer already covers SHALL NOT be asked for by another request while that answer is fresh.

#### Scenario: Several views open together

- **WHEN** the thread list, the History graph and Changes open at once on one checkout
- **THEN** its status is requested once

#### Scenario: Open thread also in the list

- **WHEN** a project's threads are asked for in one request and the open thread is one of them
- **THEN** no separate status request is sent for the open thread

#### Scenario: Nobody looks

- **WHEN** no view on screen shows a checkout
- **THEN** nothing is requested for it

### Requirement: An action refreshes everything it changed

After a Git action made in funny, every fact the action can change SHALL be brought up to date in every view, whether or not the view that started it is still open. An older answer that arrives later SHALL NOT replace a newer one.

#### Scenario: Commit from Changes

- **WHEN** the user commits from Changes while the History graph is visible
- **THEN** the graph shows the new commit and no longer shows the committed lines as uncommitted

#### Scenario: Late answer

- **WHEN** a status requested before a commit arrives after the status requested because of it
- **THEN** the state after the commit stays

#### Scenario: The view is closed first

- **WHEN** the user starts a pull and closes the panel before it ends
- **THEN** the other views show the result of the pull

### Requirement: Git actions keep the user's work safe

An action that can discard uncommitted work SHALL act on the checkout and files the user confirmed, SHALL run once for each confirmation, and SHALL NOT be repeated automatically after a failure. Its result SHALL be shown only once the runner confirmed it.

#### Scenario: Another thread is opened during the confirmation

- **WHEN** the user asks to discard files, opens another thread, and then confirms
- **THEN** the files are discarded in the checkout the question was about, or nothing is discarded

#### Scenario: Discard fails

- **WHEN** the runner fails or its answer is lost while files are discarded
- **THEN** the action is not sent again, the error is shown, and the state is read again

### Requirement: A notice that names no checkout concerns them all

When a notice cannot name the checkouts it is about (the refs of a repository moved, or the viewer is somebody the thread is shared with), the client SHALL read again every checkout on screen it can concern.

#### Scenario: A background fetch moves the refs

- **WHEN** a notice arrives that names only a project or a thread
- **THEN** the shown checkouts it can concern are read again
