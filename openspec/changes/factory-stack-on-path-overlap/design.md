## Context

See proposal.md for the motivation. What the code does today:

- **Who holds paths.** `busyPathsOf` (`roles/factory-triage.ts`) counts a run's likely paths while
  it is `triaging` (with a `ready` contract), `working`, `pr_open`, `waiting_ci`, `fixing`,
  `reviewing` or `merging`, and, with `holdPathsAwaitingApproval`, while it is parked for a
  high-risk approval. A run parked in `waiting_human` for any other reason (CI blocked by a GitHub
  limit, fix loop exhausted, review needing a person) holds nothing, even with its pull request
  open. **Correction to the issue:** paths are not released when the PR opens. They are released
  when the run parks. The 2026-12-15 example is that case, because blocked CI parks the run.
- **Where overlap is checked.** Twice. (1) Admission (`admission/pathsHeld`, inside `holdStep`)
  checks a queued run that already has a contract. (2) The triage step (`heldForPaths`) checks a
  run whose contract it just wrote, reading busy paths through
  `coordination.paths.busy` (`build-coordination.ts`: the in-flight runs plus the runs parked for
  approval). A run without a contract is admitted without a path check. Triage then sends it back
  to the queue (`holdForPaths`, `paths-overlap`), and admission decides again on the next tick
  with the stored contract.
- **Stacking.** `stackTarget` returns a `FactoryStackedOn` for one blocker found through the
  "blocked by" relation. `admitAndStart` stores it on the run. Everything downstream
  (`factory-stacking.ts`: base, diff base, wait at end of `ci`, retarget, park when the blocker
  is `failed` / `stopped` / `no_change`) reads only `run.stackedOn`. It does not care why the run
  stacked. A blocker parked in `waiting_human` counts as `in-flight`, so the stacked run waits for
  it, it does not park.

## Goals / Non-Goals

**Goals:** stack on a single overlapping run with an open PR, in the admission module, through the
existing `stackedOn` path. Make parked open-PR runs visible to the overlap check only when the
factory stacks.

**Non-Goals:** a new setting, a schema, contract or UI change, any change to dependency stacking
(no depth limit is added there), and the `## Blocked by` text gap (a separate issue).

## Decisions

### D1. The opt-in is `dependencies: stack`, not a new `overlap` setting

`dependencies` already means "stack on a run in flight instead of waiting for it". It is resolved
per run (`dependenciesOf`: the send's choice, else the factory's), and the send dialog and settings
already offer it. A separate `overlap: 'base' | 'stack'` setting would need a column, a contract
field, settings UI and send UI for a distinction nobody has asked for yet.
_Alternative:_ the new setting from the issue. It is kept as a follow-up if a factory wants one
without the other.
_Cost:_ `stack` is the default (anything but `wait` reads as `stack`), so every factory not set
to `wait` starts stacking on overlaps when this deploys.

### D2. `stack` makes a parked run with an open PR hold its paths

`busyPathsOf` takes an `openPullRequests` flag. When it is set, a run in `waiting_human` with a
`prUrl` takes its paths too. These are the same states `STACKABLE_STATES` lists: every other
stackable state already holds paths. Both checks pass the flag, from the run's resolved
`dependencies`:

- admission: `pathsHeld` reads it from `dependenciesOf(pass.factory, run)`. The pass's `runs` are
  every run of the factory, so parked runs are already there.
- the triage check: `paths.busy` in `build-coordination.ts` adds the factory's parked runs with
  an open PR. A `runs.parkedWithPullRequest(factoryId)` read (every `waiting_human` run with a PR; it replaces `awaitingApproval`, and `busyPathsOf` tells the reasons apart)
  keeps this off `runs.list`.

Without the flag, a parked run is invisible to both checks, and the queued run starts from the
base: exactly the bug. With the flag, it is a blocker the run either stacks on (D3) or waits for.
_Alternative:_ stack only from admission, on runs that hold paths today. That misses the reported
case (a parked blocker), so it was rejected.

### D3. `overlapStackTarget` in the admission module, after the existing holds

`holdStep` becomes:

1. `blocked`, then `stackedOn = stackTarget(...)`, as today.
2. `reason = (stackedOn ? null : blocked) ?? pathsHeld(...)`, as today, with D2's flag.
3. **New.** When nothing but a path overlap holds the run (no `blocked`, no dependency
   `stackedOn`, `reason.kind === 'paths-overlap'`), call
   `overlapStackTarget(dependencies, pass, run, reason, base)`. If it returns a target, the run
   starts stacked on it.

`overlapStackTarget` is pure (in `factory-admission-holds.ts`, next to `stackTarget`). It returns
a target only when all of these hold:

- `dependencies === 'stack'` and `reason.blockers.length === 1`;
- the blocker issue's latest run is in `STACKABLE_STATES` with a `prUrl`;
- that run's base branch is the candidate's (`baseBranch ?? null` on both sides; a lane's run
  never stacks on a default-branch run);
- `stackDepth(blocker) + 1 <= MAX_OVERLAP_STACK_DEPTH` (2), where depth follows unretargeted `stackedOn`
  links through `pass.runs`. A run with no stack has depth 0. A cycle or a missing run stops the
  walk and counts as too deep.

Otherwise the `paths-overlap` reason stands and the run waits. That covers several open PRs (it
waits until at most one is unmerged, then step 3 picks that one up), a blocker without a PR, and a
stack that would be too deep. `paths-awaiting-approval` never stacks: building on a high-risk
change a member has not approved is what that hold exists to prevent.

Step 3 re-checks nothing. With one blocker, excluding it from the busy paths (as `busyPathsOf`
does for `stackedOnRunId`) leaves no overlap, by construction.

### D4. Nothing changes after admission

The stored `stackedOn` is the same `FactoryStackedOn` shape, so `factory-stacking.ts`, the merge
queue's order, retargeting, `integrate` and `busyPathsOf`'s exclusion of the stacked-on run all
apply unchanged. A run that triage held and admission then stacked replays its stored contract
(`heldForPaths: true`). Its triage check excludes the run it is stacked on, so it is not held
again.

## Risks / Trade-offs

- [A run waits behind a parked PR nobody resolves, where today it would start from the base] →
  Only with `stack`, which chose building on in-flight work. The wait reason names the run, so a
  member sees whom to unblock. Today's outcome (a conflict later) was the worse one.
- [A stacked run inherits an unverified change] → The depth limit is 2, and the stacked PR's
  review and risk are about its own diff (`diffBase`), as in D10.
- [Several open PRs make the run wait where it used to start] → This is what the issue asks for.
  It starts as soon as at most one of them is unmerged.
- [Every factory on the default `stack` changes behavior on deploy] → Called out in the
  proposal and the commit, and the option's description says so. A factory that does not want
  it sets `wait`.

## Migration Plan

Server-only, no migration. Rollback is a revert. Runs that were stacked keep working, because
`stackedOn` is the existing field.
