# Design

## Context

See proposal.md for the motivation. The facts of the current code that shape the design:

- **A run never ends `done` because it opened a pull request.** A flow that completes with the
  pull request open settles as `parked-ready`: state `waiting_human`, no reason, no current step
  (`engine/factory-run-settlement.ts`). The board puts every `waiting_human` run in Needs a person
  (`client/components/factory-board/board-columns.ts`), and `factoryRunSteps` marks all its steps
  done (`client/lib/factory-run-labels.ts`).
- **`merged` is written when the run's own pull request merges.** For a lane run that is the merge
  into the lane's branch, not into the branch the lane finishes into.
- **A lane's finish pull request is not a run.** `factory_lanes` stores `finish_pr_number` and
  `finish_state` (`idle` / `resolving` / `needs_human`); `watchFinishedLanes`
  (`settings/factory-lane-finish.ts`) only reads whether the pull request is open, closed or
  merged. Pressing "Finish lane" again rebuilds the finish branch and updates the same pull
  request (`openPullRequest` answers the open one).
- **Parked runs are reconciled with GitHub only from `failed` and `waiting_human`**
  (`REOPENABLE_STATES`, `awaitsPullRequest` in `runs/factory-runs-model.ts`). A `stopped` run with
  an open pull request is never checked.
- **Pull request comments are per run and opt-in** (`pr_comments_since`, `factory_pr_comments`,
  `engine/factory-pr-comment-sweep.ts`, `roles/factory-pr-comments.ts`). The sweep watches
  `waiting_human` runs and, when the setting is on, runs in flight.
- **Auto-merge is armed by `merge`** (`autoMergeOrMerge` in `github/factory-pull-requests.ts`,
  `enablePullRequestAutoMerge` in `@funny/core/github-app`). Nothing turns it off.
- Constraints: status fields are state machines written with compare-and-set
  (`docs/architecture/state-machines.md`); what a run offers and why it waits is decided on the
  server (`factory-run-vocabulary`); factory code lives in modules with a declared import table
  (`fitness:factory-modules`), and `roles` imports nothing of `engine`.

## Goals / Non-Goals

**Goals:**

- One definition of "in delivery" for a run and for a lane, computed on the server.
- The board shows Done only for code that reached its destination branch.
- No open pull request the factory created goes unwatched.
- Each of the five task groups ships by itself; the first is client and contract only.

**Non-Goals:**

- A new run state or a new lane state.
- The factory merging, approving or classing the risk of a lane's finish pull request.
- Reopening a merged run because of a comment on the finish pull request.
- Reading comments on the pull request of a run a member stopped or marked done.
- Webhooks: the watcher's poll stays the only source.

## Decisions

### D1. "In delivery" is derived on the server, not a new run state

The run view gains `delivery: boolean`, computed from the stored run where
`decodeFactoryRunReason` and `offeredFactoryRunControls` already are
(`@funny/shared/contracts/factory-run-vocabulary`). Each fixed reason gets a `delivery` flag in
the vocabulary's table, so a reason added later does not compile without one. The rule:
`state = waiting_human`, pull request recorded and last seen open, and the reason is none
(parked ready), "pull request comments", or the wait for GitHub's merge. Reasons that ask for a
decision in funny (high-risk approval, failed review, failed proof, a failure at a step) are not
delivery.

_Alternative: a new state `awaiting_merge`._ Rejected. Every list that names `waiting_human`
(reopenable, holdable, the comment sweep, the parked reconcile, settlement, admission) would need
the new state, with the same transitions in and out. It would change no behavior, only the name
the board reads, and a stored-state migration of live runs is hard to roll back.

_Alternative: the client derives it from `state` and `reason`._ Rejected: it is the kind of
second copy `fitness:factory-run-vocabulary` exists to prevent, and the agent tools
(`funny_factory_runs`) need the same answer.

### D2. A lane's delivery stage is derived from stored lane columns

The lane view gains `delivery: null | 'collecting' | 'building' | 'needs_person' | 'open' |
'changes_requested'`, a pure function of `state`, `finish_pr_number`, `finish_state`, the new
`finish_review` column (D4) and whether a run merged into it. `null` for a finished lane and for
an active lane with no merged run and no finish pull request. No new stored status: `finish_state`
keeps its three values.

The client groups a `merged` run under its lane when the lane's `delivery` is not null, by
`run.lane` and `run.factoryId`. A run whose lane is not in the listed lanes (deleted lane, older
data) goes to Done, so nothing is hidden by a missing join.

"Whether a run merged into it" is one aggregate query per factory in the lanes read, not a
per-lane query.

### D3. The last seen state of a run's pull request is stored

`factory_runs` gains `pr_state` (`open` | `merged` | `closed`, null when no pull request is
recorded), written with the pull request's URL and by the reconcile. The watched set becomes: not
`merged`, `pr_url` set, `pr_state = 'open'` (or null, for rows from before the column). This
replaces the state list in `awaitsPullRequest` for the pull-request half; the 14-day branch
lookup for a parked run with no recorded pull request stays as it is.

