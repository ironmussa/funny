# Proposal

## Why

Every worktree funny creates is a full checkout of every tracked file. In repositories that track large assets (QA evidence, design art, audio, store listings), each thread's worktree writes gigabytes to disk: a 7 GB repository costs 7 GB per worktree, although the agent only needs about 150 MB of code. `.funny.json` already configures how a worktree is set up (`envFiles`, `portGroups`, `postCreate`), but nothing configures which files it contains.

## What Changes

- New optional `.funny.json` key `worktree.exclude`: a list of paths (gitignore-style, relative to the repository root) that new worktrees do not write to disk.
- When the list is not empty, funny creates the worktree with a git sparse checkout (non-cone mode: everything but the listed paths). The excluded files stay in the repository and in every commit; they are only absent from the worktree's disk. Status, diff, commit and push work as before.
- The list is validated: entries that are absolute, climb out with `..`, start with `-` or `!`, or contain a newline are dropped and reported in the worktree's setup progress.
- The setup progress shows a step for the sparse checkout (how many paths were excluded).
- An agent whose checkout is sparse is told, in its system prompt, which paths are not on disk and how to bring one back (`git sparse-checkout add <path>`).
- Applies to every worktree funny creates for a thread or by hand (new thread, convert to worktree, restore, the Worktrees panel). Existing worktrees, the main checkout, the regression proof's temporary checkout and sandbox checkouts are unchanged.

## Capabilities

### New Capabilities

- `worktree-sparse-checkout`: which tracked paths a project keeps out of the worktrees funny creates, how that list is validated, and how the agent learns about it.

### Modified Capabilities

## Impact

- `packages/shared`: `.funny.json` type and schema (`worktree.exclude`), a pure validator of the patterns.
- `packages/core/src/git/worktree.ts`: `createWorktree` / `addWorktree` take the sparse path when the project excludes paths (git CLI, not gitoxide).
- `packages/runtime`: worktree preparation reads the list and reports the step; agent startup adds a `[SPARSE CHECKOUT]` block to the system prefix when the thread's checkout is sparse.
- Native git reads (status, uncommitted stats) must treat skip-worktree files as unchanged; verified by test.
- Docs: `openwiki/domain/threads-and-worktrees.md` (the `.funny.json` reference).
- Requires a git that writes sparse-checkout settings per worktree (git 2.35+, already the case on supported hosts).
