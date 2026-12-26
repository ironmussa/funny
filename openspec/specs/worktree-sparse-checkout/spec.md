# worktree-sparse-checkout Specification

## Purpose

Lets a project keep large tracked folders out of the worktrees funny creates, so each thread's checkout holds only the files its agent needs, while every commit still contains the whole repository.

## Requirements

### Requirement: Excluded paths are not written to new worktrees

When the project's `.funny.json` (read from the project's checkout) has a non-empty `worktree.exclude` list, every worktree funny creates for the project SHALL contain every tracked file except those matched by the list's valid entries. Entries are gitignore-style patterns relative to the repository root; an entry ending in `/` matches a directory and everything under it.

#### Scenario: A thread worktree leaves out an excluded folder

- **WHEN** `.funny.json` has `"worktree": { "exclude": ["assets/big/"] }` and a thread is created in worktree mode
- **THEN** the worktree contains the repository's other tracked files and no file under `assets/big/`

#### Scenario: No list means a full checkout

- **WHEN** `.funny.json` has no `worktree.exclude`, or an empty one
- **THEN** a new worktree contains every tracked file, exactly as before this change

#### Scenario: Every way of creating a worktree applies the list

- **WHEN** a worktree is created by a new thread, by converting a local thread, by restoring an archived thread's worktree, or from the Worktrees panel
- **THEN** the excluded paths are absent from it

#### Scenario: Existing checkouts are not changed

- **WHEN** a project adds or changes `worktree.exclude`
- **THEN** the main checkout and worktrees created before are not modified

### Requirement: Excluded paths stay in the repository

A sparse worktree SHALL behave like a full one for version control: excluded files SHALL NOT appear as deleted or changed in status or diffs, commits made in the worktree SHALL keep the excluded files of their parent, and pushing SHALL publish them unchanged.

#### Scenario: Status is clean after creation

- **WHEN** a sparse worktree has just been created
- **THEN** funny's git status and uncommitted stats for it report no changes

#### Scenario: A commit keeps excluded files

- **WHEN** the agent commits a change to a non-excluded file in a sparse worktree
- **THEN** the commit's tree still contains the excluded files with their previous content

### Requirement: Invalid entries are dropped and reported

An entry of `worktree.exclude` that is empty, absolute, contains a `..` segment, starts with `-` or `!`, or contains a line break SHALL be ignored. The valid entries SHALL still apply, and the worktree's setup progress SHALL name the ignored entries. A list with no valid entry SHALL give a full checkout.

#### Scenario: One bad entry among good ones

- **WHEN** `worktree.exclude` is `["design/art/", "../outside", "-rf"]`
- **THEN** the worktree leaves out `design/art/`, and the setup progress reports `../outside` and `-rf` as ignored

#### Scenario: A malformed key does not discard the file

- **WHEN** `worktree.exclude` is not a list of strings
- **THEN** the rest of `.funny.json` (ports, env files, postCreate) still applies and the worktree is a full checkout

### Requirement: The sparse step is visible and fails clearly

Creating a sparse worktree SHALL show a setup progress step stating how many paths are excluded. If setting up the sparse checkout fails, the worktree creation SHALL fail with an error naming that step, and the partly created worktree and the branch it created SHALL be removed; funny SHALL NOT fall back to a full checkout.

#### Scenario: Progress shows the step

- **WHEN** a sparse worktree is created
- **THEN** the thread's setup progress lists a completed sparse checkout step with the number of excluded paths

#### Scenario: Failure leaves nothing behind

- **WHEN** the sparse checkout step fails
- **THEN** the thread shows the creation error, and no worktree folder, registration or newly created branch remains

### Requirement: The agent knows which paths are absent

When an agent starts in a checkout that is sparse, its system prompt SHALL list the excluded patterns as read from that checkout, state that those files exist in the repository but not on disk, and say that `git sparse-checkout add <path>` brings one back. An agent in a full checkout SHALL receive no such block.

#### Scenario: Agent in a sparse worktree

- **WHEN** an agent starts in a worktree created with `worktree.exclude: ["production/qa/"]`
- **THEN** its system prompt names `production/qa/` as not checked out and how to restore it

#### Scenario: Agent in a full checkout

- **WHEN** an agent starts in a local thread or a full worktree
- **THEN** its system prompt has no sparse checkout block
