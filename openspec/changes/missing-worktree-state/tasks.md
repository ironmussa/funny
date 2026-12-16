# Tasks

## 1. Core git and the state decision

- [ ] 1.1 `core/git`: `isCommitInBase(repo, sha, base)` (ancestor or squash via `merge-tree`) and a `worktreePath` option on `createWorktree`; verified by `packages/core` tests on a temporary repository (merged, squashed, unmerged; worktree created at the given path).
- [ ] 1.2 `shared`: `WorktreeState` type; runtime `services/missing-worktree/state.ts` `decideWorktreeState` with a table test covering every row of design D1.
- [ ] 1.3 Runtime `inspectWorktree` gathers the facts (branch local / origin, recorded head, stale registration, in base); verified by a test on a temporary repository for each state.

## 2. Recorded head

- [ ] 2.1 Handler records `refs/funny/thread-heads/<id>` on `agent:completed` / `agent:turn-ended` for a worktree thread whose checkout exists; `cleanupWorkspace` removes it for `thread-archived` / `thread-deleted` only; verified by handler and workspace-cleanup tests.

## 3. Actions and routes

- [ ] 3.1 `restoreWorktree` (restorable and recoverable lost, same path, prune first) and `continueInNewWorktree` (new branch from base, convert fields); verified by tests on a temporary repository, including refusals when the state changed.
- [ ] 3.2 Runner routes `GET /:id/worktree-state`, `POST /:id/worktree/restore`, `POST /:id/worktree/continue`; server proxies them owner-only; verified by route tests.
- [ ] 3.3 `sendMessage` refuses a missing checkout with `409 worktree-missing`; git middleware message no longer claims who removed it; bulk status lists missing worktrees as `worktreeMissing: true`; verified by the existing git-routes test updated and a messaging test.

## 4. Server: integrated moves to done once

- [ ] 4.1 `threads.settleIntegrated` tRPC procedure with the pure `shouldSettleIntegrated` rule; verified by a unit test of the rule and a port test (moves once, not after the thread was in done).

## 5. Client

- [ ] 5.1 Data layer: reactive missing-worktree set in git-status, `data/worktree-state/` query and actions, `isWorktreeMissing` predicate; verified by data tests.
- [ ] 5.2 `MissingWorktreeNotice` in place of the composer with the actions per state (data-testids, en/es/pt); verified by a component test per state.
- [ ] 5.3 Changes / History empty state, dimmed branch chip without numbers, thread-row icon; verified by component tests.

## 6. Integration

- [ ] 6.1 `bun run lint` and `bun run typecheck` pass; docs (openwiki threads-and-worktrees) describe the states.
