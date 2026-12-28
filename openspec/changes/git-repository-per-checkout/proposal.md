# Proposal

## Why

The same Git fact is asked for and kept in several places, so two parts of the screen can disagree about it. The History graph showed one number of changed lines and the bar under the prompt another, for the same folder at the same time. Commit `b6c486602` fixed that one case; the cause remains: 23 client files outside the data layer call Git on their own (about 120 calls), each with its own copy and its own idea of when to refresh, and the runner answers from several independent caches that scan the same folder.

## What Changes

- The client keeps **one entry per checkout** (a folder with a working tree) and **one per branch compared with its base**. Every view reads those entries. Reading one is what makes it load and stay fresh; no view asks on its own.
- The same checkout has the same entry whoever looks at it: a local thread, the project with no thread open, and the graph's row for that folder.
- Diffs, commit history, stashes and the worktree list move behind the same entry point, so they are shared and refreshed together.
- Git actions (stage, commit, pull, revert, stash, …) become commands of that entry point. Each has one version instead of one for threads and one for projects, and it alone knows what it makes stale.
- The runner scans a folder once for all the questions that arrive about it, and sends one kind of notice, "this checkout changed", naming the checkout and what changed.
- A lint rule forbids Git calls outside the entry point. It starts with today's files as exceptions, and the list may only get shorter until it is empty.
- Server, runner and client are updated together: nothing is kept for a version from before this change. The Git routes of the runner that no client calls are removed.

The change is delivered in five steps, each of which can be published alone: (1) checkout and branch status, (2) the other reads, (3) actions, (4) runner, (5) rule with no exceptions.

## Capabilities

### New Capabilities

- `git-checkout-state`: what funny shows about a checkout and a branch is the same in every view, is asked for once, and is brought up to date by one action or notice.

### Modified Capabilities

- `git-runtime-coordination`: the runner also coordinates scans of a working tree (today only remote fetches) and names the checkout in its change notices.

`git-change-visibility` keeps its requirements: when a change is noticed does not move, only who receives it.

## Impact

- **Client:** new `packages/client/src/data/git/`, which absorbs `data/git-status/`; the 23 files that call `gitApi` directly, chiefly `use-review-actions`, `use-commit-actions`, `use-stash-state`, `use-diff-data`, `use-commit-workflow`, `CommitDetailDialog` and `BranchUncommittedDialog`; `lib/api/git.ts` (about 101 methods, half of them thread/project pairs); `ws-event-dispatch-git-events.ts`.
- **Runner:** `packages/core/src/git/` (`status.ts`, `diff.ts`, `uncommitted-stats-cache.ts`), `runtime/src/routes/git/`, `git-runtime-service.ts`, `git-watcher-service.ts`.
- **Shared:** additive fields in `shared/src/types/git.ts`.
- **Tooling and docs:** a new check in `scripts/fitness/`, `CLAUDE.md`, `GLOSSARY.md`, OpenWiki.
- **Not affected:** database, server routes, which runner serves a request, what a person a thread is shared with may do.
- **Main risk:** step 3 touches actions that can lose uncommitted work (revert, reset, discard, drop stash).
