# Tasks

## 1. Data and contract

- [x] 1.1 The check's zod schema (D1) in `@funny/shared/contracts/automations`, used by the form's inputs and later by the file. Verify with unit tests: defaults, limits, each refused field.
- [x] 1.2 Migration for checks: check columns on `automations`, `automation_runs.thread_id` nullable, `automation_findings` (D4, D5). Groups 3 and 4 bring the columns they use. Verify on SQLite and PostgreSQL with existing rows, and that both dialect schemas match.
- [x] 1.3 The run's transitions in one pure table with compare-and-set writes, listed in `docs/architecture/state-machines.md` (D4). Verify with a table test and `fitness:status-writers`.

## 2. Checks

- [x] 2.1 Take the temporary worktree (create, set up, sweep) out of `regression-proof.ts` into a module of its own. Verify that the proof's tests pass unchanged.
- [x] 2.2 The runner's check job: start, poll, cancel, limits, no secrets, `pipefail` (D2, D3). Verify with tests on a temporary repository: findings, bad exit code in a pipe, timeout, output limit, a dirty checkout left untouched, the environment holds no credential.
- [x] 2.3 Pure `planFindings(stored, seen)`: new, still there, gone, back; the batch of 50 (D5). Verify with a table test.
- [x] 2.4 The scheduler runs the check first; `checking` in the overlap rule and the stale sweep; runs without a thread; remove the placeholder thread. Verify with scheduler tests for every transition, a server stopped while checking, and an old runner that answers 404.
- [x] 2.5 The agent of a checked automation: read-only thread, findings as `roleInputs`, `handled_at` only on completion (D5, D6). Verify with tests for a completed and a failed agent, and the refused providers.
- [x] 2.6 Agents' automation tools refuse `check` (D11). Verify with a test on create and on update.
- [x] 2.7 Client: check fields with "Try the check", runs without a thread in the history and inbox, `settings-index` entries and `data-testid`s. Verify with component tests and `fitness:settings-index`.
- [x] 2.8 Docs: openwiki, and in `GLOSSARY.md` "Automation", "Check" and "Finding". Verify that the documented check passes the schema in a test.

## 3. Issues

- [x] 3.0 Migration for issues: mode, label, limit and permanent issue on `automations`, `issue_number` on findings. Verify as in 1.2.
- [x] 3.1 `subIssues` on `IssueTracker` with GitHub's adapter, `null` where a host lacks it. Verify with adapter tests and `fitness:factory-modules`.
- [x] 3.2 The agent's validated answer (D6). Verify with tests for a valid, an invalid and a missing one.
- [x] 3.2b Opening issues: parent, sub-issues, limits, marker, retry after a stop (D7). Verify with tests for each scenario of `automation-issues`, one of them stopping between opening and recording.
- [x] 3.3 The permanent issue is refused by the factory's three entries. Verify with one test for each.
- [x] 3.4 Client: issue fields, links from a run to its issues, dismissed findings with their reasons. Verify with component tests.

## 4. Automations in the repository

