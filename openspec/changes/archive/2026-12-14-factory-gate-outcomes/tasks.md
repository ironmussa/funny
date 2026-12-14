# Tasks

## 1. Table and writer

- [x] 1.1 Migration `180_factory_gate_outcomes` (table and two indexes, `run_id` → `factory_runs` ON DELETE CASCADE) in `packages/server/src/db/migrate.ts`, `schema-sqlite/factory-tables.ts` and `schema.pg.ts`; verify: the schema drift test and `src/__tests__/db` pass.
- [x] 1.2 Shared types `FactoryGate`, `FactoryGateOutcome`, `FactoryGateOutcomeRecord` in `@funny/shared/contracts/factory`; verify: `bun run typecheck`.
- [x] 1.3 Pure `resolveGate(record, event)` (design D3) in `runs/`; verify: a table test of every event × record case (same gate passes on another commit → `agent`, on the same commit → `automatic`, member approve → `person` with the approved commit, admission → `automatic`, merged → `automatic` with the merge commit, a resolved record → unchanged).
- [x] 1.4 `runs/factory-gate-outcomes.ts`: `recordGateOutcome` (insert, emits `factory.gate_outcome`), `resolveGateOutcomes` (compare-and-set `open → resolved`, row count logged), `readGateOutcomes(factoryId, window)`; exported from `runs/index.ts`; verify: tests on the migrated test DB (insert, resolve once, second resolve changes nothing, run deleted → rows gone, a failed insert returns `err` and throws nothing).

## 2. Reaching the writer from the gates

- [x] 2.1 `record.gates` (`decided`, `resolved`) on the `record` capability, built in `engine/factory-step-capabilities/build.ts`, in `testProvider`'s flat host with an in-memory list; verify: `bun run typecheck` and `fitness:factory-modules` (`bun run lint`).
- [x] 2.2 CI rounds (`wait_ci`): one record per verdict, `pass` / `fail` with reason (`red`, `conflict`, `blocked`, `timeout`); a later green round resolves the open ones; verify: provider tests, red then green on another commit → `fail` resolved `agent`.
- [x] 2.3 Review: one record per verdict on its commit, with the review thread and its cost; verify: provider test, failing review then passing review on a new commit → resolved `agent`.
- [x] 2.4 Regression proof: pass / fail / reused (`waived` when carried from an earlier commit); verify: provider tests for each.
- [x] 2.5 Risk and merge: the risk class of the commit to merge (`pass` low, `hold` high), each merge hold (reason) and send-back (why); verify: provider tests for a high-risk hold and a sent-back conflict.
- [x] 2.6 Integrate: a round that had to merge the base (`pass` resolved without an agent, `sent_back` to the agent); verify: provider test.
- [x] 2.7 Triage, spec and PR comment triage: their decisions with their thread and cost; verify: role tests through the role runner fakes.
- [x] 2.8 Admission: a path-overlap wait records `hold` (reason `paths-overlap`, blockers) when `factory-runs-queue.ts` first sets it, resolved `automatic` when the run is admitted; verify: queue test on the migrated DB, wait → admit → one resolved record with its wait time.
- [x] 2.9 Run control: approve-merge, retry and take-over resolve the open records they address as `person` with the commit; the run merging resolves the rest `automatic`; verify: run-control tests, approve on the held commit → `person` unchanged.
- [x] 2.10 A record that cannot be written never changes the run: verify a provider test where `gates.decided` fails and the step result is the same.

## 3. Audit

- [x] 3.1 Pure `summarizeGateOutcomes(rows)` (per gate: decisions, held, resolutions by kind including person unchanged vs changed, open, median time held, total cost); verify: unit test with the spec's ten-risk-holds scenario.
- [x] 3.2 `scripts/factory-gate-audit.ts --project <id> [--days N]` (read-only) printing that summary; verify: run it against a migrated test DB seeded with records.
- [x] 3.3 Docs: the table, the writer and the audit in `openwiki/architecture/issue-factory.md`, and one line in `CLAUDE.md`'s factory paragraph; verify: `bun run lint` (fitness checks).

## 4. Integration

- [x] 4.1 `bun run typecheck`, `bun run lint`, the server factory suite and `src/__tests__/db` pass.
- [x] 4.2 On a local factory run end to end, the table holds the run's triage, CI, review, proof, risk and merge records with resolutions, and the audit script prints them.