Outcomes, by the run's state when the pull request is found:

| Found  | `failed` / `waiting_human`    | `stopped` / `done` / `on_hold`    |
| ------ | ----------------------------- | --------------------------------- |
| merged | `merged` (as today)           | `merged`                          |
| closed | ends as today (`closeParked`) | state kept; `pr_state = 'closed'` |

Each write is a compare-and-set on the state it read. `stopped → merged`, `done → merged` and
`on_hold → merged` are new transitions, added to the run transition table.

_Alternative: widen `REOPENABLE_STATES`._ Rejected: that list also decides retry and take-over,
which must not change.

_Cost._ One pull request read per watched run per tick. Without `pr_state`, every stopped run
with a pull request would be read forever; with it, a closed pull request is read once. The
existing stopped runs are backfilled lazily: their first read sets the column.

### D4. Review state is read with the pull request state, by one function

A pure `reviewStateOf(reviews, isWriter, isOwn)` in the `github` module: take each reviewer's
latest `APPROVED` / `CHANGES_REQUESTED` review (a later `COMMENTED` does not clear either;
`DISMISSED` does), drop the factory's own (the `PR_COMMENT_MARKER` and the App's login) and
non-writers, then `changes_requested` if any asks for changes, `approved` if any approved, else
`none`. It is stored as `factory_runs.pr_review` and `factory_lanes.finish_review`.

It is read only for runs in delivery and lanes with an open finish pull request, in the same pass
that reads the pull request's state, and only written when it changed. Writer checks reuse the
comment watch's `canWrite`, cached per login per tick.

_Alternative: GitHub's `reviewDecision`._ Rejected: it is null on a branch without a review
requirement, which is the common case for a lane's target.

### D5. A comment record is owned by a run or by a lane

`factory_pr_comments` gains a nullable `lane_id`; `run_id` becomes nullable; a check constraint
requires exactly one. The comment state machine and its compare-and-set writers are unchanged.
The repository's reads take an owner (`{ runId } | { laneId }`).

The triage role already answers "what does each comment need" from read-only inputs. It gains a
second target: for a finish pull request its checkout is the finish branch, and a requested
change is answered with a restatement and, when the comment names one, the issue of the run the
change came from. `roles` still reaches its thread only through `role-runner`.

What differs is what the engine does with a requested change:

| Owner | Requested change goes to                                  |
| ----- | --------------------------------------------------------- |
| run   | the implementing thread, the run reopens (unchanged)      |
| lane  | a new issue with the factory's label and the lane's label |

The issue is created by the server as the App, from a template: the triage's restatement, a link
to the comment, the finish pull request's number, and the source issue when known. Comment text
never enters it, the same rule as for the follow-up sent to an implementer. The record moves to
`addressing` with the issue number stored on it, so a tick that crashes after creating the issue
finds it by the comment's marker in the issue body before creating another.

The lane's label on the issue sends its run to the lane by the existing admission rule; nothing
new routes it.

_Alternative: reopen the merged run that the comment names._ Rejected: its branch is merged and
deleted, the lane has moved, and several comments on one finish pull request would reopen runs
that then conflict in the lane. A new run from the lane's head is the path that already works.

_Alternative: one follow-up issue per review._ Rejected: a review like #2183's mixes independent
fixes of different severity; one issue per change lets each be triaged, split or closed by
itself.

**Limit.** At most 10 issues per finish pull request per day, counted from the stored records.
The author filter (writers and listed bots) already bounds who can cause one; the limit bounds a
noisy bot.

### D6. The rebuild after follow-up runs is the existing "Finish lane", started by the watcher

On the watcher's tick, for a lane with comment records in `addressing`: when each record's issue
has a `merged` run in the lane, or is closed, and no run of the lane is in flight, the watcher
calls the same use case as the button (`finishLane` in `settings/factory-lane-finish.ts`) as the
factory's enabler, then marks those records handled and posts one templated comment on the pull
request. The records' transition to handled is the compare-and-set that makes the rebuild happen
once: the tick that wins the transition for the first record runs the rebuild.

A rebuild that ends in `needs_human` is shown by the lane's delivery stage (D2); the records stay
handled, since the code is in the lane and a person now owns the finish.

### D7. Auto-merge is turned off where the comment is recorded

`@funny/core/github-app` gains `disableAutoMerge` (GraphQL `disablePullRequestAutoMerge`). The
merge step already records that it armed auto-merge for a head; the comment sweep, after it
records a new comment for a run with that mark, calls it and clears the mark. A failure leaves the
mark, so the next tick retries, and sets a warning on the run view.

The window between a comment and the next poll cannot be closed without webhooks. When the
reconcile finds the pull request merged while the run has a comment not acted on, it records a
`factory.merged_with_comments` server activity before the comments are dropped.

No change to the merge path: once the comments are handled, the run reopens or resumes as today
and `merge` arms auto-merge again for the new head.

