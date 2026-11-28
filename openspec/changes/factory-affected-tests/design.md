# Design

## Context

- The regression proof (`packages/runtime/src/services/regression-proof.ts`) is a job on the enabler's runner, started and polled by the server (`factory-proof-runner.ts`). It prepares two temporary detached worktrees, head and base, the same way (`setup_command`, else the head's `.funny.json` `postCreate`). It runs the pull request's changed test files at the head (twice) and at the base, under one time budget. Its rules (`globs` → `cwd` + `command` with `{{files}}`) come from the flow file on the default branch.
- `scripts/test-impact.ts` keeps one coverage map per package: test file → the sources it executed. CI builds the maps on every push to master and uploads them as the `test-impact-maps` artifact. `fetch` downloads them. `narrowPackage` / `driftSince` treat files that changed since the map's commit as changed, so an old map selects more tests, never fewer.
- The flow's `regression-proof` step already has a `retry` whose `before_retry` prompt reaches the implementing thread. `wait_ci` comes next.

## Goals / Non-Goals

**Goals:**

- Catch a change's breakage of tests it did not touch on the runner, before a CI round, and send it back through the loop that exists already.
- Stay repository-agnostic: the factory knows a selector command, not funny's map format.
- Never make a run worse than today: the selector being unavailable, wrong or slow costs at most the phase's time limit.

**Non-Goals:**

- Replacing or skipping CI, reusing CI results by tree, or changing the merge gate.
- Selection for repositories without a selector, or a built-in selector in the factory.
- Building maps on the runner.

## Decisions

### D1. Part of `regression_proof`, not a new step

The proof already pays for the two prepared checkouts, which are the expensive part (dependency install). It already has the rule set that says how to run a test file in each package, the shared time budget, the job/poll plumbing and the retry to the implementer. A separate `affected_tests` step would duplicate all of that and prepare the checkouts a third time.

- _Alternative:_ a new action key with its own job. Rejected for the cost above. We can split it out later if the flow needs to place it elsewhere.

### D2. Advisory, not a merge gate

The result is stored next to the proof's verdict, not inside it. CI still runs the whole suite and stays the gate. That is why we can skip on any doubt (no map, "everything", too many files) instead of failing, and why `merge`, the stored verdict it reads and the `funny/regression-proof` check conclusion do not change. Only the step's error, which drives the retry, does.

### D3. The selector runs in the base checkout

The head is the pull request's code. A head-side selector could be edited to select nothing and quietly weaken the check. The base is the default branch's code, the same trust as the flow file. The changed files passed to it come from the diff that the runtime computes between base and head (the same list the proof uses for test files), not from the pull request.

If the base checkout does not exist yet when the phase starts (a proof that skips the changed-test phase: an exempt label, no changed test, `require_test: never`), the phase prepares it the usual way.

### D4. Judging a failure: head twice, then base

A selected file that fails at the head runs again at the head (flake?) and then at the base (already broken?). Only "fails at the head twice, passes at the base" is the change's fault. This mirrors the merge queue's re-test before bisecting and avoids sending the implementer chasing failures that already exist on master. The base run uses the base checkout and the base's own copy of the test file, since the pull request did not change it. If the file does not exist at the base, it cannot be "already failing", so the base run is skipped and the failure counts.

### D5. Selector contract

`select_command` runs with `cwd` at the base checkout root. Environment: `FUNNY_CHANGED_FILES` (a newline-separated file path) and `FUNNY_BASE_SHA` / `FUNNY_HEAD_SHA`. It prints repo-relative test paths on stdout, one per line. Exit 0 with an empty output means "nothing affected", which is skipped with the reason "no affected tests". Any nonzero exit means "cannot narrow", skipped with the reason taken from the stderr tail. Using a file instead of argv avoids argument length limits on large diffs. The selected paths are filtered to files that exist at the head and are not among the changed test files (those ran already), then grouped by the first matching rule, so one command runs per rule group (`{{files}}`). A selected path no rule matches is a skip reason, not a silent drop.

### D6. funny's selector: `scripts/test-impact.ts select-changed`

It does this:

1. It reads the maps from `FUNNY_IMPACT_CACHE` (a runner-level directory, default `~/.cache/funny-test-impact`) when they are for the latest successful master CI run; otherwise it runs `fetch` into that directory.
2. For each package in `IMPACT_PACKAGES`, it uses `narrowPackage` logic against `FUNNY_BASE_SHA`. A package that would run "whole" makes the command exit 3 with the reason, since the factory skips rather than run a whole suite.
3. It prints the union as repo-relative paths.

Packages without a map have no tests selected, which is the right default, because CI still covers them.

`IMPACT_PACKAGES` adds `packages/client`. Before turning it on, `bun scripts/test-impact.ts evaluate` on the client map must show real narrowing (target: median under 25% of client test files over the last 30 commits). If it does not, the client stays out and only the server is narrowed.

### D7. Result shape and storage

The proof result gains `affected?: { state: 'ran' | 'skipped' | 'failed'; reason?: string; selected: string[]; files: { path; outcome: 'pass' | 'fail' | 'already_failing' | 'flaky'; command; outputTail? }[]; durationMs }`. It lives in the existing JSON text column, so no migration is needed. The validity rule per head commit is the same as the proof's.

## Risks / Trade-offs

- [Proof time grows, and the run's critical path with it] → `timeout_ms` for the phase (default: a third of the proof's budget, whatever is left), `max_files` (default 200), and it only runs files that map to the change. A timeout is a skip, not a failure.
- [Map download needs GitHub access from the runner (`actions: read`); a sandbox runner holds only the App's repository token] → The selector fails on its own, which is a skip. The guide lists `actions: read` for the App as needed to use it in a sandbox.
- [A coverage map misses a dependency (data files, spawned processes)] → Such tests are in the map's `alwaysRun`, and non-code changes select "everything", which is a skip. A miss means CI catches it, as today.
- [Already-failing tests on master hide a real regression in the same file] → Recorded and shown on the run. CI still fails on it.
- [The client map adds CI time on master] → Gated by D6's `evaluate` check, and built with `--jobs 2` in the existing job.

## Migration Plan

Opt-in per flow. Built-in defaults document `affected` and leave it off. funny's own flow turns it on in a separate commit after the runtime and server are deployed. To roll back, remove the block from the flow file on the default branch.
