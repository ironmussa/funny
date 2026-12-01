# Design

## Decisiones a confirmar

Taken without asking, where the three readers disagree today. Each one names what changes and
for whom. Step 1 changes none of them: it expresses each reader's current set through the table.
Step 2 applies them.

1. **`on_hold` is not ended.** It is its own phase, `held`: no flow, no slot, holds its issue, and
   runs nothing. The server already treats it so (not in `TERMINAL_STATES`). The client's
   `ENDED_FACTORY_STATES` counts it as ended ("nothing runs"); that set becomes the derived
   `runsNothing` (ended ∪ held) and keeps its use for the badge variant. The agent already lists
   it as open.
2. **A run on hold offers Stop** besides Release. The server accepts it today
   (`FLOW_TRANSITIONS.stopped` includes the held state) and an agent can do it; the board does
   not offer it, so a member cannot give up a held run without releasing it first. _Change:_ the
   board shows Stop on a held run.
3. **`failed` is ended and not settled**; it is the only ended state that is not. Server: ended
   (unchanged). Agent: open (unchanged, since "open" for an agent becomes "not settled").
4. **Settled = `merged`, `done`, `no_change`, `stopped`** (ended without a failure). Today the
   client's Active filter uses `merged`, `no_change`, `stopped` and the agent's `ENDED` uses
   `merged`, `done`, `stopped`. _Change:_ the Active filter also hides `done` (a run without an
   issue that finished, e.g. a scheduled audit that reported); an agent's list moves `no_change`
   runs from "open" to "recently ended". `no_change` and `stopped` still offer Mark as done: being
   settled hides a run from Active, it does not remove its controls.
5. **Retry is offered for `failed`, `waiting_human`, `no_change`, `needs_info`, `needs_spec`**,
   except a run awaiting a merge approval. The five states are what the client offers and what
   the server accepts (`RETRYABLE_STATES` plus `PARKED_BEFORE_WORK`). _Change:_ the server now
   refuses a retry of a run awaiting a merge approval (the board never offered it; the API and
   an agent could, and the retry ran the merge step to the same hold). `stopped` and `on_hold`
   stay not retryable (Release is how a held run goes back).
6. **"Awaiting a merge approval" is the server's definition**: `waiting_human`, reason kind
   `high-risk`, and a head commit classified high (what `approveMerge` requires). _As built:_
   `approveMerge` already required `risk.level === 'high'`, the same as the client's check, so
   this changes nothing; the check now lives once, in `isFactoryRunAwaitingApproval`. A run held
   for high risk whose risk record is not high offers a retry, as before.
7. **The server refuses a control the run does not offer**, with one message per control, before
   the compare-and-set (which stays, against a race). Today each control is refused only by its
   CAS, with messages that differ by path.
8. **Reasons keep their stored text.** No column, no migration: the reason kind is encoded into
   and decoded from `failure_reason` by one codec, and the text of each fixed reason is the one
   written today. Rejected: a new `failure_kind` column (cleaner, but needs a migration and a
   backfill that parses the same strings once anyway; can follow later behind the codec).
9. **Free text stays one kind, `message`.** The flow's error, the flow that could not load, the
   merge queue's own sentences (a culprit, a refused merge, a batch it could not test) and the
   closed pull request sentence are shown as written, as today. Only the closed pull request
   becomes a fixed kind (`pr-closed`), since it is one constant sentence.

## Context

See proposal.md for the motivation. The current shape:

- **States.** `FactoryRunState` is declared in `@funny/shared/contracts/factory` and again in
  `runs/factory-runs-model.ts`. The model also owns the queue and flow transition tables
  (`QUEUE_TRANSITIONS`, `FLOW_TRANSITIONS`, `STAGE_TRANSITIONS`) and the sets they use
  (`TERMINAL_STATES`, `PARKED_STATES`, `HELD_STATES`, `IN_FLIGHT_STATES`, `WAITING_STATES`,
  `UNMERGED_END_STATES`, `REOPENABLE_STATES`, `RETRYABLE_STATES`). The contract already holds
  `FACTORY_RUN_HOLDABLE_STATES` and `FACTORY_RUN_MARK_DONE_STATES`, with the server keeping a
  copy of the first.
- **Reasons.** `failureReason: string | null` on the run. Fixed reasons: `MERGE_HOLD_REASONS`
  (eight), `NO_CHANGE_REASON`, `NOT_PUSHED_REASON` (`engine/factory-action-provider/shared.ts`),
  `NEEDS_INFO_REASON` (`roles/factory-triage.ts`), `NO_VERDICT_REASON` (`roles/factory-review.ts`),
  the closed pull request (`runs/factory-runs-parked.ts`). Reasons with data, parsed back by the
  server: CI blocked by GitHub limits (`@funny/shared/ci-blocked-cause`, `CI_BLOCKED_REASON` and
  `Commit checked:`), a proof failed on a new head (`engine/factory-watcher-parked.ts`). Free:
  `failureReason(error)` and the flow load errors (`engine/factory-flow-runs-settle.ts`), the
  queue's sentences (`engine/factory-queue-port.ts`, `landing/factory-batch-leader-steps.ts`).
  `holdMerge` also turns the reason into a metric event (`merge_held_<reason>`).
