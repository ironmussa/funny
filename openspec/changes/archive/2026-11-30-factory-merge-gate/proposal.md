# Proposal

## Why

Whether the issue factory may merge a commit is decided in two places that disagree. A run that
merges alone decides in its `merge` step (`engine/factory-action-provider/holds.ts`, `proof.ts`,
`approvals.ts`); a run that merges as a member of a batch is decided by a second set of checks
in `engine/factory-queue-port.ts`. Five fixes landed in this cluster in four weeks, and reading
the two side by side shows four differences in behaviour:

- A batch member whose head commit has no risk classification passes the risk check. Alone, the
  head is classified first.
- A batch member whose review, approval or proof is of another commit is parked for a person.
  Alone, the same run carries them across a base merge, or proves the head, and merges.
- A batch applies its leader's `require_review` and `require_regression_proof` to every member,
  so a leader whose flow waives the review waives it for members whose flow requires it.
- A batch accepts only a proof with verdict `pass`. Alone, `skipped` is accepted when the issue
  needs no regression test.

A parked batch member also stores a free sentence as its reason, which the board cannot
translate, while a run parked alone stores a fixed reason.

## What Changes

- One **merge gate** (see `GLOSSARY.md`) decides, for one commit and from what the factory run
  recorded for it, one of three answers: merge, hold for a person (with a fixed reason), or not
  ready (naming the missing record). Both paths ask it.
- A run merging alone keeps its behaviour: its `merge` step first brings the run's records up
  to the head (carry across a base merge, approval move, risk classification, proof), then asks
  the gate.
- Batches change:
  - a member that is not ready leaves the batch and waits again, and is no longer parked;
  - a head with no risk classification no longer passes;
  - a member needs a passing review and a proof that allows the merge, whatever the leader's
    flow sets;
  - a `skipped` proof that allows the merge counts;
  - a parked member's run stores the same fixed reason as a run parked alone.
- A regression proof record says whether it allows a merge, decided when it is recorded.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `issue-factory`: adds the rule for when a batch member merges, waits again or parks, and that
  a proof record states whether it allows a merge.

## Impact

- Server, `packages/server/src/services/factory/`: a new merge gate in `landing/`; the gate
  checks in `engine/factory-action-provider/holds.ts` and `engine/factory-queue-port.ts` call
  it; `landing/factory-batch-leader-steps.ts` learns the "not ready" answer.
- `@funny/shared/contracts/factory`: `allowsMerge` on the regression proof record (optional, so
  stored records stay valid and no migration is needed), and the hold reason `high risk`
  defined there.
- Client: no change required. A parked batch member now stores `review failed` or `high risk`,
  which the board already has labels for.
- Tests: a table test of the gate replaces the gate-outcome cases in
  `factory-action-provider.test.ts` and `factory-merge-batch.test.ts`.
