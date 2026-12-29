# Tasks

## 1. Pull request action

- [x] 1.1 Add a `draft` option to `createPR` in `packages/core/src/git/remote.ts` and thread it through the runtime's `git-service` `createPR`; verify with a unit test that asserts `--draft` and `--base` appear in the `gh` arguments only when set
- [x] 1.2 Add `base` and `draft` to `CreatePrOpts` and pass them in `RuntimeActionProvider.createPr`, defaulting `base` to the thread's base branch; verify with an adapter test for the explicit and the default case
- [x] 1.3 Make the YAML compiler pass `create_pr.base` / `create_pr.draft` and document them in the `@funny/workflows` schema; verify with a compiler test
- [x] 1.4 Verify `create_pr` exposes the pull request URL as its node output with a workflow test that interpolates it into a later `notify` node

## 2. Agent steps and dispatch

- [x] 2.1 Make `RuntimeActionProvider.spawnAgent` run its child thread in the parent's worktree and branch, and fail when that worktree is missing; verify with a test that fails on the current code (worktree parent → child cwd is the worktree; local parent unchanged; missing worktree → error)
- [x] 2.2 Moved to `durable-workflow-runs` task 4.1: the dispatch route it named no longer exists, and that change's bundle route sets up the worktree of a thread that has none

## 3. Verification

- [x] 3.1 Run `bun run lint` and `bun run typecheck`, and the tests of `packages/core`, `packages/workflows` and `packages/runtime` that cover these files