- **Readers.** The client decides offered controls in `FactoryRunControls.tsx` and words reasons
  in `factoryRunReasonText`, `factoryRunReasonDetail` and `run-gates.ts`'s problem chips. The
  agent tools send `state` and a one-line `failureReason`. Every client read of a run comes from
  the tRPC `factory.runs` / `factory.activeRuns` procedures (`FactoryRun[]`).

## Goals / Non-Goals

**Goals:**

- One declaration of the states and their meaning; every set a reader uses is derived from it.
- A reason is a typed value from the writer to the words on screen.
- Which controls a run offers is decided once, on the server, from the stored run.

**Non-Goals:**

- The transition tables themselves (`QUEUE_TRANSITIONS`, `FLOW_TRANSITIONS`,
  `STAGE_TRANSITIONS`): they stay in the server model, built from the shared phase sets.
- Controls outside the run control: approve or reopen a spec, split a run, the lint cleanup
  waiver, take-over by follow-up. They read the state table but are not in the offered set.
- `waitReason` (already a typed `FactoryWaitReason`), the board's columns and the run state dot.
- Wording changes: every existing string keeps its text and key.

## Decisions

### D1. The state table lives in the contract

```ts
export const FACTORY_RUN_STATES = {
  requested: { phase: 'waiting', settled: false },
  queued: { phase: 'in-flight', settled: false },
  // … every state
  on_hold: { phase: 'held', settled: false },
  merged: { phase: 'ended', settled: true },
  failed: { phase: 'ended', settled: false },
} as const satisfies Record<FactoryRunState, FactoryRunStateInfo>;
```

