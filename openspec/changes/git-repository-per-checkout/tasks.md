# Tasks

## 1. Checkout and branch status

- [x] 1.1 Add the checkout key function to `@funny/shared` (design D3) and verify with a table test over local, worktree, worktree being prepared, sandbox, shared, scratch and project-root cases
- [x] 1.2 Create `data/git/` with checkout and comparison entries and the pure join into `GitStatusInfo` (D2); verify with tests for a branch not checked out, two base branches, a detached `HEAD`, a missing worktree, and a late answer that must not win
- [x] 1.3 Add the request planner (D4) and verify with tests that count requests: list, graph and Changes together ask once; the open thread is not asked for apart; nothing on screen asks for nothing
- [x] 1.4 Move the readers of `data/git-status/` to `data/git/` and delete the old folder, including the separate project-root and `checkoutStats` rows; verify that `graph-chips-share-git-status.test.ts` and the present git-status tests pass, with a new test for project root and local thread sharing one entry
- [x] 1.5 Route `git:status` and `git:refs-updated` to the entries, mapping notices without a checkout to the shown keys; verify with event tests that use today's payloads
- [x] 1.6 Add `fitness:client-git` with its shrinking exception list to `bun run lint` (D8); verify with `--self-test` and by seeing it fail on a new direct call and on an exception no longer needed
- [x] 1.7 Update `CLAUDE.md` (data layer), `GLOSSARY.md` (checkout, branch comparison) and add an ADR; verify that every path they name exists
- [x] 1.8 In a `dev:instance`, edit, stage and commit from a terminal with the graph and the prompt bar visible; verify that both change together, and record the status requests in the network log before and after
  - Measured on 2026-12-28 with three threads and one worktree without a thread, the graph and the prompt bar visible. Both showed each edit, stage and commit in the same DOM update.
  - Status requests on page load: 4 before, 3 after (the open thread was in 3 of them, now in 1).
  - Status requests for one edit, one stage and one commit: 5 before, 4 after. The commit still makes two: one at once for every thread, and one for the open thread about 6 s later.

## 2. The other reads

- [x] 2.1 Move diff summary and file diffs out of `use-diff-data`, `use-file-tree-state`, `ChangedFilesSummary` and the tool cards; verify with their present tests and one where two views share a file's diff
- [x] 2.2 Move commit log, graph log, authors, commit detail and branch files (`use-commit-graph-log`, `use-graph-authors`, `use-graph-remote-data`, `CommitDetailDialog`, `BranchUncommittedDialog`, `ActivityPane`); verify that paging and scroll tests pass
- [x] 2.3 Move the stash list and stash diffs; verify that a stash made in one view appears in another without a request of its own
- [x] 2.4 Give the worktree list one source for `WorktreeSettings`, `use-worktree-branches` and `data/projects/worktrees`; verify that opening the graph and the Worktrees tool together lists worktrees once
- [x] 2.5 Remove the moved files from the exception list, update the data layer docs, and compare `ui.react_commit` on a built client before and after; verify that lint passes and report the figures
  - Measured on 2026-12-28 on profiling builds of `b6c486602` (before group 1) and of this group, three runs each from the same saved state: 24 threads, 10 worktrees, 415 commits, History open. Scenario: load, six thread switches, an edit, stage and commit from a terminal, then Worktrees, Changes and Stash opened.
  - `ui.react_commit` (commits of 50 ms or more): 1 per run before and after, the conversation's first render. Render time of all surfaces, median: History 316 ms before, 319 ms after; conversation 319 and 306 ms; sidebar 69 and 86 ms, with the same number of commits; prompt 110 and 100 ms.
  - Git requests per run: 92 to 93 before, 68 after. Six thread switches: 62 to 63 before, 41 after. Worktree list: 10 before, 2 after. File diffs: 11 to 12 before, 6 after. Change summaries: 18 before, 12 after.

## 3. Actions as commands

- [x] 3.1 Record today's requests (method, route, body) of every action, for thread and project, in tests; verify that they pass on the unchanged code
- [x] 3.2 Add the command layer with the typed table of what each command makes stale (D5); verify that a command with no entry fails the type check
- [x] 3.3 Move stage, unstage, ignore, commit, push, fetch, pull and branch creation; verify with 3.1 and a test that each refreshes every view its table names, also after the starting view is unmounted
- [x] 3.4 Move merge, rebase, cherry-pick, conflict resolution and the commit workflow; verify with 3.1 and tests of the conflict paths
- [x] 3.5 Move revert, discard, reset, checkout and the stash actions, one commit each; verify with 3.1 and tests that the confirmed target is used after another thread is opened, that each confirmation sends one request, and that a failure is not sent again
- [x] 3.6 In a `dev:instance` with a throwaway repository, run each action of 3.5 on a thread, a worktree and a project; verify with `git status` in a terminal that only the confirmed files changed
- [x] 3.7 Remove the moved files from the exception list and document commands in `CLAUDE.md`; verify that lint passes

## 4. One scan and one notice in the runner

- [x] 4.1 Measure status, uncommitted lines and diff summary, apart and as one scan, on a small and a large repository in about a minute; write the figures and the choice of one or two levels into design.md D6
- [x] 4.2 Add the scan coordinator to `core/src/git/` and derive the three answers from it; verify with tests for concurrent questions, a write during a scan, two folders, a cancelled caller and a missing native module
- [x] 4.3 Compare each thread with its own base and send uncommitted and base lines as separate added fields; verify with a test of two local threads with different bases, which fails on today's code
- [x] 4.4 Replace the separate invalidations with `invalidateCheckout(cwd)`; verify that a test over every Git write reads the new state right after
- [x] 4.5 Add `checkouts` to both notices (D7) and use it in the client; verify new client with old payload, old client's fields in the new payload, and that a user who may not see a checkout gets no notice
- [x] 4.6 Add the runner side of the lint rule and update OpenWiki; verify with `--self-test`
- [x] 4.7 Check in a `dev:instance` with telemetry that opening a project scans each folder once; record scan count and time before and after

## 5. Close the rule

- [x] 5.1 Delete the exception list and the duplicate `gitApi` methods without a caller; verify with `bun run lint`, `bun run typecheck` and the fallow audit
- [x] 5.2 Run the full client, core and runtime test suites and walk through every scenario of `git-checkout-state` in a `dev:instance`; record the result of each
  - Client 6344, core 1551, runtime 4566 and server 5475 tests pass. Results per scenario are in design.md, Walkthrough: two failed and were fixed (a sandbox thread's figures, the hidden thread list).
- [x] 5.3 Remove what was kept for another version of the runner or the client: the client's fallbacks for unnamed lines and for plain-text graph refs, and the 13 runner routes that no client calls (`commit`, `push`, `run-hook-command`, `unstage-patch` and `log` of a thread and of a project; `diff`, `merge` and `pr` of a thread); verify with the full suites
