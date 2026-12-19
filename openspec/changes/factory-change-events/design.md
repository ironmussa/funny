# Design: factory change events

## Context

See proposal.md for why. Code references are to the branch
`funny/hicimos-varios-cambios-al-factory-quiero-QSD3Gd`, which this change builds on.

- **Writers.** The factory rows a board shows are written in three modules:
  - `runs/`: `factory-runs.ts`, `factory-runs-writes.ts`, `factory-runs-queue.ts`,
    `factory-runs-spec.ts`, `factory-run-cost.ts`, `factory-runs-approvals.ts`,
    `factory-run-findings.ts`. These are 18 compare-and-set updates of `factory_runs`, plus
    findings and approvals.
  - `gates/factory-gates.ts`: gates and their answers.
  - `engine/factory-approval-requests.ts`: approval requests.

  A writer knows the run and the factory, not the owner (`createFactoryRunsRepository`,
  `createFactoryGatesRepository` and `createFindingsRepository` take ids).

- **Module table** (`scripts/fitness/check-factory-modules.ts`, `MODULES`):
  - `runs` imports no module and may use the `browser-events` service, which
    `factory-thread-stage.ts` already uses for stage moves.
  - `gates` imports no module and uses no service.
  - `engine` imports most modules.
  - The table declares no exceptions, and adding one needs a design.
- **Realtime.** `relayToUser(userId, event)` (`services/browser-events.ts`) publishes to that
  user's sockets on the current process. There is no bus between server processes.
  `factory:setup_updated` is the precedent for a factory event, handled in
  `client/src/hooks/ws-event-dispatch.ts`.
- **Run wakes.** `engine/factory-run-wakes.ts` wakes subscribed threads from the watcher's
  `run wakes` phase, which runs every 60 s (`POLL_INTERVAL_MS`). Deliveries are claimed with a
  compare-and-set, so running the phase more often is safe across processes.
- **Client.** The polled queries are all in `client/src/data/factory/queries.ts`:
  - runs (15 s, `runsSince`), queue runs and active runs (15 s);
  - gates (10 s per run), findings (15 s per run);
  - approval requests (45 s);
  - queue lanes (3–15 s).

## Goals / Non-Goals

**Goals:**

- One place that turns a successful write into a delivered event. Writers only say what changed.
- Writers stay inside the module table: no new import from `gates` to `runs` or `engine`, and
  no exception.
- No content in the event. It carries ids and kinds, and the client reads through the existing
  authorized procedures.

**Non-Goals:**

- A bus between server processes (see Risks).
- Lanes (`queueLanes`): a lane's sync is advanced by the watcher and polled faster only while it
  is merging. It stays as it is.
- Pushing run content to the client. Invalidation plus `runsSince` is enough.

## Decisions

### D1. A `notices` factory module, the writers' only dependency

A new module `services/factory/notices/` (`imports: []`, `db: false`, `services: []`) exports:

- `noticeFactoryChange({ factoryId, runId?, kind })`, a synchronous call that never throws;
- `onFactoryChange(listener)`, which only `engine` subscribes to.

`runs`, `gates` and `engine` add `notices` to their imports in `MODULES`. This is a new module,
not an exception.

_Alternatives:_

- Inject a callback into each repository (`deps.onChanged`). It adds a parameter to every
  constructor and to every test that builds one, and a missed wiring stays silent.
- Let `gates` import `runs`. That needs a table change, and it would make gates depend on the
  run module for something that is not run logic.
- Emit from `engine` after calling the repository. Writes also happen in `runs/` code that
  `engine` does not wrap (cost, findings), so some would be missed.

### D2. Writers emit after the write's result, never before

A repository method that writes calls `noticeFactoryChange` in the success branch of its
`ResultAsync`, only when the write changed rows. For a compare-and-set, that means the row count
is checked. A failed write, or one that changed nothing, emits nothing, as the spec requires.
Each writing method is listed in one table-driven test, which runs it against the test database
with a recording listener (see tasks).

### D3. The relay in `engine`: coalesce, resolve the owner, relay

`engine/factory-change-relay.ts` subscribes once at startup. It keeps a map
`factoryId → { runIds, kinds, timer }`. The first notice of a factory starts a 250 ms timer.
When the timer fires, the relay:

1. resolves the factory's `userId` and `projectId` (factories table, with an in-process cache
   of a few minutes);
2. calls `relayToUser(userId, { type: 'factory:changed', data: { projectId, runIds, kinds } })`;
3. clears the entry.

A notice that arrives after the timer fired starts a new window, so nothing is dropped. `runIds`
is capped at 100 per event. Beyond that, the event says `runIds: null` and the client marks the
whole project stale.

_Alternative:_ resolving the owner in the writer means a lookup per write. Resolving it once per
window costs one cached read.

### D4. The event and the client's invalidation map

- Shared: `factory:changed` joins the browser event union, with
  `{ projectId: string; runIds: string[] | null; kinds: ('run' | 'gate' | 'finding' | 'approval')[] }`.
- Client: a handler `applyFactoryChanged` in `data/factory/` maps the event to query keys:
  - `run` invalidates the run list of the project, the queue runs and the active runs;
  - `gate`, `finding` and `approval` invalidate their own queries for the named runs (or the
    whole project when `runIds` is null), plus the run list.

  `invalidateQueries` refetches only queries with a mounted reader, which is what the spec needs.

- Fallback intervals become 90 s for runs, queue runs, active runs, gates and findings, and 90 s
  for approval requests. Reconnect already invalidates every query (`data/resync.ts`).

### D5. Run wakes on a notice

The relay's flush also calls the run-wake phase for that factory (`wakeSubscribedThreadsOf`),
debounced to at most once per factory per 5 s. The 60 s tick stays the backstop. Claims keep
delivery single across processes, so this changes when a wake happens, not its rules.

## Risks / Trade-offs

- [Several server processes: an event reaches only sockets on the writing process] → The
  fallback poll bounds the delay to 90 s. A shared bus (for example Postgres `LISTEN/NOTIFY`) is
  a later change and would need no change to writers or clients.
- [A new writer forgets the notice] → The table-driven test lists the writing methods, and a
  fitness rule fails on an `.update(`/`.insert(` of the shown tables in a file of `runs/`,
  `gates/` or `engine/factory-approval-requests.ts` that does not import `notices`.
- [An event storm from cost updates during a run] → The 250 ms coalescing per factory, plus
  `runsSince`, which answers "unchanged" when the list did not change.
- [The owner cache serves a stale owner after a factory changes hands] → The factory owner
  changes only when a factory is re-enabled by another member. A short cache TTL (5 min), and
  dropping the cache entry on the settings write, cover it.

## Migration Plan

- Server first: the event is additive, and an old client ignores an unknown event type.
- The client's longer intervals ship in the same change as its handler, so a client never polls
  slowly without the event.
- Rollback: revert the client change, which puts back the short intervals. The server's event is
  harmless without it.

## Open Questions

- How many server processes production runs. It decides how soon a shared bus is worth it, but
  not this design.