`FactoryRunState` stays the declared union (its per-state comments are the documentation); the
`satisfies Record<FactoryRunState, …>` makes a new state without a row a type error. Derived and
exported by name: `factoryRunPhase(state)`, `isFactoryRunEnded` (server's `TERMINAL`),
`isFactoryRunSettled`, `factoryRunRunsNothing` (client's `ENDED_FACTORY_STATES`), and the state
lists per phase (`IN_FLIGHT_STATES`, `PARKED_STATES`, …) as readonly tuples for the server's
`inArray` queries and transition tables. The server model re-exports them under today's names,
so its call sites do not change in step 1.

Alternative: one boolean per question (`terminal`, `ended`, `settled`, `holdsSlot`). Rejected:
the questions overlap, and four booleans per state allow combinations that mean nothing (a
terminal state that holds a slot). A phase plus `settled` covers every set in use.

### D2. Reason kinds and one codec

```ts
export type FactoryRunReason =
  | { kind: FixedReasonKind } // no-review, review-failed, high-risk, …
  | { kind: 'ci-blocked'; commit: string; causes: CiBlockedCause[] }
  | { kind: 'proof-failed-on-head'; sha: string; finding: string | null }
  | { kind: 'message'; text: string };

export function encodeFactoryRunReason(reason: FactoryRunReason): string; // what is stored
export function decodeFactoryRunReason(text: string | null): FactoryRunReason | null;
```

`FixedReasonKind` covers: `no-review`, `review-failed`, `high-risk`, `history-rewritten`,
`merge-rounds-spent`, `stacked`, `merge-queue`, `base-moving`, `no-change`, `not-pushed`,
`needs-info`, `no-verdict`, `pr-closed`. A `Record<FixedReasonKind, string>` holds the stored
text (today's literals); `HIGH_RISK_HOLD` and `REVIEW_FAILED_HOLD` become entries of it and stay
exported as aliases. `ci-blocked` reuses the existing `ci-blocked-cause` formatter and parsers.
Unknown text parses to `message`, so a row written before or by an older server reads as today.

Writers pass a `FactoryRunReason`: `deps.record`/`UpdateRunInput` take `reason` and encode it
in the repository, the one place that writes the column. The metric event name is derived from
the kind's stored text, so it does not change.

A test round-trips every kind (`decode(encode(r))` equals `r`) and pins each fixed kind's text, so
a rename shows up as a failing test and a stored-row incompatibility, not a silent fallthrough.

Alternative: a JSON value in `failure_reason`. Rejected: old rows, SQL comparisons
(`eq(failureReason, HIGH_RISK_HOLD)`) and the agent's one-line text would all need adapting.

### D3. The server sends `reason` and `controls` in the run view

`FactoryRun` gains `reason: FactoryRunReason | null` and `controls: FactoryRunControl[]`, filled
where the server builds a `FactoryRunView` for the outside (the tRPC factory port, the agent
tools). `offeredControls(run, context)` is a pure function in the contract module (so the table
test needs no server), over the stored run and a context the caller supplies:
`{ replacement: FactoryRunReplacement | null }` for `close-replaced-pr`, which needs the issue's
newest run. The lists already hold every run of the factory and compute it in memory; a single
read asks for the issue's newest run.

`FactoryRunControl` = `retry | stop | mark-done | hold | release | close-replaced-pr |
approve-merge`. The agent tools send `controls` without `approve-merge` (only a member's browser
session approves; `AGENT_RUN_CONTROLS` becomes the contract list minus it).

`offeredControls` is about the run, not the caller: whether the caller has `steer` stays the
board's and the procedure's own check.

### D4. The run control checks the offer first

Each control in `engine/factory-run-control.ts` starts with `offeredControls(run, context)` and
refuses with `conflict` and the control's one message when it is not offered (Decision 7). The
existing compare-and-set and its refusal stay: they cover a run that changed between the read and
the write. `PARKED_BEFORE_WORK` stays as the choice between retriage and reopen, not as a gate.

### D5. The client words kinds through tables keyed by kind

`factoryRunReasonText(t, reason)` and `factoryRunReasonDetail(t, run)` become
`Record<FactoryRunReason['kind'], (t, reason, run) => string | null>` objects (or an exhaustive
`switch` ending in `satisfies never`), so a kind added to the contract without wording fails the
client typecheck. Kinds with no wording today (`stacked`, `merge-queue`, `no-change`,
`pr-closed`, `ci-blocked`, `proof-failed-on-head`) get one whose English text is what is shown
today, so nothing on screen changes. `isFactoryRunHeldForRisk`, `isFactoryRunUnsavedWork`,
`isFactoryRunNotPushed` and `isFactoryRunAwaitingMergeApproval` read `reason.kind` (and the
last reads `controls`). `FactoryRunControls.tsx` shows a button per offered control; its
`RETRYABLE` set and `canStopFactoryRun` go.

A guard keeps it so: `fitness:factory-run-vocabulary` (in `bun run lint`) fails on a
`failureReason` read in `packages/client/src` and on a `new Set<…FactoryRun…['state']>` outside
the contract. Alternative: rely on review. Rejected: the literals came back in four weeks before.

### D6. Two steps, two commits

1. **Table and kinds, no visible change.** Contract table, kinds and codec; the server model and
   writers use them; the client and the agent tools derive their current sets from the table
   by name (`runsNothing`, the client's old `SETTLED` and the agent's old `ENDED` expressed as
   explicit lists checked against the table) and decode `failureReason` with the codec. Every
   existing test passes untouched.
2. **Offered controls and typed reasons end to end.** `reason` and `controls` in the view, the
   run control's check, the client and the agent tools reading them, the decisions above applied,
   the old lists and the guard.

## Risks / Trade-offs

- [A free-text writer the inventory missed stores a sentence the codec reads as `message`] → it
  is shown as written, as today; the round-trip test lists every writer's kind, and the guard
  stops new client comparisons.
- [Older clients during a deploy read `failureReason` only] → it stays on the contract in step 2;
  removing it is a later change once no reader is left.
- [`controls` computed per run in a list adds a query for `close-replaced-pr`] → the list
  computes the issue's newest run from the runs it already holds; only the single-run read
  queries.
- [Refusing a retry of a high-risk hold breaks an agent or script that used it] → it re-ran the
  merge step to the same hold; the refusal message says to ask for the approval
  (`funny_factory_request_approval`).

## As built

- **Step 1** kept `UpdateRunInput.failureReason` a string: every fixed reason's text comes from
  `FACTORY_RUN_REASON_TEXT` at the writer (through the constants the server already had, e.g.
  `MERGE_HOLD_REASONS`, now built from it) and the parked proof failure from
  `encodeFactoryRunReason`. Typing the input field instead would have changed every provider fake
  and assertion; the codec's round-trip test and the pinned texts cover the same risk.
- **Offers** are added at the answer, not on `FactoryRunView` (`engine/factory-run-offers.ts`:
  `withRunOffers` / `withRunsOffers`), so internal code and its fakes keep the stored shape. A list
  judges `close-replaced-pr` against the runs of the same factory it holds; the owner-wide lists
  (`activeRuns`, `queueRuns`) hold fewer ended runs, so they may offer it less often than the
  board's project list. A control's answer and the agent tools read the factory's runs again.
- **Client wording**: kinds without wording of their own (`stacked`, `merge-queue`, `no-change`,
  `pr-closed`, `ci-blocked`, `proof-failed-on-head`, `message`, …) are shown as their stored text,
  as before, through the exhaustive `switch`; no new strings. `canCloseReplacedPr` is the server's
  offer and GitHub's `OPEN`.
- `FACTORY_RUN_UNMERGED_END_STATES` joined the contract (the server's `UNMERGED_END_STATES` and
  the proof card's list were the same three states). The three sets in `run-state-chip.ts` are
  layout choices and carry `factory-vocabulary-allow`.
- The runtime's `funny_factory_runs` text lists each run's `controls`.

## Migration Plan

No data migration: stored reasons keep their text. Step 1 is a refactor (revert freely). Step 2
changes the four decided behaviours; reverting it restores them and leaves the table and codec.
