# Design

## Context

See proposal.md for the motivation. What shapes the approach:

- **Client today.** `data/git-status/` holds four collections: status by branch key, the thread → key mapping, the project root's status, and (since `b6c486602`) uncommitted lines of checkouts no thread covers. The key comes from the thread (`branchKey`: `sb:<thread>`, `wt:<project>:<branch>:<thread>`, `<project>:<branch>`), so one folder can have several rows.
- **One answer mixes two facts.** `GitStatusInfo.linesAdded` holds the uncommitted lines, but falls back to the lines against the base branch when nothing is uncommitted. The runner also computes one summary for all local threads on the checked-out branch with the _first_ thread's base branch, so a thread with another base gets a wrong comparison.
- **Runner today.** All Git runs in `packages/core/src/git/`, but `statusCache`, `diffSummaryCache` and `uncommittedStatsCache` are separate stale-while-revalidate caches over the same folder, with a bulk cache of 2 s (`gitStatusCache`) above them.
- **Precedent.** `githubGateway` is one entry point protected by `fitness:github-gateway`.
- **Constraints.** `src/data/` uses no DOM globals and only `hooks.ts` imports React. `core` returns `Result`. A request goes only to the runner of the user (or, for a `steer` share, the fixed allow-list on the owner's). Server, runner and client are deployed at different times.

## Goals / Non-Goals

**Goals:**

- One place in the client and one in the runner where a Git question is asked, both enforced by lint.
- Each step can be published, and reverted, without the next.

**Non-Goals:**

- Moving Git state to the server or the database.
- Merging the thread and project HTTP routes: only the client stops seeing two.
- Pull request data (`data/pull-requests/`, `githubGateway`), except the PR fields a status already carries.
- Changing when the runner notices a change (`git-change-visibility`), or the look of any view.
- `packages/core/src/git/` callers that do not serve a view (agents, factory, cleanup) keep calling `core`.

## Decisions

### D1. Repository in the client, Gateway in the runner

The client gets `data/git/` with the usual files: `hooks.ts` (reading subscribes and loads), `read.ts`, `actions.ts` (commands), `store.ts`. It is the only importer of `gitApi`. The runner gets one scan coordinator per folder (D6).

_Alternatives._ An event bus between views: every view would still own a copy and could miss an event. A Zustand Git store: the data layer already has request sharing, freshness and session reset. Only merging the runner's caches: the client copies would still differ.

### D2. Two kinds of entry: checkout and branch comparison

- **Checkout** (a folder): branch at `HEAD`, changed file count, uncommitted lines, worktree missing.
- **Comparison** (repository, branch, base): unpushed and unpulled commits, merged, lines against the base, PR.

A thread's status is a pure join: its comparison, plus its checkout's changes only when its branch is the one checked out there. `GitStatusInfo` stays as the shape views read, so rows and the powerline do not change.

Until step 4 the split is derived from today's answer: `dirtyFileCount > 0` means the lines are the checkout's, otherwise the comparison's. When dirty, the lines against the base are not known and stay absent; no view shows them in that state today.

_Alternative._ One entry per branch: it cannot describe a detached `HEAD`, or two threads with different bases.

### D3. The checkout key says where the folder is

| Case                                        | Key                                      |
| ------------------------------------------- | ---------------------------------------- |
| Sandbox thread                              | `sandbox:<threadId>`                     |
| Thread of another user (shared)             | `shared:<threadId>`                      |
| Thread with a worktree                      | `<projectId>:<normalized worktree path>` |
| Local thread, or the project with no thread | `<projectId>:root`                       |
| Worktree not created yet, scratch thread    | none: nothing is asked or shown          |

The key is computed by one pure function from the thread row; sandbox and scratch are asked of `thread-variant.ts`. This removes the separate project-root row and the per-thread worktree rows.

_Alternative._ The path alone: the root's path is not known on every client, and paths repeat across machines.

### D4. Reading declares interest; one planner asks

A mounted hook registers its keys. A planner turns the registered keys into requests: a project's threads go in the bulk request, and a single request is sent only for what the bulk one does not cover (sandbox, shared, project root with no thread, checkouts of no thread). The open thread is therefore no longer asked for twice. The visible-thread scope, the limit of 200 ids, the 5 s freshness and the memory of removed worktrees stay as they are.

Answers carry the sequence number reserved when the request was made; an older one never overwrites a newer one (already so today, moved to the new entries).

### D5. Commands know what they change

Each action is one function `command(checkout, input)`. A table declares the views each command makes stale (`status`, `diff`, `branches`, `history`, `uncommitted-stats`, plus `stash` and `worktrees`), typed so that a command without an entry does not compile. The thread and project methods of `gitApi` are chosen inside `data/git/` from the target.

Safety for commands that can lose work (revert, discard, reset, drop stash, checkout over changes):

- The target and file list are captured when the confirmation opens and travel with it; the command never reads "the open thread".
- No optimistic write and no retry. After a failure or a lost answer, the checkout is read again.
- They move last within step 3, in their own commits, after tests that record today's exact requests (method, route, body) pass against both the old and the new code.
- The runner's undo snapshots (`git-undo-snapshots`) are unchanged.

_Alternative._ Moving all actions at once: rejected, since a mistake here costs the user's work.

### D6. One scan per folder in the runner

`core/src/git/` gets a scan coordinator keyed by folder. A scan yields the file list with line counts; status, uncommitted lines and diff summary are derived from it. It replaces the working-tree part of the three caches with one stale-while-revalidate entry (same 1 s fresh, 5 min stale) and one invalidation, `invalidateCheckout(cwd)`. The comparison with a base is cached apart, keyed by the commits it compares, so it is computed for each base.

The three questions do not have equal cost: the diff summary has exclusions and a file limit. So the unlimited scan is shared only if it is not slower than today's status on a large repository; step 4 starts by measuring that. If it is slower, the coordinator keeps two levels (counts, then files), where the second also answers the first. The spec holds in both cases.

**Measured** (native module, median of 15 runs, files already in the disk cache, ext4, 2026-12-28):

| Repository                                  | Status | Uncommitted lines | File list, no limit | The three, as today | One scan |
| ------------------------------------------- | ------ | ----------------- | ------------------- | ------------------- | -------- |
| 1,500 files, 8 changed                      | 7 ms   | 7 ms              | 6 ms                | 21 ms               | 7 ms     |
| funny, 7,500 files, 5 changed               | 14 ms  | 15 ms             | 11 ms               | 44 ms               | 13 ms    |
| 80,000 files, 400 changed and 300 untracked | 65 ms  | 63 ms             | 54 ms               | 188 ms              | 55 ms    |

The unlimited file list is not slower than today's status, so there is **one level**: every answer comes from the file list, and exclusions and the file limit are applied to it afterwards.

The measurement also showed that the answers disagreed on the same folder, whatever the moment: the status counted the lines of only the first 200 new files (12,800 lines where the list has 18,800), the list ignored `.gitattributes` and tracked files over 512 KB, and a file with staged and unstaged changes had only its staged lines in the list. The native scan now returns the exact totals with the list, and the two duplicate scans are removed from it.

**Checked in the app** (`dev:instance`, `git.scan` spans, 2026-12-28): a project with two local threads and two worktree threads, one local thread open with Changes, opened five times after a first one.

|                                    | Before (`88e0dbf5a`) | After         |
| ---------------------------------- | -------------------- | ------------- |
| Scans per opening                  | 5, every time        | 3, every time |
| Scans of the project's folder      | 3                    | 1             |
| Time scanning that folder (median) | 9 ms                 | 3 ms          |

The repository has 200 files, so the times only show the proportion; the table above has the large ones.

_Alternative._ Keeping three caches with a shared invalidation: they would still scan at different moments and disagree.

### D7. One notice, added to the present ones

`git:status` and `git:refs-updated` gain an optional `checkouts: [{ key, changed[] }]`. The present fields remain. A client that gets no `checkouts` maps the project or thread to the shown keys, which is today's behavior. The runner leaves the field out when it cannot name the folders (moved refs may concern any of them; a remote's change names branches), and the server takes it out of what it mirrors to the people a thread is shared with, since a key can hold the owner's path. Both key functions, client and runner, come from one module in `@funny/shared`, so they cannot drift as `branchKey` and `computeBranchKey` did.