- [x] 4.0 Migration for the repository: `repo_automations`, the activation columns with their partial unique index, `definition_version` on runs (D8, D10, D13). Verify as in 1.2.
- [x] 4.1 `CodeHost`: list a folder at a commit, with git's object ids. Verify with adapter tests, an absent folder included.
- [x] 4.1b The file's zod schema, on the check's (D1). Verify with unit tests: a full file, defaults, each refused field, a schedule that does not parse.
- [x] 4.2 Synchronization: pure plan (add, change, invalid, repeated `id`, remove, return) and its writer, with the 15 minute poll taken by one process (D8, D9). Verify with a table test, a test of two processes, and that an unchanged head reads no file.
- [x] 4.2b Versions (D13): the pure comparison of sources, and a run's prompt and skill taken from its commit. Verify with a table test (skill only, rename, unrelated commit, formatting only, repeated `id`) and that an edited skill in the member's checkout does not reach the agent.
- [x] 4.3 Turning on, turning off and taking over; one per definition; findings kept across owners (D10). Verify with tests per role (`view`, `steer`, `manage`) and two members at once.
- [x] 4.4 Approval of a changed command, checked at the start of each run, manual ones included (D11). Verify with a test that no run starts with an unapproved command by any path.
- [ ] 4.5 The runner's notice (needs `repository-change-subscriptions`): the lease, `data:default_branch_moved` in the operation catalog with its scope rule. Verify with a scope test, and that the server ignores everything in the message but the project.
- [x] 4.6 Save to the repository and adoption on merge (D12). Verify with tests for merged, closed, and merged with another command.
- [x] 4.7 Client: repository automations in the list with who has them on, activation and approval dialogs, "Check now", duplicate. Verify with component tests.
- [x] 4.8 Docs: a guide for `.funny/automations/`, with what an approval covers. Verify that its example passes the schema in a test.

## 5. This repository's automations

- [x] 5.1 `dead-code` (`fallow dead-code`), every night. Verify by running its command twice on one commit with equal findings.
- [x] 5.2 `flaky-tests` (`scripts/flaky-tests.ts`, over what `scripts/test-telemetry.ts` records). Verify against stored telemetry, as in 5.1.
- [x] 5.3 `production-errors` (`scripts/production-errors.ts`: errors in Abbacchio not seen before; separate issues, public, so the text is stripped of ids, paths and addresses). Verify that a repeated error is one finding.
- [x] 5.4 `unarchived-specs` (`scripts/unarchived-specs.ts`: changes with every task done and not archived). Verify that it lists the ones known today.
- [x] 5.5 `outdated-packages` (`scripts/outdated-packages.ts`: one finding a month, one issue, since they are updated together). Vulnerabilities are the work of 5.11.
- [x] 5.6 `old-duplicates`, `complex-files`, `uncovered-code`, `old-suppressions` and `disabled-tests`, one a week each (`scripts/<id>.ts`, over fallow, `bun lint` and `git blame`). Verify each check twice in a clean clone with equal findings.
- [x] 5.7 `slow-operations`, `repeated-work`, `memory-growth` and `telemetry-gaps`, one a week each, over the member's own Abbacchio. Verify as in 5.6.
- [x] 5.8 `bundle-size` (a build of the client in memory) and `slow-ci` (the merge queue's runs, with gh), one a week each. Verify as in 5.6.
- [x] 5.9 `undeployed-work` (every day; the deployed commit read from the public client), `factory-failures` (the member's own database, read-only), `abandoned-branches` and `old-issues` (with gh), one a week each. They only propose issues. Verify as in 5.6.
- [x] 5.10 `claude-releases` (npm, the SDK's types and Claude Code's changelog, without a key), `stale-docs`, `untranslated-texts`, `accessibility` (rules of its own, `tools/oxlint/accessibility.json`) and `architecture-drift`, one a week each. Verify as in 5.6.
- [x] 5.11 `vulnerable-packages` (every day; its issues say only what the advisory says), and two that open no issue because the repository is public, `leaked-secrets` (every day; the branches CI does not read) and `security-review` (once a week). Verify as in 5.6, and `leaked-secrets` also with a made-up secret in a local remote.
- [x] 5.12 `failing-e2e` (every day), over the new `.github/workflows/e2e-nightly.yml`, which runs every browser test in four parts.
- [ ] 5.13 After the first night of `e2e-nightly.yml` on `master`, run `scripts/failing-e2e.ts` against it.

## 6. Integration

- [ ] 6.1 `bun run lint`, `bun run typecheck` and the affected suites pass.
- [x] 6.2 In an isolated instance on `test-funny`: a check with findings opens a permanent issue with sub-issues, and the next run starts no agent.
- [x] 6.3 There too: merge a file, turn it on, change its command, approve it, remove the file.
