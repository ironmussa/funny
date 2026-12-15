# Tasks

## 1. Read the missing module from a test run's output

- [x] 1.1 Add a pure function in `packages/runtime/src/services/regression-proof-missing-module.ts` that returns each missing-module report of an output as `{ specifier, importer? }` (design D2), and verify with a table test in `packages/runtime/src/__tests__/services/regression-proof-missing-module.test.ts` covering the vitest, bun, jest, vite and Node forms, two reports in one output, and an output with none
- [x] 1.2 Add the pure resolution of a report to a changed file (relative, absolute, `@/` and `~/` alias, extensions, `index` files; a package name does not resolve), and verify with a table test including the braindog_v3 #50 output and a relative specifier under a rule `cwd`

## 2. Count a missing new module as a failure of the test

- [x] 2.1 Give `inconclusiveBaseFailure` an optional context (changed files, rule `cwd`, checkout paths, exists-on-base) and return null when every reported missing module is a changed file absent from the base and no other load error remains (design D1, D3); verify with table cases in `regression-proof-missing-module.test.ts`: added module → null, module not in the pull request → inconclusive, added module plus `SyntaxError` → inconclusive, module that exists on the base → inconclusive, no context → today's answer
- [x] 2.2 Pass the context from `runOnBase`, and verify with a proof run in `regression-proof-run.test.ts` on a temporary repository whose head adds `x.ts` and `x.test.ts`: verdict `pass`, `outputTail` is the base's output
- [x] 2.3 Name the module in the inconclusive finding when a report was read (design D4), and verify with a proof run whose test imports a module nobody adds: verdict `fail`, `failureKind` `test`, the finding contains the specifier
- [x] 2.4 Verify `factory-flow-setup-verify.ts` is unchanged: its existing tests (`factory-flow-setup-verify.test.ts`) pass without edits
- [x] 2.5 Update the header comment of `regression-proof.ts` and the proof paragraph of `openwiki/architecture/issue-factory.md` and `docs/guides/factory-regression-proof.md` to say what a missing new module means; verify both read the same as the spec delta

## 3. Prompts

- [x] 3.1 Update `packages/workflows/defaults/prompts/implement.md` (design D5) and verify the workflows package's prompt tests pass, updating a snapshot or expectation that quotes the old line
- [x] 3.2 Update the `ready` line of the triage prompt in `packages/server/src/services/factory/roles/factory-triage.ts` so likely paths name no test file that does not exist yet, and verify the triage prompt tests pass with an expectation for the new sentence
- [x] 3.3 Open a pull request in braindog_v3 that copies the new `implement.md` text into `.funny/workflows/prompts/implement.md` and adds `src/index.css` and `src/lib/runtime-style-properties.json` to `overlap_ignored_paths` in `.funny/factory.yaml`; verify the factory's flow check still reports the flow as ready

## 4. Checks and measurement

- [x] 4.1 Run `bun run lint` and `bun run typecheck` and the runtime and server test suites; verify all pass
- [ ] 4.2 After the runner and the server run this change, read `factory_gate_outcomes` for the next braindog_v3 batch and report the share of runs whose first `regression_proof` outcome was `fail` (baseline: 10 of 15 on 2026-12-15)
