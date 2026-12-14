# Proposal

## Why

The issue factory wraps every run in gates (triage, spec, path-overlap admission, CI rounds, review, regression proof, risk hold and merge approval, merge holds and send-backs, integration, pull request comment triage). We cannot tell which of them earn their cost: what a gate decided is spread over five places in five shapes (`triage`, `review_verdicts`, `regression_proof`, the `metrics` counters, `activities`), the counters carry no time and no commit, and nothing records what happened after a gate held a run (did the agent change the code, or did a person approve the same commit unchanged). An audit of the harness ("is this gate necessary, or should the agent handle it alone?") needs one record per gate decision.

## What Changes

- A new server table `factory_gate_outcomes`: one row per decision a gate makes on a run (gate, commit, outcome, short reason, when it started and was decided, the thread that decided it and its cost), and, once the run moves on, how it was resolved (by the agent with a new commit, by a person on the same commit, by itself, or never).
- One writer in the factory's `runs` module (`recordGateOutcome` / `resolveGateOutcome`), called from the existing gate sites; resolution is a compare-and-set from `open` to `resolved`.
- Every row carries a `mode`; this change writes `enforce` only. `shadow` (the gate decides and records, but does not hold the run) is reserved for a later change and is not implemented here.
- A metric `factory.gate_outcome` (gate, outcome) to Abbacchio for dashboards; per-event streams (CI polls, queue ticks, agent logs) stay in Abbacchio, not in the table.
- A read-only audit script that summarizes, per gate and window: decisions, how many held or sent back, time and cost added, how many holds a person resolved on an unchanged commit.

## Capabilities

### New Capabilities

- `factory-gate-outcomes`: what the factory records about each gate decision on a run, how the record is resolved, and the per-gate summary an audit reads.

### Modified Capabilities

(none: gates decide as before; only what they record is new)

## Impact

- Database: migration `180_factory_gate_outcomes` (SQLite and Postgres schemas), rows deleted with their run.
- Server: `services/factory/runs/` (new writer and reads, exported from its index); the gate sites in `engine/` (watcher admission, action provider: CI, review, proof, risk, merge holds, integrate, approvals) and `roles/` (triage, spec, PR comment triage) call the writer through the run's record capability.
- Scripts: `scripts/factory-gate-audit.ts` (read-only).
- Related: `factory-definition-and-measurement` measures agent configurations per step; this change measures gates. It reuses step timings from `workflow_node_executions` and does not change `outcomes`.
- Out of scope: shadow mode, post-merge escapes (reverts, follow-up bugs: the audit reads them from GitHub), any change to what a gate decides.
