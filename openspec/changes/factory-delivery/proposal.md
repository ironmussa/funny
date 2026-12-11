# Proposal

## Why

The factory board shows work as finished before its code reaches the branch it is meant for. A run
that merged into a lane's branch is in Done while the lane's finish pull request is still open
(goliiive-v2 #2183: 11 runs in Done, the pull request blocked by a "changes requested" review that
nothing in the factory read). A run whose own pull request is ready and waits for a merge sits in
Needs a person, mixed with failures, with every flow step painted as done.

Behind the display there are gaps in what the server watches: a lane's finish pull request has no
owner that reads its reviews and comments, a stopped or done run with an open pull request is never
checked for a merge made outside the factory, and a comment that holds the factory's merge does not
stop GitHub's auto-merge, which the factory armed itself.

## What Changes

One rule for runs and lanes: **an open pull request keeps its owner (the run, or the lane) in
delivery, and only the merge delivers it.**

- **Awaiting merge column on the board**, between Merge and Needs a person. It holds:
  - a run whose own pull request is open and which waits on that pull request (ready for a
    person's merge, waiting for GitHub, comments being handled), with or without a lane;
  - one card per active lane that has merged runs or a finish pull request, with the lane's merged
    runs inside it.
- **Done means delivered.** A `merged` run of an active lane is shown in its lane's Awaiting merge card,
  not in Done, until the lane is finished. A run in Awaiting merge is not drawn as finished: its flow
  strip ends with a "delivered" marker that is reached only when the code is merged.
- **Whether a wait is a delivery wait is decided on the server**, once, with the run's reason, and
  sent with every run view. The board only places what it gets.
- **Every open pull request of a run is watched until it is merged or closed**, whatever the run's
  state (today only `failed` and `waiting_human`). A merge outside the factory makes the run
  `merged`.
- **The review state of a delivery pull request is recorded** (none, approved, changes requested)
  for a run's pull request and for a lane's finish pull request, and shown on the card.
- **A lane's finish pull request has its comments handled** when the factory has pull request
  comments turned on: a read-only triage answers each comment, and each requested change becomes a
  follow-up issue labelled for the lane. When those runs have merged into the lane, the factory
  rebuilds the finish pull request (the same pull request is updated).
- **A comment that holds the merge turns GitHub's auto-merge off** on that pull request when the
  factory armed it.
- **Pull request comments are on by default for a new factory.** Existing factories keep their
  setting.

Not in this change: a new run state (see design D1), reading comments on a stopped run's pull
request, and merging or approving a lane's finish pull request (a person still does both).

## Capabilities

### New Capabilities

- `factory-delivery`: what "in delivery" means for a run and for a lane, how long an open pull
  request is watched, the recorded review state, comments on a lane's finish pull request and the
  follow-up issues they open, turning auto-merge off when a comment holds the merge, and the
  default of the pull request comments setting.

### Modified Capabilities

- `factory-pipeline-board`: the Awaiting merge column and its lane cards (Stage columns), what Done shows
  (Done shows every finished run), and the "delivered" marker of the flow strip (Flow progress
  strip).

## Impact

- **Shared contracts:** `factory-run-vocabulary` (which waits are delivery waits), `factory`
  (run view: `delivery`, pull request review state), `factory-lanes` (finish review state, comment
  counts).
- **Server, `services/factory/`:** `runs` (pull request state and review columns, the parked-run
  predicate, `factory_pr_comments` owned by a run or a lane), `engine` (watcher, parked-run
  reconcile, comment sweep), `roles` (comment triage for a finish pull request), `settings`
  (finish-lane watcher, comments default), `github` (reviews, disable auto-merge, issue creation),
  `lanes`. New migrations for `factory_runs`, `factory_lanes` and `factory_pr_comments`.
- **Core:** `@funny/core/github-app` gains "disable auto-merge" and "list reviews" calls.
- **Client:** `components/factory-board/` (column, lane card, placement), `lib/factory-run-labels`
  (flow strip), lanes dock (finish review state), factory settings, locales.
- **GitHub API:** more reads per watcher tick (one per watched open pull request) and new writes as
  the App: follow-up issues, disable auto-merge.
- **Docs:** `openwiki/architecture/issue-factory.md`, `CLAUDE.md` (factory section),
  `docs/architecture/state-machines.md` (comment states of a lane-owned comment).
