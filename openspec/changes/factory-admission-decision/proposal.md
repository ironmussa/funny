# Proposal

## Why

Which queued factory run starts, and why each other one waits, can only be tested by starting the
watcher (architecture review 2026-11-30, candidate 7):

- **The decision is mixed into the reads.** `engine/factory-watcher-admission.ts` (833 lines,
  about 35 private functions) reads GitHub and the database and decides in the same functions:
  `admitQueued` reads the flow, the issue, the lane, the base branch and the blockers one after
  another, and builds each `FactoryWaitReason` between two reads. Only `delegatedWork`,
  `stackTarget` and `pathsHeld` can be called on their own. The pure blocker rule
  (`engine/factory-dependencies.ts`) is tested alone, but how admission combines it with the
  incident, the lane, the proof-ready flow, stacking and the paths overlap is not.
- **It reads module state.** `engine/factory-watcher-state.ts` exports `let deps`, `runs`, `flows`
  and `proofs`, set with `setWatcherState`. Admission and `factory-watcher-parked.ts` read them
  directly (`runs!.` and `deps!.` with non-null assertions), and the module-level maps
  `blockedReasons`, `jobs`, `busy` and `reproving` live beside them.
- **Run control reaches the same state through accessors.** `engine/factory-run-control.ts` calls
  `factoryGithubPort()`, `factoryRunnerPorts()`, `factoryBrowserEvents()`, `stopFactoryFlow()`,
  `pokeFactory()`, `splitParkedFactoryRun()` and `checkFactoryTarget()` from
  `factory-watcher.ts`, which answer from `deps` and `flows`. A run control test has to start a
  watcher to have a GitHub port.
- **So the tests go through the watcher.** `factory-watcher.test.ts` has 4435 lines, about 150
  tests, 56 watcher starts and a fake GitHub of about 190 lines. A test of "an issue with two lane
  labels waits with `lane-ambiguous`" starts a watcher, fakes a tick and reads the stored run.

## What Changes

**Step 1: the decision as a function, the watcher calling it. No behaviour change.**

- A new factory module, `admission/`, holds the decision. It takes as arguments the factory's
  settings, the queue, every run of the factory, the free slots, the open base incidents and what
  has been read so far (flow proof-readiness, issues and their labels, lanes, blockers, merges
  contained in a branch), and answers: the runs to start (with their base branch, lane and
  stacked-on run), the wait reason of every other run it looked at, the runs to drop (their issue
  closed), and the factory-level blocker. When it needs a fact that has not been read, it says
  which one, and the watcher reads it and asks again, so the watcher reads exactly what it reads
  today, in the same order.
- The labelled-queue sync gets the same split: which labelled runs leave the queue and which
  labelled issues may join it (on-hold label, manual mode, a full listing page, `MAX_ATTEMPTS`)
  is a function; the watcher lists, reads each candidate's history and writes.
- `engine/factory-dependencies.ts`, `stackTarget`, `pathsHeld`, `delegatedWork` and
  `MAX_ATTEMPTS` move into `admission/`.
- `engine/factory-watcher-admission.ts` keeps the reads and writes: listing the queue, counting
  slots, reading facts, making a lane's branch, storing wait reasons, admitting with the
  compare-and-set, starting flows in rounds.
- A new test suite, `factory-admission.test.ts`, tests the decision as tables, with no watcher,
  no database and no fake GitHub.

**Step 2: no module state; run control with explicit dependencies.**

- `createFactoryWatcher(deps)` returns a watcher instance that owns what `factory-watcher-state.ts`
  exports today (`deps`, `runs`, `flows`, `proofs`, `blockedReasons`) and the watcher's maps
  (`jobs`, `busy`, `reproving`). Admission, the parked-run reconciler, the lane agent, the role
  threads and the spec host take what they use as arguments. `setWatcherState` and the exported
  `let`s are deleted. `startFactoryWatcher` / `stopFactoryWatcher` keep their names and hold the
  process's one instance.
- `createFactoryRunControl` takes the engine it acts through (`FactoryEngine`: the GitHub port,
  the runner ports, the browser events, stopping a flow, poking a factory, splitting a parked run,
  checking a factory's target) as an argument, instead of calling seven accessors of
  `factory-watcher.ts`. Production passes the process's engine; tests pass a fake.
- The watcher tests that only check whether a run starts and why it waits move to
  `factory-admission.test.ts`; the watcher suite keeps the wiring and the side effects.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. This is a refactor: which runs start, the wait reason each other run stores, what the
factory reads from GitHub and in which order, and what run control does are unchanged
(`skip_specs: true`).

## Impact

- Server, `packages/server/src/services/factory/`: new `admission/` module (pure);
  `engine/factory-dependencies.ts` moves into it; `engine/factory-watcher-admission.ts` keeps
  the reads and writes only; `engine/factory-watcher-state.ts` loses its exported `let`s and
  `setWatcherState`; `engine/factory-watcher.ts`, `factory-watcher-parked.ts`,
  `factory-lane-agent.ts`, `factory-role-threads.ts`, `factory-spec-host.ts`,
  `factory-parent-close.ts` and `factory-run-control.ts` take their dependencies as arguments.
- `scripts/fitness/check-factory-modules.ts`: `admission` added to `MODULES` (no database, no
  server service); `engine` lists it.
- Callers of `createFactoryRunControl`: `hosts/bun/main.ts`, `trpc/ports/factory.ts`,
  `engine/factory-queue.ts`, `onFactoryThreadTerminal`.
- Tests: new `factory-admission.test.ts`; `factory-dependencies.test.ts` and the admission part
  of `factory-stacking.test.ts` follow the code; admission-only cases leave
  `factory-watcher.test.ts`; run control tests use a fake engine.
- Docs: `openwiki/architecture/issue-factory.md` and the factory modules paragraph of
  `CLAUDE.md` (the module list).
- No database, contract, client or runner change.
