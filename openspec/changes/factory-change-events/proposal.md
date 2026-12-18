# Proposal: factory change events

## Why

The server-run factory changes runs, gates, findings and approval requests with no realtime
event, so every factory screen polls: the run list every 15 s, gates every 10 s and findings
every 15 s per open run, the queue and active runs every 15 s, approval requests every 45 s.
A day of Abbacchio telemetry (2026-12-18) shows about 1.4 GB of `factory.runs` answers (987 KB
each, 1 480 calls) and 8 700 `factory.approvalRequests` calls, and a member still waits up to a
poll interval to see a run move. Polling is a design consequence (nothing tells the browser that
something changed), so shortening intervals or shrinking answers (`factory.runsSince`) only
makes it smaller.

## What Changes

- Every write of a factory row the browser shows (a run's state, steps, wait, cost; a gate and
  its answer; a finding; an approval request) emits a **factory change notice**
  `{ userId, projectId, runId?, kind }`, after the write succeeded, from the module that wrote it.
- The server coalesces notices per user and project (one per ~250 ms) and relays them to the
  factory's owner as one realtime event, `factory:changed`, on the channel `factory:setup_updated`
  already uses. The event carries ids and kinds only, never run content.
- The client applies the event by invalidating the factory queries it names (run list, queue,
  active runs, gates, findings, approval requests of that project); only mounted readers refetch,
  and `factory.runsSince` keeps those refetches cheap.
- Factory polling stays as a fallback for missed events (a reconnect, another server process),
  at 60–120 s instead of 10–15 s.
- The run-wake phase (openspec `project-orchestrator-tools`, D7) may run for the factory named
  by a notice right away, so a subscribed thread is woken when its run ends instead of at the
  next 60 s watcher tick.

## Capabilities

### New Capabilities

- `factory-change-events`: which factory writes emit a change notice, how notices are coalesced
  and delivered to the factory owner's browser, what the event may carry, how the client applies
  it, and the polling fallback.

### Modified Capabilities

None.

## Impact

- **Server** (`packages/server/src/services/factory/`): the writers in `runs/`
  (`factory-runs*.ts`, `factory-run-findings.ts`, `factory-runs-approvals.ts`,
  `factory-run-cost.ts`), `gates/factory-gates.ts` and `engine/factory-approval-requests.ts`
  emit notices; a coalescing relay in `engine/` sends them with `relayToUser`
  (`services/browser-events.ts`). The module table (`scripts/fitness/check-factory-modules.ts`)
  decides where the notice type lives.
- **Shared**: a `factory:changed` browser event type and its payload.
- **Client**: a WS handler in `hooks/ws-event-dispatch.ts`; `data/factory/queries.ts` gains an
  invalidation by event and longer fallback intervals.
- **Depends on** the branch `funny/hicimos-varios-cambios-al-factory-quiero-QSD3Gd` (gates,
  findings, run wakes) landing first, and on `factory.runsSince`.
- **Several server processes**: `browserEvents` has no shared bus, so an event reaches only
  sockets on the process that made the write; the fallback poll bounds the delay for the others.
