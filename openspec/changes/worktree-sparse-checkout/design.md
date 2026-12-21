# Design

## Context

- `createWorktree` (`packages/core/src/git/worktree.ts`) resolves the base, picks the folder and calls `addWorktree`, which first tries gitoxide's in-process `addWorktree` and falls back to `git worktree add`. Either way every tracked file is written. A failure is rolled back by `discardFailedWorktree` (registration, folder, a branch it created).
- Its callers are `prepareWorktree` (`runtime/services/thread-service/worktree-preparation.ts`: new thread, convert, restore) and `POST /api/worktrees` (`runtime/routes/worktrees.ts`). Setup afterwards (`setupWorktree`, `@funny/core/ports`) reads `.funny.json` from the project's checkout with `readProjectConfig`, so the sparse list is read from the same place, before the worktree exists.
- `funnyProjectConfigSchema` is strict per known key: a known key with a wrong shape makes `readProjectConfig` return `null` and discards the whole file.
- The agent's system prefix is assembled by `buildSystemPrefix` (`runtime/services/agent-startup/system-prefix.ts`) from tagged blocks.
- Git on hosts is 2.43; `git sparse-checkout set` in a linked worktree enables `extensions.worktreeConfig` and writes `core.sparseCheckout` to that worktree's `config.worktree`, so the main checkout and other worktrees stay full.

## Goals / Non-Goals

**Goals:**

- Cut the disk size of new worktrees by a project-controlled exclude list, with no change to commits.
- One code path: every worktree `createWorktree` makes honours the list.

**Non-Goals:**

- Converting existing worktrees, or the main checkout.
- The regression proof's temporary checkout (`temp-worktree.ts`) and sandbox checkouts: tests may need the excluded files; full checkout stays.
- Partial clone / blob filtering (`--filter=blob:none`): the `.git` size is out of scope.
- A settings UI or per-thread override; the agent can widen its own checkout with `git sparse-checkout add`.
- Include-lists / cone mode.

## Decisions

1. **Non-cone sparse checkout with `'/*'` plus `'!/<entry>'`.** Projects think in "leave these big folders out", not "keep these". Cone mode only takes directories to include. Non-cone is slower to match on huge indexes, but the patterns are few. Entries are written as given (gitignore syntax) after normalising a leading `/`: `design/art/` → `!/design/art/`.

2. **Patterns go to git on stdin (`git sparse-checkout set --no-cone --stdin`).** No pattern is ever an argv element, so a crafted entry cannot become a flag. Validation still rejects `-`/`!` prefixes, `..` segments, absolute paths, empty strings and line breaks (a line break would smuggle a second pattern, e.g. a re-include). The validator is a pure function in `@funny/shared` (`sparseExcludePatterns(config) → { patterns, ignored }`), tested as a table.

3. **Creation sequence, git CLI only.** When `patterns` is non-empty, `addWorktree` skips gitoxide (its native add has no sparse support) and runs: `git worktree add --no-checkout [-b <branch>] <path> <start>` → in the new folder, `git sparse-checkout set --no-cone --stdin` → `git read-tree -mu HEAD` to populate the index and write only the non-excluded files. (A plain `git checkout` after `--no-checkout` leaves an empty index on some versions; `read-tree -mu` is the documented way to fill it while honouring skip-worktree. The test in task 2 pins the behaviour.) Any step's failure goes through the existing `discardFailedWorktree`. No fallback to a full checkout: silently writing 7 GB is the failure this change exists to prevent.

4. **Lenient schema for `worktree`.** `worktree: z.object({ exclude: z.array(z.string()).optional() }).passthrough().optional().catch(undefined)`: a malformed `worktree` key degrades to "no sparse checkout" instead of discarding ports, env files and `postCreate`. Same leniency stance as `setup`.

5. **Progress step `worktree:sparse`.** Reported through the existing `SetupProgressFn` between `worktree:create` running and completed: label `Sparse checkout: N paths excluded`, plus `ignored: …` when entries were dropped. `createWorktree` takes the patterns as an option (`sparseExclude`) so `core` stays free of config reading in that function; `prepareWorktree` and the worktrees route read the config and pass them.

6. **The agent's block is read from the checkout, not the config.** At start, for a thread with a worktree path, the runner asks git (`git config --worktree --get core.sparseCheckout`, then `git sparse-checkout list`) and, if sparse, adds a `[SPARSE CHECKOUT]` block to `buildSystemPrefix`. Reading the checkout reflects what is actually on disk (the config may have changed since, or the agent may have run `sparse-checkout add`/`disable`). Cost: two `gitRead` calls per start, only in worktree mode. Patterns in the block are re-filtered by the same validator and capped (e.g. 50 lines) so the block cannot be used to inject prompt text from a repository file.

## Risks / Trade-offs

- [gitoxide reads (status summary, uncommitted stats, diff summary) may not honour skip-worktree and report excluded files as deleted] → task 3 tests each native read on a sparse worktree; any that misreports routes to the CLI when `core.sparseCheckout` is set for that worktree.
- [A merge, rebase or checkout touching excluded paths can materialise those files temporarily] → documented; git restores the sparse state on the next `sparse-checkout reapply`. Acceptable.
- [Tests or builds in the worktree need an excluded file] → the project chooses the list; the agent is told how to bring a path back. Documented in the `.funny.json` reference.
- [`extensions.worktreeConfig` is turned on in the shared repository config] → it is a repository-format extension git and gitoxide both read; older tools that do not understand it refuse the repo. Documented; git ≥ 2.35 required.
- [Non-cone matching cost on very large indexes] → few patterns; acceptable.

## Migration Plan

Opt-in per project; nothing changes until a project adds `worktree.exclude`. Rollback: remove the key; existing sparse worktrees keep working and can be widened with `git sparse-checkout disable`.
