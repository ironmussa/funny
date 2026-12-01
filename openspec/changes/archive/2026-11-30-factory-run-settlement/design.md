# Design

## Decisiones a confirmar

Taken without asking; confirm or change before `/opsx:apply`.

1. **The outcomes are derived, not stored.** No new run state: the names (`none`,
   `parked-by-step`, `dropped-unstarted`, `parked-at-step`, `failed`, `done`, `parked-ready`) are
   the answers of a pure function over the stored run and the flow's result. Storing them would
   need a migration, a `FLOW_TRANSITIONS` change and every reader of `state` (board, agent tools)
   to learn them, for a decision taken once at the end of a flow.
2. **Which outcomes.** The seven above, one per branch of today's `settle` / `settleFailed`
   (see D2). "Held by triage", "ended by a step" and "stopped" collapse into `none`: in all three
   the run is no longer in flight and settlement writes nothing.
3. **`traceRecorded` stays, reduced.** It keeps answering "did this write record an agent
   thread", which the admission tick needs (`agentStarted`) while the flow runs; that is about
   admission, not settlement. The `prOpen`, `parked`, `held` and `ended` flags go; so does
   `trace.held = true` in `holdForPaths`.
4. **The step stays in memory.** `trace.step` (the node the flow last entered) is the flow's own
   position, kept by `onStateChange`. The stored `currentStep` is written with `void record(...)`
   and may lag the end of the flow, so it is not read back.
5. **A run that cannot be read at the end writes nothing.** If reading the stored row fails, the
   end is logged as an error and nothing is written; the run stays in its stored state, and a
   restart resumes it like any run left in flight. The alternative (fall back to the trace) would
   keep the second copy alive for the rare case.
6. **Who started the agents.** "No agent ran" becomes `stored.threadIds.length === 0` (plus
   `wasReopened`, as today). Thread ids are written by `record` like the rest, so the stored row
   has them.

7. **How often a refused write happens is not measured.** The spec's first scenario is the case
   the stored read fixes by construction; I have not found a run in the logs where it happened.
   Step 2 is worth doing for the rule (one copy of the state), not for a reported bug.

## Context

See proposal.md. Today:

- `factory-flow-runs.ts` builds `FlowTrace` from `job.run` (`threadIds`, `prUrl`), then
  `record()` calls `traceRecorded(trace, input)` after `updateInFlight`, whatever it returned.
- `settle(job, outcome, trace, error)` and `settleFailed` branch on the flags.
- `holdForPaths` (`factory-flow-runs-provider.ts`) sets `trace.held = true` after a
  successful `runs.holdForPaths`.
- `FLOW_TRANSITIONS` already refuses writes from a state that does not lead to them, which is
  where the trace and the row diverge: the row keeps its state, the flag is set anyway.

## Goals / Non-Goals

**Goals:**

- One decision of how a flow run ends, pure, tested as a table.
- Settlement reads the run as stored, not a copy built from patches.

**Non-Goals:**

- Changing what each outcome writes or who is notified.
- The steps' own state writes (triage, merge holds, `no_change`): they stay where they are.
- New run states, or showing the outcome on the board.

## Decisions

### D1. `settlementOf` is a pure function over facts

`engine/factory-run-settlement.ts` (new file next to `-settle.ts`):

```ts
interface SettleFacts {
  result: 'completed' | 'failed' | 'cancelled';
  state: FactoryRunState; // the run's state
  hasIssue: boolean;
  prOpen: boolean;
  agentsRan: boolean; // threads recorded, or reopened by a retry
}
type Settlement =
  | { kind: 'none' }
  | { kind: 'parked-by-step' } // a step parked it, then the flow failed: note the step, notify
  | { kind: 'dropped-unstarted' }
  | { kind: 'parked-at-step' } // failed with its pull request open
  | { kind: 'failed' }
  | { kind: 'done' } // no issue, no pull request, flow completed
  | { kind: 'parked-ready' }; // completed: waits for the member
```

`settle` maps each kind to today's writes (`updateInFlight`, `park`, `dropUnstarted`,
`noticeWaiting`) and logs the end with the kind.

### D2. The table (today's behaviour)

| result    | run (facts)                                                 | outcome             |
| --------- | ----------------------------------------------------------- | ------------------- |
| cancelled | any                                                         | `none`              |
| failed    | held by triage (`needs_info`, `needs_spec`, held for paths) | `none`              |
| failed    | ended by a step (`no_change`, `done`)                       | `none`              |
| failed    | no agent ran, not reopened                                  | `dropped-unstarted` |
| failed    | parked by a step (`waiting_human`)                          | `parked-by-step`    |
| failed    | pull request open                                           | `parked-at-step`    |
| failed    | otherwise                                                   | `failed`            |
| completed | no issue, no pull request                                   | `done`              |
| completed | otherwise                                                   | `parked-ready`      |

In step 1 the facts' `state` is synthesised from the trace's flags (held → `needs_info`, ended
→ `no_change`, parked → `waiting_human`, else the job's state), so the table reproduces
today's branches exactly.

Stored states outside flight that today's code never meets at settlement (`stopped`, `merged`,
`failed`, `on_hold`, `requested`) answer `none` in step 2: the run left flight through another
writer, which owns its end. `completed` on such a run is `none` too (today `park` tries
`waiting_human`, which `FLOW_TRANSITIONS` refuses for them anyway, except from `waiting_human`).

### D3. Step 2: facts from the stored run

After `runPipeline`, `settle` reads `deps.runs.get(runId)` once and builds the facts from it
(`state`, `prUrl !== null`, `threadIds.length > 0 || wasReopened(job)`). `FlowTrace` keeps
`step` only; `traceRecorded` returns whether `input.threadIds` was recorded and touches nothing
else. A completed flow on a run still in flight or parked by a step keeps today's
`parked-ready`.

### D4. Tests replace, not layer

- `factory-run-settlement.test.ts`: the table, one row per line of D2, plus step 2's rows for
  `stopped`, `merged` and `on_hold`.
- Watcher tests that assert how a run ends stay: they are the wiring. New wiring test for step
  2: a triage hold whose write was refused does not leave the run unsettled (it ends `failed`
  or `parked-at-step` by its stored state, not `none`).

### D5. Two steps

1. Extract `settlementOf` and its table; `settle` builds the facts from the trace. Existing tests
   pass untouched.
2. Build the facts from the stored run; remove the flags.

## Risks / Trade-offs

- [The read at the end adds one query per flow] → one indexed read by id, against minutes of
  agent work.
- [A write still in flight when the flow ends is missed] → every `record` the flow awaits is
  done before `runPipeline` returns; only `currentStep` is written with `void`, and it is not a
  fact of the table (decision 4).
- [Unreadable row at the end leaves the run in flight] → logged as an error; resumed on
  restart (decision 5).

## Migration Plan

None. Step 1 and step 2 are separate commits; reverting step 2 restores the trace's flags.
