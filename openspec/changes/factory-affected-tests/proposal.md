# Proposal

## Why

A factory run learns that its change broke an unrelated test only from `wait_ci`, after a full CI run on GitHub. Then the fix loop starts, and each fix pushes another full CI run. The regression proof already runs on the run's runner in prepared checkouts of the base and the head, but it runs only the test files the pull request changed. funny already has coverage-based test selection (`scripts/test-impact.ts`), but only the pre-push hook uses it, and only for `packages/server`.

## What Changes

- The `regression_proof` step gets an optional `affected` block (`select_command`, `max_files`, `timeout_ms`). When it is set, the proof also runs, at the head, the test files the change affects: the selector names them from the files the pull request changed, and they run with the step's own `rules`.
- The selector runs in the **base** checkout, never the head's, so a pull request cannot change which tests judge it.
- A selected test that fails at the head is run again at the head and at the base. It counts against the change only if it fails again at the head and passes at the base. A test that also fails at the base is reported as already failing. A test that passes on its second run is reported as flaky. Neither blocks.
- A failure sends the change back to the implementing thread through the step's existing retry, with its own message (`Affected tests failed`), the failing files, the command and the output tail.
- The step is an early check, not a merge gate. When the selector cannot narrow the selection (no map, a stale map that cannot be placed, it asks for "everything", or more than `max_files`), this part is skipped with the reason, and CI decides as it does today. The `merge` gate, the proof's verdict, and the `funny/regression-proof` check do not change.
- The result is stored with the proof (per head commit) and shown in the run detail and in the proof's check run summary.
- For funny: `scripts/test-impact.ts` gets a `select-changed` subcommand. It fetches or reuses the maps, places them against the base commit, and prints repo-relative test files, or exits with a "cannot narrow" code. `IMPACT_PACKAGES` adds `packages/client`, and the repository's `.funny/workflows/issue-to-merge.yaml` turns `affected` on.

## Capabilities

### New Capabilities

_None._

### Modified Capabilities

- `issue-factory`: adds a requirement for the regression proof's affected tests: selection from the base, how a failure is judged (counts against the change, already failing, flaky), sending it back, skip reasons, and how the result is stored. The existing proof and merge requirements do not change.

## Impact

- `packages/workflows/src/schema.ts`: the `affected` block in `regressionProofAction`, and validation that `select_command` is set.
- `packages/runtime/src/services/regression-proof.ts` and `routes/regression-proof.ts`: the selection and run phase, in the checkouts the proof already prepares, under the proof's shared time budget.
- `packages/server/src/services/factory/proof/factory-proof-runner.ts`, `factory-action-provider.ts`: read the result, raise the step error that triggers the retry, show it in the check run summary.
- The shared proof result type (`factory_runs.regression_proof` is a JSON text column), so no migration is needed. The run detail on the board shows the new section.
- `scripts/test-impact.ts`, `.github/workflows/ci.yml` (builds the client map too, which adds CI time), `.funny/workflows/issue-to-merge.yaml`, `packages/workflows/defaults/issue-to-merge.yaml` (documents the option, still off), `openwiki/architecture/issue-factory.md`.
