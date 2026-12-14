# Design

## Context

See proposal.md (Why). Today a gate's decision is visible only as: the run's `triage` and `review_verdicts` JSON, `regression_proof`, the `metrics` counters (bumped through `count()` in `engine/factory-action-provider/core.ts`, which also sends `factory.integration_event` to Abbacchio), the queued run's `wait_reason` (written and cleared in `runs/factory-runs-queue.ts`), and member controls in `activities`. Step durations already come from the workflow journal (`workflow_node_executions`, read by `runs/factory-step-timings.ts`). Agent cost is on `threads.cost`, linked through the run's `role_threads` / `thread_ids`.

A step reaches its run only through the six step capabilities (openspec `factory-step-capabilities`); the watcher's admission decision is pure (`admission/`) and its writes go through `runs`. Factory modules may import each other only as `MODULES` in `scripts/fitness/check-factory-modules.ts` allows.

## Goals / Non-Goals

**Goals:**

- One row per gate decision, written at the moment of the decision from the site that already makes it, with the commit and the deciding thread.
- A deterministic resolution of held records, so "approved unchanged" and "fixed by the agent" are facts, not guesses.
- A summary an audit reads without re-deriving anything from JSON columns.

**Non-Goals:**

- Shadow mode (only the `mode` column, always `enforce`).
- Backfilling runs from before the change: their counters have no commit or time, so a backfill would invent data. The audit window starts at the deploy.
- Post-merge escapes (reverts, follow-up bugs): GitHub is the source; the audit script may read it later.
- A board or tRPC view of the outcomes.

## Decisions

### D1. A table, not more counters or activities

`factory_gate_outcomes (id, run_id → factory_runs ON DELETE CASCADE, factory_id, gate, visit, head_sha, outcome, reason, mode, state, thread_id, cost_usd, started_at, decided_at, resolved_by, resolved_at, carried_sha)`, indexed by `(factory_id, decided_at)` and `(run_id, gate, state)`. `gate` is one of `triage | spec | admission | ci | review | regression_proof | risk | merge | integrate | pr_comments`; `outcome` one of `pass | fail | hold | sent_back | waived`; `state` `open | resolved`.
Alternatives: more `metrics` counters (no commit, no time, no resolution); `activities` rows (they are a user-facing feed with their own retention and dismissal, and hold member actions, not gate decisions); Abbacchio only (cannot join to runs and threads for the resolution, and its retention is not ours). About ten rows per run keeps the table small.

### D2. One writer in `runs`, reached through the `record` capability

`runs/factory-gate-outcomes.ts` owns every write and read (`recordGateOutcome`, `resolveGateOutcomes`, `readGateOutcomes`), exported from `runs/index.ts`. Step code reaches it through a new non-optional member of the `record` capability (`record.gates.decided(...)`, `record.gates.resolved(...)`), built in `engine/factory-step-capabilities/build.ts`; tests get it from `testProvider`'s flat host. The queue writes in `factory-runs-queue.ts` (path-overlap wait set / run admitted) and the run control (`approveMerge`, retry, take-over) call the `runs` functions directly, since they already live in or import `runs`.
Alternative: hooking `count()` in `core.ts`. It sees most action-provider events but not triage, admission or approvals, and its events carry no commit; the gate sites have it.

### D3. Resolution is a pure function of the stored record and an event, written with a compare-and-set

`resolveGate(record, event)` (pure, table-tested) maps:

- a later decision of the same gate that passes, on commit B: `agent` when B ≠ the record's commit, `automatic` when equal (a re-run that went green);
- a member's approve / retry / take-over addressing the held gate: `person`, carried on with the approved or current commit;
- an admission (the wait cleared because the run was admitted): `automatic`;
- the run merging: every still-open record of the run, `automatic`, carried on with the merge commit.
  The write is `UPDATE … SET state='resolved', … WHERE id IN (…) AND state='open'`, row count logged; a stopped, failed or done run leaves its records `open` (spec: a held run that never got past). This follows docs/architecture/state-machines.md: the transition table is `open → resolved`, decided from the stored row.

### D4. Recording never changes a gate

The writers return `ResultAsync`; every call site logs an error (namespace `factory`) and goes on. No gate reads this table. A gate's decision code is unchanged; the record call sits after it.

### D5. Cost at decision time

`cost_usd` is the deciding thread's `threads.cost` read when the decision is recorded (review, triage, spec, PR comment triage). CI, proof, risk, admission, merge and integrate have no agent thread: null. The audit adds the implementing thread's cost of fix rounds through `thread_ids`.

### D6. Abbacchio gets a counter, not the rows

Each recorded decision also emits `metric('factory.gate_outcome', 1, { gate, outcome, repo })`, so dashboards see the rates without querying the database. Event streams stay where they are.

### D7. The audit reads the table, plus the journal for time

`scripts/factory-gate-audit.ts --project <id> [--days N]` (read-only, server DB) prints per gate: decisions, held/sent back, resolutions by `agent` / `person` unchanged / `person` changed / `automatic` / open, median time held (decision → resolution), total cost. A pure `summarizeGateOutcomes(rows)` does the arithmetic and is unit-tested.

## Risks / Trade-offs

- [A gate site missed, so a gate looks cheaper than it is] → a test per gate asserts its site records a row (provider tests through `testProvider`, queue and control tests on the real migrated DB).
- [Resolution misattributed, e.g. a person pushed a commit by hand during a hold] → recorded as `agent` (commit changed); the audit treats `agent` as "changed after the hold", which is the question it asks. Documented in the script's output.
- [Extra writes on the hot path of every step] → one insert per decision (about ten per run), off the decision's critical result; failures are swallowed.
- [Postgres and SQLite schemas drift] → the schema drift test covers the new table.

## Migration Plan

Migration `180_factory_gate_outcomes` creates the table and indexes on SQLite and Postgres (`packages/server/src/db/migrate.ts`, `packages/shared/src/db/schema-sqlite/factory-tables.ts`, `schema.pg.ts`). Deploy the server; runners are unaffected. Rollback: revert; the table is only written, never read by a gate, so leaving it in place is harmless.
