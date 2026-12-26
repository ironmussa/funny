# Tasks

## 1. The kind and its check

- [ ] 1.1 Add the optional `changeKind` to `factoryContractSchema` and to `contractText` (D1); verify a contract without it parses and reads as `behavior`
- [ ] 1.2 Add `effectiveChangeKind` to `test-guard` (D2); verify with a table: tests only, tests plus one code file, a removed test, an added skip, a truncated list, a file without a diff, a cleanup with a new suppression, a cleanup that changes `tsconfig.json`, and the file list of #744
- [ ] 1.3 Add `change_kinds` to the `regression_proof` step's schema and compiler (D7); verify an unknown kind is refused and an absent list allows none

## 2. The proof of each kind

- [ ] 2.1 Add `mode` and `headRuns` to the runner's proof (D3); verify on a temporary repository that `head-only` makes no base checkout, that five passes give `pass`, and that a failure on run four says the tests are flaky
- [ ] 2.2 Choose the mode in the proof step from the effective kind, and store `kind` with the proof; verify a refused kind runs today's proof with the refusal in its finding, and a result without a mode is read as today's
- [ ] 2.3 Reuse and carry a proof only for the same kind; verify a `tests` pass is not reused after the kind becomes `behavior`
- [ ] 2.4 Stop an impossible proof before it starts (D4), with the reason `proof-impossible` in the run vocabulary; verify the runner is not called and the implementer gets no follow-up
- [ ] 2.5 Write the check's title for each kind, and record the kind as the reason of the gate's outcome; verify both

## 3. A member corrects the kind

- [ ] 3.1 Add a run column for the member's kind in both dialects (migration named by its UTC minute); verify with the migrated test database on SQLite and PostgreSQL
- [ ] 3.2 Add `factory.setChangeKind`, audited (D5); verify 403 without `steer`, that a kind the files refuse is still refused, and that a waiting run goes on from its proof
- [ ] 3.3 Show the kind and who set it in the run detail, with the action, in en, es and pt; verify with stories and a component test

## 4. What the agents are told

- [ ] 4.1 Triage prompt (D6); verify with the prompt's test
- [ ] 4.2 `implement.md`, the built-in and `.funny/workflows/prompts/`; verify the workflows package's prompt tests
- [ ] 4.3 Reviewer prompt; verify its text for each kind

## 5. Turn it on

- [ ] 5.1 Update `openwiki/architecture/issue-factory.md`, `docs/guides/factory-regression-proof.md` and `CLAUDE.md`
- [ ] 5.2 Run `bun run lint`, `bun run typecheck` and the runtime, server, workflows and client suites
- [ ] 5.3 After the deploy, add `change_kinds: [tests, cleanup]` to this repository's flow
- [ ] 5.4 Send one issue of each kind; verify that they reach the review without a person and without a filler test, and that a bug fix still needs its regression test
- [ ] 5.5 Delete `removed-exports.test.ts` and `unused-type-exports.test.ts`
