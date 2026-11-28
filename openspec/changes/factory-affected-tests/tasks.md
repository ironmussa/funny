# Tasks

## 1. Flow schema

- [ ] 1.1 Add the `affected` block (`select_command` required, `max_files`, `timeout_ms`) to `regressionProofAction` in `packages/workflows/src/schema.ts` and carry it through the compiler and action-provider types. Verify with schema tests: a block without `select_command` is rejected, and a full block parses.
- [ ] 1.2 Extend the shared proof result type with the optional `affected` section (design D7), keeping old stored results readable. Verify with a parse test of a stored result with and without the section.

## 2. Runtime phase

- [ ] 2.1 In `packages/runtime/src/services/regression-proof.ts`, run the selector in the base checkout (preparing it when the proof did not), with `FUNNY_CHANGED_FILES` / `FUNNY_BASE_SHA` / `FUNNY_HEAD_SHA` (D3, D5). Verify with unit tests: the base script is the one run when the head changed it; nonzero exit, empty output, too many files and an unmatched path each give a skip with their reason.
- [ ] 2.2 Run the selected files at the head grouped by rule, excluding the changed test files; judge each failing file by re-running it at the head and then at the base (D4); keep within the phase's time limit. Verify with tests for the pass, fail, already-failing and flaky outcomes, for a test that is new at the head, and for a timeout that gives a skip.
- [ ] 2.3 Pass the `affected` options through `startRegressionProofSchema` and the route, and return the section in the job result. Verify with a route test.

## 3. Server

- [ ] 3.1 In `factory-proof-runner.ts` / `factory-action-provider.ts`, store the section with the proof, and fail the step with `Affected tests failed …` (the files, commands and output tails) only when a file counts as a failure, leaving the proof verdict and the `merge` gate unchanged. Verify with tests: a failure fails the step, the verdict stays `pass`, and merge accepts a proof with skipped affected tests.
- [ ] 3.2 Add the affected tests section to the `funny/regression-proof` check run summary without changing its conclusion. Verify with a test of the rendered summary.
- [ ] 3.3 Show the section in the run detail on the factory board (client `data/factory/` read and the run detail component, with `data-testid`s). Verify with a component test or story for the ran, skipped and failed states.

## 4. Flows and docs

- [ ] 4.1 Add `Affected tests failed` to the `regression-proof` step's `should_retry` and a prompt branch for it, in `packages/workflows/defaults/issue-to-merge.yaml`, documenting the option off by default. Verify with the default flow's validation test.
- [ ] 4.2 Document the option, the selector contract and the skip reasons in `openwiki/architecture/issue-factory.md` and the flow file comments. Verify that `bun fmt --check` passes on them.

## 5. funny's selector

- [ ] 5.1 Add `select-changed` to `scripts/test-impact.ts`: the runner-level map cache keyed by the CI run, placement against `FUNNY_BASE_SHA`, exit 3 with the reason when a package would run whole, and the union printed as repo-relative paths (D6). Verify with `scripts/__tests__/test-impact.test.ts` cases for a fresh cache, a stale cache, an unplaceable map and a whole-package result.
- [ ] 5.2 Build a client map locally and run `bun scripts/test-impact.ts evaluate` on it. If the median selection is under 25% of client test files, add `packages/client` to `IMPACT_PACKAGES` and to the CI map step. Verify that CI uploads both maps; otherwise record the result in design.md and leave the client out.
- [ ] 5.3 Turn `affected` on in funny's `.funny/workflows/issue-to-merge.yaml` (`select_command: 'bun scripts/test-impact.ts select-changed'`) in its own commit, after 2–3 are deployed. Verify that the flow is still proof-ready (`validateFlow`) and that a factory run shows the section.

## 6. Integration

- [ ] 6.1 Run `bun run lint`, `bun run typecheck` and the affected suites, then end-to-end on a test repository: a change that breaks an unrelated test is sent back with `Affected tests failed` before `wait_ci`, and a change with no map goes to `wait_ci` with a skip reason.
