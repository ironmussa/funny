# Proposal

## Why

When a factory run's flow ends, the server decides how the run ends (parked for the member,
failed, done, dropped because no agent ever ran, or nothing to write) from a `FlowTrace` kept in
memory. `traceRecorded` fills it by reading every patch the steps pass to `record()`, whether or
not the write took effect. The run's stored row already holds the same facts (its state, its pull
request, its threads), so the trace is a second copy of a stored status, which
`docs/architecture/state-machines.md` rules out. The two copies can disagree: a refused write
(an illegal transition, or a run stopped meanwhile) still sets the flag, so settlement acts on a
state the run is not in. `holdForPaths` sets `trace.held` by hand in a third place.

The decision is also hard to test: `factory-flow-runs-settle.ts` has no direct test and is
reached only by booting the watcher.

## What Changes

- A pure decision, `settlementOf`, names how a flow run ends from the facts it is given:
  `none` (stopped, or the run already left flight), `parked-by-step`, `dropped-unstarted`,
  `parked-at-step`, `failed`, `done`, `parked-ready`. `settle` performs the named outcome
  (writes, notification, log). Step 1, no behaviour change: the facts still come from the trace.
- Step 2: the facts come from the run as stored when the flow ends, read once. The trace's
  `prOpen`, `parked`, `held` and `ended` flags and the hand-set `trace.held` are removed;
  `traceRecorded` keeps only telling the admission tick that an agent started.
- **Behaviour change (step 2):** a write that did not take effect no longer changes how the run
  ends. A run whose stored row cannot be read when its flow ends writes nothing and is logged.

## Capabilities

### New Capabilities

### Modified Capabilities

- `issue-factory`: how a flow run's end is decided (from the stored run).

## Impact

- Server: `services/factory/engine/factory-flow-runs.ts`, `factory-flow-runs-settle.ts`,
  `factory-flow-runs-support.ts` (`FlowTrace`, `traceRecorded`), `factory-flow-runs-provider.ts`
  (`holdForPaths`).
- Tests: a table test of `settlementOf`; the watcher tests of how a run ends stay as wiring tests.
- No database migration, no new run state, no client change.
