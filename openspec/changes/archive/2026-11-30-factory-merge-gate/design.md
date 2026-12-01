# Design

## Context

See proposal.md for the motivation. The current shape:

- **Alone** (`engine/factory-action-provider/`): `heldOnEntry` → `reviewHeld` / `riskHeld`,
  later `proofOfHead`. They read in-memory copies (`reviewer.verdicts()`, `state.lastProof`) and
  callbacks (`mergeApproved`, `classifyHead`), and change records on the way: `carryChecks`
  across a base merge, `approvalNotMoved` moves an approval, `classifyHead` records the risk,
  `runRegressionProof` proves.
- **Batch** (`engine/factory-queue-port.ts`): `reviewHold` / `riskHold` / `proofHold` read the
  stored `FactoryRunView` and change nothing. `landing/factory-batch-leader-steps.ts` (`eligible`)
  asks through `deps.hold(member): string | null` and parks whoever gets a string.

Every in-memory value is written to the run at the moment it changes (`record({ risk })`,
`record({ regressionProof })`, the reviewer's stored verdicts, the approval in `runs/`), so the
stored run already holds everything the decision needs.

A requeued batch member waits first in line and leads the next batch (`packages/pipelines`,
`batch.test.ts`), so its own `merge` step runs.

## Goals / Non-Goals

**Goals:**

- One decision, in one module, tested as a table with no fakes.
- No change in what a run merging alone does.
- The batch differences listed in the proposal closed.

**Non-Goals:**

- The culprit hold, the merge rounds, the stacked-run check and the "base keeps moving" hold:
  they stay where they are.
- The step capabilities funnel (`FactoryActionProviderDeps`) and run settlement.
- A shared vocabulary for every failure reason: only the gate's reasons are touched.

## Decisions

### D1. The gate is a pure function over one commit's records

`landing/factory-merge-gate.ts` takes the head commit, the run's review verdicts, risk, merge
approval and regression proof, the factory's auto-merge setting and the two options
(`requireReview`, `requireRegressionProof`), and answers:

- `merge`;
- `hold`, with a reason kind: `review failed` or `high risk` (and the risk reasons);
- `not-ready`, naming the missing record: `review`, `risk` or `proof`.

Every input type is in `@funny/shared/contracts/factory` (`FactoryReviewVerdict`, `FactoryRisk`,
`FactoryMergeApproval`, `FactoryRegressionProof`), so `landing` needs no new entry in `MODULES`.
`HIGH_RISK_HOLD` moves from `runs/factory-runs-model.ts` to the shared contract, re-exported
where it is used today.

Alternative: put the record-changing work behind the gate too. Rejected: it needs the runner and
GitHub, exists once, and would make the decision untestable without fakes.

Alternative: `engine/`. Rejected: it keeps the decision beside the provider it is pulled out of.

### D2. A proof that does not allow the merge is "not ready", never "hold"

Alone, a missing or failing proof of the head makes the step prove it and return the proof's own
result (to the implementer, or unavailable). The gate has no proof hold for that reason.

### D3. Alone: bring the records up, re-read the run, ask the gate

`holds.ts` keeps `historyRewritten`, `verdictOf`'s carry, `heldOnCurrentBase` and the approval
move as the "bring up" step. After it, the step reads the stored run and asks the gate. It maps
the answers to today's results:

| Gate answer                         | Result alone (unchanged)                                                                       |
| ----------------------------------- | ---------------------------------------------------------------------------------------------- |
| `hold: review failed` / `high risk` | `holdMerge` with that reason                                                                   |
| `not-ready: review`                 | `holdMerge` with `no review`                                                                   |
| `not-ready: risk`                   | cannot happen after `classifyHead`; treated as `high risk` (what was not read was not checked) |
| `not-ready: proof`                  | `proofOfHead` proves or carries, as today                                                      |

**As built (step 1).** The gate is exported as its three checks (`reviewCheck`, `riskCheck`,
`proofCheck`) and `mergeGate`, which composes them in that order. Merging alone asks each check
right after bringing its record up (`proofCheck` inside `proofOfHead`), so the order of side
effects (no classification before the review hold) is kept. The records come from the provider's
own copies (the reviewer's verdicts, the classified head, `mergeApproved`), not from a
`currentRun()` reader: they are the values written to the run at the same moment, and reading them
back would have meant rewriting every provider fake. The gate takes `approvedSha` (the commit an
approval covers now) instead of the approval record.

One behaviour of merging alone changes: a head whose risk class is of another commit (`not-ready:
risk`) is held with `high risk` ("could not be classified"), and on entry the base is brought in
first, as for a high-risk head. Before, the risk gate let it through unclassified. It happens when
the head cannot be read, or when GitHub still answers the old head right after the merge lane
updated the branch, so the commit merged would have been one whose risk nobody read. It is covered
by the gate's table ("a risk class of another commit"); no provider test, since faking it needs
GitHub to answer a different head by call count.

The provider gets one reader of the current run (the job already holds `run`; a `currentRun()`
dependency replaces `storedProof`, `mergeApproved` and `mergeApproval` as gate inputs). The
in-memory `state.lastProof` stays for publishing the check; it stops being a gate input.

### D4. Batch: the queue port asks the gate with strict options for members

`holdOf` becomes: the culprit hold first (unchanged, its own reason), then the gate over the
member's stored run. Options: the leader's own for the leader (`member.holder === null`),
`requireReview: true, requireRegressionProof: true` for every other member.

`MergeQueueDeps.hold` answers three ways. `eligible` decides `held` (with the reason kind) for a
hold and `requeued` (with why) for not ready. `recordHeld` stores the reason kind as
`failureReason`; the sentence stays in the batch outcome.

A leader that is not ready (for example no proof of its head yet) gets `requeued` from its own
batch, which `asBatchLeader` already maps to the serial path, where the proof runs. Today it is
parked with `merge queue`.

### D5. `allowsMerge` on the proof record

`proofVerdict` and `reusedProof` know `testRequired`; they store `allowsMerge` on the record.
The gate reads `allowsMerge ?? verdict === 'pass'`. `carryProof` copies it. The field is
optional in the contract schema: no migration, and old records behave as the batch treats them
today.

### D6. Tests replace, not layer

- `factory-merge-gate.test.ts`: a table over the three answers, including a record of another
  commit, an approval of the head, `autoMerge: 'all'`, both options off, and an old proof record.
- Cases in `factory-action-provider.test.ts` and `factory-merge-batch.test.ts` that only assert
  a gate outcome are deleted. Kept: one wiring test per path per answer, and every test of the
  "bring up" step (carry, approval move, rewritten history).
- New batch tests: each scenario of the spec delta.

### D7. Two steps

1. Extract the gate and switch the path alone to it. Behaviour does not change; the existing
   provider tests pass untouched before any is deleted.
2. Switch the batch path, with the behaviour changes.

## Risks / Trade-offs

- [A stored run read after "bring up" lags the in-memory state] → every write is awaited before
  the read; the wiring test for the carry across a base merge covers it.
- [A flow that waives the review never rides in another run's batch] → accepted: it merges on
  its own serial path; stated in the spec.
- [More requeues, so more runs merge alone] → only for members a batch parks today; the batch
  metrics (`batch_ended`, requeue reasons) show the rate.
- [The leader no longer parks with `merge queue` when it lacks a proof] → it proves and merges
  alone, which is what the same run does without a batch.

## Migration Plan

No data migration. Step 1 and step 2 are separate commits; reverting step 2 restores today's
batch behaviour and leaves the gate in place.
