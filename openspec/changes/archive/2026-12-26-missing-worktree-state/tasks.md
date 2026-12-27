# Tasks

## 1. Core git and the state decision

- [x] 1.1 `core/git`: `isCommitInBase(repo, sha, base)` (ancestor or squash via `merge-tree`) and a `worktreePath` option on `createWorktree`; verified by `packages/core` tests on a temporary repository (merged, squashed, unmerged; worktree created at the given path).
- [x] 1.2 `shared`: `WorktreeState` type; `decideWorktreeState` in `@funny/shared/worktree-state` with a table test covering every row of design D1.
- [x] 1.3 `readThreadWorktreeFacts` (`@funny/core/git`) gathers the facts (branch local / origin, recorded head, stale registration, in base); verified by a test on a temporary repository for each state.

## 2. Recorded head

- [x] 2.1 Handler records `refs/funny/thread-heads/<id>` on `agent:completed` / `agent:turn-ended` for a worktree thread whose checkout exists; `cleanupWorkspace` removes it for `thread-archived` / `thread-deleted` only; verified by handler and workspace-cleanup tests.

## 3. Actions and routes

- [x] 3.1 `restoreWorktree` (restorable and recoverable lost, same path, prune first) and `continueInNewWorktree` (new branch from base, convert fields); verified by `worktree-recovery.test.ts` (and the core tests on a temporary repository for the git steps), including refusals when the state changed.
- [x] 3.2 Runner routes `GET /:id/worktree-state`, `POST /:id/worktree/restore`, `POST /:id/worktree/continue`; server proxies them owner-only; verified by route tests.
- [x] 3.3 `sendMessage` refuses a missing checkout with `409 worktree-missing`; git middleware message no longer claims who removed it; bulk status lists missing worktrees as `worktreeMissing: true`; verified by the git-routes, bulk-status and thread-routes tests.

## 4. Server: integrated moves to done once

- [x] 4.1 `threads.settleIntegrated` tRPC procedure with the pure `shouldSettleIntegrated` rule; verified by a unit test of the rule and a port test (moves once, not after the thread was in done).

## 5. Client

- [x] 5.1 Data layer: reactive missing-worktree set in git-status, `data/worktree-state/` query and actions, `isWorktreeMissing` predicate; verified by data tests.
- [x] 5.2 `MissingWorktreeNotice` in place of the composer with the actions per state (data-testids, en/es/pt); verified by a component test per state.
- [x] 5.3 Changes / History empty state, dimmed branch chip without numbers, thread-row icon; verified by component tests.

## 6. Integration

- [x] 6.1 `bun run lint` and `bun run typecheck` pass; docs (openwiki threads-and-worktrees) describe the states.
