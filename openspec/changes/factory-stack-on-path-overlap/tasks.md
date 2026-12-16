# Tasks

## 1. Parked open pull requests hold their paths under `stack` (D2)

- [x] 1.1 Add an `openPullRequests` option to `busyPathsOf` (`roles/factory-triage.ts`): a `waiting_human` run with a `prUrl` takes its paths when it is set. Verify with a unit test that fails without it (parked open-PR run holds paths with the flag, not without).
- [x] 1.2 Pass the flag from admission's `pathsHeld`, using the run's resolved `dependencies`. Verify with an admission test: under `stack` a run overlapping a parked open-PR run gets `paths-overlap`, and under `wait` it starts as before.
- [x] 1.3 Add `runs.parkedWithPullRequest(factoryId)` (replacing `awaitingApproval`) and use it in `build-coordination.ts`'s `paths.busy`when the run's dependencies are`stack`. Verify with a runs-read test and the triage path-hold test.

## 2. Stack on the one overlapping run (D3)

- [x] 2.1 Add `overlapStackTarget` and `stackDepth` (with `MAX_OVERLAP_STACK_DEPTH = 2`) to `admission/factory-admission-holds.ts`, export them from the module's index only if used outside it. Verify with unit tests for each case in the spec: one open PR → target; no PR → null; two blockers → null; other base branch → null; too deep → null; `wait` → null; `paths-awaiting-approval` → null.
- [x] 2.2 Call it from `holdStep` when only a `paths-overlap` holds the run. Verify with `decideQueuedRun` tests that fail without it: the run starts with `stackedOn` naming the blocker's run and branch, and still waits in the other cases.

## 3. Docs and checks

- [x] 3.1 Update the stacking section of `openwiki/architecture/issue-factory.md` (and CLAUDE.md's factory summary if it mentions stacking only for blockers), and the `stack` option's description in the settings and the send dialog (en, es, pt). Verify by reading the result.
- [x] 3.2 Run `funny_run_checks` lint and typecheck, plus the factory server tests, and verify they all pass.
