# Design

## Context

- The runner already tells a missing checkout (`isWorktreeCheckoutMissing` in `runtime/services/thread-context.ts`: worktree mode, `worktreePath` set, no `<path>/.git`). The git routes answer `409 worktree-missing` with a message that claims the worktree "was removed outside funny" and suggests its branch. The client remembers the refusal (`missingWorktrees` in `data/git-status/actions.ts`) only to stop asking again; nothing renders it.
- The bulk status (`routes/git/status.ts`) skips a missing worktree, so the thread keeps the last status the client had (the `+11323` the user saw).
- A follow-up resolves the worktree path and starts an agent in a folder that does not exist.
- Worktrees are created only through `prepareWorktree` (`thread-service/worktree-preparation.ts`) over `createWorktree` (`core/git/worktree.ts`), which picks a free path from the branch name. The convert / move-to-worktree flows already move a thread to a new checkout and rebuild the agent's context (`sessionId: null`, `contextRecoveryReason: 'worktree-convert'`).
- funny's own cleanups remove a worktree without archiving its thread (`thread-done`, `merged`, `auto-cleanup`), so the case is not only "removed by hand".
- Only the runner sees the repository; the server owns stage history.

## Goals / Non-Goals

**Goals:**

- One state per worktree thread, decided by the runner from the repository, shown the same way in every panel.
- Actions that restore (same path, same session), recover (from a recorded commit) or continue (new branch, same thread).
- A truthful message: what is missing, never who removed it.

**Non-Goals:**

- Recovering uncommitted changes of a deleted worktree.
- Detecting the state of threads that were never worktree threads, or of local threads.
- Persisting the state in the database: it is computed when asked.
- Asking GitHub whether a pull request was merged (no network on this path); `integrated` is decided from local refs.

## Decisions

### D1. The runner decides, as a pure function over facts

`decideWorktreeState(facts)` in `@funny/shared/worktree-state` (shared with the client, which reads the actions of a state from the same module), pure and tested as a table. Facts, gathered by `readThreadWorktreeFacts` (`@funny/core/git`) from the project repository and used by `services/thread-service/worktree-recovery.ts`:

| checkoutExists | branchExists | headCommit | inBase | state                                |
| -------------- | ------------ | ---------- | ------ | ------------------------------------ |
| yes            | –            | –          | –      | `present`                            |
| no             | yes          | –          | –      | `restorable`                         |
| no             | no           | none       | –      | `unknown`                            |
| no             | no           | sha        | yes    | `integrated`                         |
| no             | no           | sha        | no     | `lost` (`recoverable: commitExists`) |

`branchExists` is `refs/heads/<branch>` or `refs/remotes/origin/<branch>`. `headCommit` is the recorded head (D2), else the commit a stale worktree registration of that path still names. `inBase` is decided in `core/git` (`isCommitInBase`): the commit is an ancestor of the base (`merge-base --is-ancestor`), or merging it into the base gives the base's own tree (`merge-tree --write-tree`), which covers squash merges. The base is the thread's `baseBranch`, local then `origin/<base>`.

Alternatives: deciding on the server (it cannot see the repository); asking GitHub for a merged pull request (network on a read the UI makes on open, and the landing here is often a local squash).

### D2. The last commit is recorded as a funny ref

At every `agent:completed` / `agent:turn-ended` of a worktree thread whose checkout exists, a handler runs `git update-ref refs/funny/thread-heads/<threadId> HEAD` in the worktree (refs are shared with the project repository). `refs/funny/*` is not pushed and is already hidden from the graph. It also keeps the commit from garbage collection, which is what makes `lost` recoverable. `cleanupWorkspace` removes it for `thread-archived` and `thread-deleted` only; a cleanup for a merged branch or a thread moved to Done keeps it, since the thread is still there.

Alternative: a `threads.head_sha` column (a migration and a data-channel write per turn for the same information).

### D3. Restore and recover recreate the worktree at the recorded path

`restore` (`worktree-recovery.ts`) re-inspects first and refuses unless the state is `restorable` or recoverable `lost`. For `lost` it first creates the branch at the recorded commit (`git branch <branch> <sha>`, refused if the name exists). It then runs `git worktree prune` (clears only registrations whose folder is gone, the stale one of this path included) and `prepareWorktree` with a new `worktreePath` option that `createWorktree` uses instead of picking one; the path must be inside the project's worktree base and not exist. The thread row is not changed (same path, branch and `sessionId`), so the next follow-up resumes the same session. A branch only on `origin` is checked out as a local branch tracking it.

### D4. Continue in a new worktree reuses the convert flow

`continueInNewWorktree` (`worktree-recovery.ts`) refuses unless the state is `integrated`, `lost` or `unknown`. It picks a free branch name (`<project>/<slug>-<id6>`, then `-2`, `-3`…), creates it from the thread's base branch with `prepareWorktree` and writes the convert fields (`mode: 'worktree'`, `branch`, `worktreePath`, `sessionId: null`, `contextRecoveryReason: 'worktree-convert'`), so the agent's next start rebuilds its context from the conversation.

### D5. Routes and authorization

Runner: `GET /api/threads/:id/worktree-state`, `POST /api/threads/:id/worktree/restore`, `POST /api/threads/:id/worktree/continue`. Server: owner only (`requireThreadOwner` + `proxyToRunner`), like `convert-to-worktree`. Restore and continue answer the new state.

### D6. Integrated moves to done once, on the server

The client, on reading `integrated` for the open thread, calls `threads.settleIntegrated` (tRPC, `threadProcedure('owner')`). The server moves the thread to `done` through `ThreadsPort.setStage` only when it is not archived, not in `done`, and its stage history has no row into `done`. The rule is the pure `shouldSettleIntegrated(thread, enteredDoneBefore)`. Trusting the owner's client here is safe: the owner may move their own thread to `done` anyway; the rule only keeps the move from repeating.

### D7. The follow-up and git refusals

`sendMessage` refuses a thread whose checkout is missing with `409 worktree-missing` before anything runs. The git middleware's message becomes "This thread's worktree no longer exists at <path>." with no claim about who removed it or what still exists. Both share one message constant.

### D8. Client

- `data/worktree-state/` (query, hooks, actions): the open worktree thread's state, fetched when the thread is a worktree thread and its git status was refused with `worktree-missing` or the thread is opened; refetched after an action. Actions are plain requests followed by an invalidation (the UI waits on them).
- The git-status data keeps the missing set reactive (`useWorktreeMissing(threadId)`), filled from the `409` and from the bulk status, which now lists a missing worktree as `{ threadId, worktreeMissing: true }` instead of skipping it.
- `MissingWorktreeNotice` replaces `PromptInput` in the thread view. Changes / History render `NoWorktreeState`. `BranchBadge` gets a `missing` prop (dimmed, no numbers). `ThreadItem` shows a `FolderX` icon. A predicate `isWorktreeMissing(thread, status)` in `lib/thread-variant.ts` is the one place the client decides it.

## Risks / Trade-offs

- [`merge-tree --write-tree` needs git ≥ 2.38] → when it fails, only the ancestor check is used; a squash merge then reads as `lost` (recoverable), which still offers the right actions.
- [Threads from before this change have no recorded head] → their deleted branches read as `unknown`, which says so instead of guessing.
- [A recorded head keeps objects alive] → bounded to one ref per live thread; removed on archive and delete.
- [A base that moved on and conflicts with the squash] → `merge-tree` reports a conflict and the state is `lost` (recoverable); the user can still archive.
