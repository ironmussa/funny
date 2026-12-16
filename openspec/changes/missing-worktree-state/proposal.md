# Proposal

## Why

When a worktree thread's checkout no longer exists (removed by hand, by a cleanup of a merged branch, or by another tool), the thread keeps acting as if it were alive. Its composer accepts a follow-up whose agent cannot start, Changes and History show "Failed to load history", and the branch chip keeps diff numbers from before. The runner's refusal also claims the worktree "was removed outside funny" and suggests recreating it from its branch, without checking either. The user cannot tell whether the work is safe, already merged, or lost, or what to do next.

## What Changes

- The runner decides one **worktree state** for a worktree thread: `present`, or, when its checkout is gone, `restorable` (its branch exists), `integrated` (its branch is gone and its work is in the base branch), `lost` (its branch is gone, its work is not in the base; recoverable when funny still finds its last commit) or `unknown` (its branch is gone and funny has no record of its last commit, so it cannot tell).
- funny records the last commit of each worktree thread's branch under `refs/funny/thread-heads/<threadId>` at the end of every agent turn, so a branch deleted later can still be told apart (integrated or lost) and recovered. Archiving or deleting the thread removes that ref.
- The thread view replaces the composer with a notice that says what happened and offers actions by state:
  - `restorable`: **Restore worktree** (recreated at the same path from its branch, so the agent's session resumes) · **Archive**.
  - `integrated`: **Archive** (primary) · **Continue in a new worktree** (new branch from the current base, same thread, conversation kept). The thread moves to the `done` stage once, the first time it is found integrated; it is never archived on its own.
  - `lost`: **Recover commits** (only when its last commit is found: recreates the branch at that commit and the worktree at the same path) · **Continue in a new worktree** · **Archive**, and says plainly that the work is lost when it cannot be recovered.
  - `unknown`: **Continue in a new worktree** · **Archive**, saying funny cannot tell whether the work reached the base.
- Changes and History say "This thread has no worktree" instead of an error; the branch chip is dimmed and its stale diff numbers hidden; the thread's row in the thread list shows a distinct icon.
- The runner's `409 worktree-missing` message states what is missing, without claiming who removed it or that the branch still exists.
- A follow-up to a thread whose checkout is missing is refused (`409 worktree-missing`) instead of starting an agent in a folder that does not exist.
- Nothing is restored or archived on its own when the thread is opened.

## Capabilities

### New Capabilities

- `missing-worktree-state`: how funny tells, shows and resolves a worktree thread whose checkout no longer exists.

### Modified Capabilities

- None. (Removing the recorded head on archive or delete is a requirement of `missing-worktree-state`: a cleanup for a merged branch must keep it.)

## Impact

- `packages/runtime`: new `services/thread-service/worktree-recovery.ts` (inspection, restore and continue) and a turn-end handler that records the head, routes `GET /api/threads/:id/worktree-state`, `POST /api/threads/:id/worktree/restore`, `POST /api/threads/:id/worktree/continue`; the agent follow-up and the git routes' `worktree-missing` refusal; the turn-end hook that records the head; workspace cleanup removes the ref.
- `packages/core/git`: create a worktree at a given path (restore) and decide whether a commit's work is in a base branch (ancestor, or a squash whose changes the base already has).
- `packages/server`: proxy the three routes (owner only); a `threads.settleIntegrated` tRPC procedure that moves an integrated thread to `done` once (never when it has been in `done` before).
- `packages/shared`: `@funny/shared/worktree-state` (the state type, its decision, its actions and the settle rule).
- `packages/client`: a worktree-state query, the notice in place of the composer, Changes / History empty state, branch chip and thread-row icon, translations (en, es, pt).
