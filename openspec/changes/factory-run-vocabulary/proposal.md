# Proposal

## Why

What a factory run's state means, why it waits and which controls it offers are worked out
again in three places, held together by strings (architecture review 2026-11-30, candidate 2):

- **Client**: `lib/factory-run-labels.ts` (`ENDED_FACTORY_STATES`, which counts `on_hold` as
  ended; `SETTLED`; `MOVING`), `components/factory-board/run-gates.ts`, `run-state-chip.ts` and
  `components/thread/FactoryRunControls.tsx` (`RETRYABLE`, five states, minus a run awaiting a
  merge approval; stop offered when not in `ENDED_FACTORY_STATES`).
- **Server**: `runs/factory-runs-model.ts` (`TERMINAL_STATES`, `RETRYABLE_STATES`, which the
  retry widens with `PARKED_BEFORE_WORK` in `engine/factory-run-control.ts`, and a second
  declaration of the `FactoryRunState` union already in `@funny/shared/contracts/factory`).
- **Agent tools**: `engine/factory-agent-tools.ts` (`ENDED`, three states, decides which runs an
  agent sees as open).

The three disagree. `on_hold` is ended for the client, live for the server and the agent; `failed`
and `no_change` are ended for the server and open for the agent; the client's "Active" filter
hides `no_change` but shows `done`, the agent the reverse. The server accepts a stop of a run on
hold and a retry of a run held for high risk; the board offers neither.

`failureReason` is a free string. About fifteen fixed reasons are written as literals across the
server (`MERGE_HOLD_REASONS`, `NO_CHANGE_REASON`, `NOT_PUSHED_REASON`, `NEEDS_INFO_REASON`,
`NO_VERDICT_REASON`, the closed pull request sentence, the queue's own holds) next to free text
(the flow's error, a proof that failed on a new head, a CI run GitHub's limits blocked), and the
client compares them by literal in three `switch`es. A reason renamed on the server falls through
to the `default` and is shown raw, and nothing fails to compile. The `factory-merge-gate` change
started on this (`HIGH_RISK_HOLD`, `REVIEW_FAILED_HOLD`, `MergeGateHoldReason` in the contract).

## What Changes

**Step 1: one table, the same answers.**

- `@funny/shared/contracts/factory` owns the run states: the `FactoryRunState` union (declared
  once, the server's copy removed) and a table giving each state its **phase** (waiting, in
  flight, parked, held, ended) and whether it is **settled** (ended, and nobody needs to look).
  The sets the readers use today are derived from it by name.
- The contract owns the **reason kinds**: every fixed reason the server writes, the reasons that
  carry data (a CI run blocked on a commit, a proof failed on a new head), and one kind for the
  flow's own error text. One codec turns a reason into the stored text and back; the stored text
  of every reason stays byte-identical, so stored rows, SQL comparisons and metric event names do
  not change.
- The server, the client and the agent tools read the table and the kinds. What each shows does
  not change in this step.

**Step 2: the server decides, the client words it.**

- The server computes, from the stored run, the **controls it offers now** (`retry`, `stop`,
  `mark-done`, `hold`, `release`, `close-replaced-pr`, `approve-merge`) and its **reason** as a
  typed value, and sends both in every run view (board, run list, agent tools).
- The run control accepts a control only when the run offers it (the compare-and-set stays as
  the guard against a race), so the board, the API and an agent are refused for the same reason.
- The client shows the controls it is given and words each reason kind through a table keyed by
  kind: a kind without wording is a type error. It no longer compares `failureReason` or a state
  set to decide anything.
- Behaviour that changes where the readers disagree today (see design.md, "Decisiones a
  confirmar"):
  - a run on hold offers **Stop** besides Release;
  - a run held for high risk is **not retryable** through any path (it offers the approval);
  - "settled" is one set (`merged`, `done`, `no_change`, `stopped`): the board's Active filter
    also hides `done`, and an agent's list puts `no_change` with the ended runs;
  - "awaiting a merge approval" is the server's definition (held for high risk with a classified
    head), no longer also gated on the client by `risk.level === 'high'`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `issue-factory`: adds that the controls a run offers and its reason are decided by the server
  from the stored run, the same for the board, the API and the agent tools, and fixes the
  disagreeing cases (stop on hold, retry of a high-risk hold, which runs are settled).

## Impact

- `@funny/shared/contracts/factory`: the state table, the reason kinds and codec, the control
  names, and `reason` / `controls` on `FactoryRun`. `failureReason` stays on the contract while
  other readers move (removed from client use in step 2).
- Server `services/factory/`: `runs/factory-runs-model.ts` (union and sets from the contract),
  every writer of `failureReason` (through the codec), `engine/factory-run-control.ts` (offered
  controls checked first), `engine/factory-agent-tools.ts` (`ENDED` from the table, `reason` and
  `controls` in the summary), the tRPC factory port (fills the view).
- Client: `lib/factory-run-labels.ts`, `factory-board/run-gates.ts`, `run-state-chip.ts`,
  `thread/FactoryRunControls.tsx`, the locales (no new strings beyond the reason kinds that
  have no wording today).
- No database migration. No change to the runner, gRPC or Socket.IO.