### D8. The lint rule starts in step 1

`fitness:client-git` fails on an import of `lib/api/git` outside `data/git/`, except for a list of today's files. It also fails when a listed file no longer needs to be there, so the list only shrinks. Step 5 deletes the list. The runner side gets the same for the raw native scan calls outside the coordinator.

## Walkthrough

Every scenario of the two specs, checked on 2026-12-28 in a `dev:instance` with a throwaway repository: two local threads on `main` with different bases, one on a branch not checked out, two in one worktree, one whose worktree is being prepared and one in a sandbox. Requests were counted in the browser. "Test" marks what was only checked by an automated test.

| Scenario                                         | Result                                                                                                                                                          |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Graph and prompt bar                             | Passed: read on every animation frame through three edits, the two figures never differed                                                                       |
| Project and local thread on the same folder      | Passed                                                                                                                                                          |
| Two threads in one worktree                      | Passed                                                                                                                                                          |
| Sandbox thread                                   | **Failed, fixed**: it showed the project folder's changes. The bug is older than this change: the server did not tell the runner which threads are in a sandbox |
| Thread shared by another user                    | Test (`git-entries.test.ts`): it needs a second user with a runner of their own                                                                                 |
| Worktree not created yet                         | Passed: no figures                                                                                                                                              |
| Thread on a branch that is not checked out       | Passed: its commits, none of the folder's changes                                                                                                               |
| Two base branches                                | Passed: same uncommitted lines, each its own base lines                                                                                                         |
| Several views open together                      | Passed: no thread asked for twice                                                                                                                               |
| Open thread also in the list                     | Passed                                                                                                                                                          |
| Nobody looks                                     | **Failed, fixed**: the thread list asked while a view or the user hid the left pane. It now asks for nothing, and asks again when it comes back                 |
| Commit from Changes                              | Passed                                                                                                                                                          |
| Late answer                                      | Passed: an answer held until after the commit did not bring the old lines back                                                                                  |
| The view is closed first                         | Passed, with a pull                                                                                                                                             |
| Another thread is opened during the confirmation | Passed: only the confirmed thread's file was discarded                                                                                                          |
| Discard fails                                    | Passed: one request, an error shown, the state read again                                                                                                       |
| Older runner                                     | Test                                                                                                                                                            |
| Status and uncommitted lines together            | Test, and the scan count of task 4.7                                                                                                                            |
| Write during a scan                              | Test (`checkout-state.test.ts`)                                                                                                                                 |
| Different folders                                | Test (`checkout-state.test.ts`)                                                                                                                                 |
| Edit in a worktree                               | Passed: only that worktree was read again                                                                                                                       |
| Earlier client                                   | Test                                                                                                                                                            |

## Risks / Trade-offs

- [An action discards work in the wrong checkout] → D5: captured target, no retry, request-recording tests, moved last.
- [Fewer entries hide a real difference between threads in one folder] → the comparison entry keeps base and PR per thread; spec scenarios for two bases and for a branch not checked out.
- [A shared or sandbox checkout leaks into a local one] → own key prefixes, tested as a table over every kind of thread.
- [A central entry re-renders more views] → hooks keep today's equality and select only their key; compare `ui.react_commit` before and after on a built client.
- [The shared scan is slower on a large repository] → measured before the choice in D6.
- [A long migration leaves two ways of doing things] → the exception list shows what remains and cannot grow.
- [Others are editing the same files] → small commits, one hook at a time.

## Migration Plan

1. Steps 1 to 3 change only the client. Each is reverted by reverting its commits; there is no stored data to convert.
2. Step 4 changes runner and shared types. Additive fields let runner and client be deployed in any order, including sandbox runners, which keep their old version until recreated.
3. Step 5 removes the exception list and the thread/project duplicates of `gitApi` no caller uses.

Each step ends with a check in a separate instance (`bun run dev:instance`), never on the user's own funny.
