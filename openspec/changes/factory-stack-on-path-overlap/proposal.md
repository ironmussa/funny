## Why

Stacking (`dependencies: stack`, factory-integration D10) applies only to GitHub's "blocked by"
relation. Two issues whose likely paths overlap are handled by waiting, and that wait ends the
moment the other run stops "changing files": when it parks in `waiting_human` with its pull
request still open (CI blocked by a GitHub limit, a failed fix loop, a review that needs a
person). The waiting run then starts from the base branch, without the other run's changes, and
both pull requests edit the same files from the same base: one of them meets the conflict in
`integrate`. On 2026-12-15, with GitHub Actions out of budget, every overlapping issue was built
this way (#661).

## What Changes

- A factory (or a send) with `dependencies: stack` also stacks on a **path overlap**: a queued
  run whose contract's likely paths overlap exactly one other run, whose latest run has an open
  pull request and is still worked on (`pr_open`, `waiting_ci`, `fixing`, `reviewing`, `merging`,
  `waiting_human`), starts on that run's branch, as a dependency stack does today.
- With `stack`, a run whose pull request is open but parked in `waiting_human` keeps holding its
  likely paths for the runs that would overlap it, so they stack on it instead of starting from the
  base without its changes. With `wait` nothing changes.
- A run still waits when it overlaps a run without a pull request (still changing files), more
  than one run with an open pull request, a run on another base branch, or a run that is itself
  at the end of a stack two deep.
- Everything after admission is today's stacking: wait for the blocker at the end of `ci`,
  retarget once it merged, `integrate`, park when it ends without merging.
- Not in this change: the `## Blocked by` text the issue also reports (dependencies written only
  in the issue body). It is a separate triage/spec-tooling change.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `issue-factory`: stacking (`dependencies: stack`) also applies to a path overlap with one run
  whose pull request is open, and with `stack` such a run holds its paths while parked.

## Impact

- `packages/server/src/services/factory/admission/factory-admission-holds.ts` (new
  `overlapStackTarget`), `factory-admission.ts` (`holdStep`).
- `packages/server/src/services/factory/roles/factory-triage.ts` (`busyPathsOf` learns to count
  open pull requests parked for a person), and the triage path check's reader in
  `engine/factory-step-capabilities/build-coordination.ts`.
- No schema, contract or setting change: the board already shows a stacked run. The `stack`
  option's description in the settings and the send dialog mentions overlaps (en, es, pt).
- `stack` is the default (`dependenciesOf` reads anything but `wait` as `stack`), so every factory
  not set to `wait` stacks on overlaps after this deploys. A factory set to `wait` is unchanged.