### D8. The board: a column id, a lane card, and a strip marker

- `FactoryBoardColumnId` gains `delivery`, placed after `merge`. `placeFactoryRuns` takes the
  listed lanes and returns, besides each run's column, the runs grouped under each lane card.
  The rule order: replaced runs → Done (unchanged); `run.delivery` → Awaiting merge; `merged` with a
  lane in delivery → that lane's card; otherwise the state table.
- `LaneDeliveryCard` in `components/factory-board/`: `BranchBadge` for the branches, `LabelBadge`
  for the stage, the pull request link, counts, and a `Collapsible` list of the merged runs (the
  existing run card, compact). Clicking the card opens the lanes dock on that lane.
- The card offers **Finish lane** wherever the lanes dock offers it for that lane (same `steer`
  check, same refusal while a run of the lane is in flight), through the dock's existing action in
  `data/factory/`. It is a lane action, not a run action, so "Board is read-only" still holds: no
  run changes column by a gesture on the board. With a finish pull request already open the button
  reads "Update pull request", since pressing it rebuilds the same pull request.
- The column is named "Awaiting merge" (`es`: "Esperando merge", `pt`: "Aguardando merge"). The
  concept in code and contracts stays `delivery`: the column also holds lanes still collecting
  runs, which wait for no merge yet.
- `factoryRunSteps` gains the "delivered" marker as a last entry of kind `delivery`, so the strip
  component and the run panel's timeline render it without a second code path.
- The list layout (`FactoryQueueSection`) gains a `delivery` section between `active` and `queue`
  with the same members.
- Column limits (`Stage limits in column headers`) do not apply to Awaiting merge: it is not a stage
  the factory admits into.

### D9. The comments default changes only where a factory row is created

`saveFactorySettings` sets `pr_comments_since = now` when it inserts a factory row and the request
does not say otherwise. No migration touches existing rows. The settings screen already shows the
switch.

## Risks / Trade-offs

- [A lane that is never finished keeps its merged runs out of Done for good] → The lane card is
  collapsed by default and counts as one card; the `collecting` stage says why. Finishing or
  deleting the lane moves them.
- [More GitHub reads per tick: one per watched pull request, plus reviews for delivery ones] →
  `pr_state` stops reads of closed pull requests; reviews are read only in delivery; both go
  through the existing per-factory tick and its rate-limit backoff. Measure the tick's request
  count before and after on the local factory (group 2).
- [A follow-up issue opened from a comment is a GitHub write nobody pressed a button for] → Only
  writers and listed bots, only when comments are on, at most 10 a day per pull request, each one
  a recorded `factory.*` activity, and the issue text is a template around the triage's
  restatement.
- [Prompt injection through a comment] → Unchanged from `factory-pr-comments`: the triage is a
  read-only thread, comment text reaches it as role input, never a prompt, and never reaches an
  issue body or an implementer.
- [Comments on by default raises agent cost for new factories] → One triage per comment batch,
  read-only; the switch is on the settings screen and named in the enable dialog.
- [Auto-merge wins the race against the comment poll] → Recorded as an activity (D7); the
  alternative is webhooks, out of scope.
- [The watcher rebuilds a finish pull request while a person edits it by hand] → The rebuild
  recuts the finish branch from its target, as the button does today; the templated comment says
  so. A person who wants to keep hand edits turns comments off or finishes the lane themselves.

## Implementation notes

- **Group 3 before group 2.** `reviewStateOf` (2.4) was built with group 3, reading the reviews
  from the comment list the watcher already fetches (no new GitHub call). The rest of group 2
  (`pr_state` on runs) is still to do.
- **At most one issue per comment by claiming, not by searching.** A requested change moves to
  `addressing` before the issue is opened, and `issue_number` is set when GitHub answers. A claim
  left without an issue for 10 minutes fails and the member is told. Searching issue bodies for
  a marker (D5) was dropped: GitHub's search index lags, so it cannot prevent a second issue.
- **Follow-up issues are queued directly** (`runs.enqueue`) besides carrying the factory's
  label, so a factory in manual mode works them too; the lane label still routes them.
- **Over the daily limit** a change goes back to `pending` and no new triage starts that day.
- **Comments recorded only since `pr_comments_since`.** Turning comments on does not read
  reviews written before (the review state is read regardless).

## Migration Plan

1. Group 1 (contracts and client) deploys with a server that sends `delivery` computed from
   existing columns: no migration. Older clients ignore the new fields.
2. Group 2 adds `pr_state` and `pr_review` (nullable, no backfill; null `pr_state` with a
   `pr_url` is treated as open and resolved on first read).
3. Groups 3 to 5 add `finish_review`, the `factory_pr_comments` owner columns and the auto-merge
   mark, all nullable.

Rollback: each group is reverted by itself. The new columns are nullable and ignored by older
code. Issues already opened by group 3 stay in the repository as ordinary issues.

Server deploy only; the runner is unchanged (the triage thread uses the existing read-only role
launch).
