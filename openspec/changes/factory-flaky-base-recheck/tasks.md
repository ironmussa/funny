# Tasks

Tests first in each group: write the scenario's failing test, then the code.

## 1. A member's close holds

- [ ] 1.1 Make `watch` open nothing for the commit a member closed the incident on (D7); verify with tests in `factory-sentinel.test.ts` for the same commit (stays closed) and another red commit (opens)

## 2. What GitHub can answer

- [ ] 2.1 Add `failedTestsOf(log)` and `FailingCheck.failedTests` in `core/src/github-app/pull-requests.ts`; verify with tests on bun, vitest, pytest and go logs, a log without markers, and an over-long name
- [ ] 2.2 Add `CodeHost.passedElsewhere` and its GitHub adapter (D3, D4); verify with tests for a merge-queue pass, the same name in another workflow, a pass on another commit, and an unreadable answer
- [ ] 2.3 Add `CodeHost.rerunFailedChecks`, sharing `rerunFailedJobs` with `rerunBlockedChecks`; verify that a check that is not an Actions job is refused before any request, that a refused token is an error, and that `bun run fitness:factory-modules` passes

## 3. The re-check

- [ ] 3.1 Add the migration, the `recheck` column and the `factory_flaky_tests` table in both dialects; verify with the migration tests on SQLite and PostgreSQL
- [ ] 3.2 Add the `confirming` state and its transitions to `factory-incidents.ts`, and its row in `docs/architecture/state-machines.md`; verify legal and illegal moves, and that two concurrent opens give one winner
- [ ] 3.3 Write the pure `nextRecheckStep` (D2); verify with a table test: passed, failed again, old failure still shown, cancelled with a green / pending / red head, and the time limit
- [ ] 3.4 Use it in `factory-sentinel.ts` and wire the host members in `factory-watcher.ts`; verify each scenario of "A red base branch is checked again before it is investigated"
- [ ] 3.5 Keep admissions open while `holds` is false, in the watcher, the settings view and the wait reasons; verify each scenario of "The factory keeps working while a failure that already passed is checked"
- [ ] 3.6 Count `incident_recheck_started`, `incident_recheck_flaky`, `incident_recheck_confirmed` and `incident_recheck_unanswered`, log why a re-check could not start, and record the re-run in the enabler's activities; verify in the sentinel tests

## 4. The flaky-test issue

- [ ] 4.1 Write the `factory_flaky_tests` repository (claim, record, lost answer); verify that two servers open one issue
- [ ] 4.2 Open, comment on and reopen the issue on the tick, with neutralized names, a marker, no label and an activity (D5, D6); verify each scenario of "A confirmed flaky failure becomes an issue"

## 5. The banner

- [ ] 5.1 Add the `confirming` state and the re-check's public fields to the `FactoryIncident` contract; verify that `publicIncident` exposes only the check names and whether it holds
- [ ] 5.2 Show both forms of the re-check in `ProjectFactoryIncident`, with translations, `data-testid`s and a story for each; verify with component tests and Storybook
- [ ] 5.3 Describe the re-check in `openwiki/architecture/issue-factory.md` and add its term to `GLOSSARY.md`; verify that the links check passes

## 6. Integration

- [ ] 6.1 Run `bun run lint`, `bun run typecheck` and the core, server and client suites; verify that all pass
- [ ] 6.2 On an isolated instance with test-funny, merge a factory run whose test fails only on its first `push` run; verify that the factory goes on, one issue opens, and no sentinel thread starts
- [ ] 6.3 On the same instance, merge a change that always fails on `push`; verify that the incident opens after the re-run and the sentinel starts
