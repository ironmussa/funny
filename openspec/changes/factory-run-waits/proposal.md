# Proposal

## Why

On 2026-12-14, with every agent thread finished, three factory cards looked stuck "in progress"
(issue #619, part 2 of #605):

| Card | Chip shown  | What was happening                                                                                  |
| ---- | ----------- | --------------------------------------------------------------------------------------------------- |
| #589 | `In review` | Review passed, CI green; step `merge`, waiting for the per-repository merge lane, held by #591.     |
| #593 | `In review` | Review passed, CI green; high risk, no merge approval yet.                                          |
| #591 | `Merging`   | The merge lane brought the branch up to date with `master`, so CI ran again; waiting on `security`. |

The card's state chip only words the run's state. What the run waits for is known on the server
(the concurrency leases of the merge lane, the run's risk and approval, the merge lane's own
wait) but never reaches the board, and the CI chip shows nothing while a run is `merging`.

## What Changes

- The run view carries `activeWait`, decided once on the server by `factoryRunActiveWait`
  (`@funny/shared/contracts/factory-run-waits`, beside the vocabulary of
  `factory-run-vocabulary`): `merge-lane` (with the issue of the run holding the lane),
  `needs-approval`, `merging-ci` (with the pending check names) or `merge-queue` (with the
  position GitHub reports); null when nothing applies. Older servers send none: read as null.
- The merge step records where its merge waits on the run (`factory_runs.merge_wait`, migration
  182): the pull request's checks (of a head the lane brought up to date, or still running at the
  merge), with the names still pending, or GitHub's merge queue and the place there; cleared when
  the wait ends, when the run waits for the lane slot again and when `merge` is entered again.
- A run records the auto-merge policy its flow runs with (`factory_runs.auto_merge`, migration
  183): its factory's setting with `.funny/factory.yaml` applied, as its merge gate reads it.
  Only a run under a recorded `low_risk` policy is said to need an approval before it is held.
- The run lists and single-run answers read the merge lanes' live (unexpired) leases and waiters once per answer
  (`readFactoryRunWaitFacts`) to name the run holding a lane.
- GitHub's merge-queue read asks for `mergeQueueEntry.position`; the pending CI state names the
  checks still running.
- The board's state chip words the wait ("Waiting for merge lane (behind #591)", "Needs
  approval" with the approve action the run's controls offer, "Merging · CI running" with the
  pending checks in its tooltip, "In GitHub's merge queue · #2"); otherwise it shows the state
  as before.

## Impact

- `packages/shared` (contract, schema), `packages/core` (merge queue, CI state),
  `packages/server` (migration, runs model, merge lane, action provider, run offers, tRPC
  factory port), `packages/client` (state chip, card, locales, stories).
