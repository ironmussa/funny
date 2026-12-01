# Design

## Decisiones a confirmar

Taken without asking; each one is argued under Decisions.

1. **The decision is a new factory module, `admission/`, not a file in `engine/`** (D1). It is
   declared in `MODULES` with `db: false` and no server service, so the fitness check keeps it
   pure. It imports `runs` (types, `factoryRunBranch`) and `roles` (`busyPathsOf`,
   `overlappingIssues`, `allAwaitApproval`); `engine` imports it.
   `engine/factory-dependencies.ts`, `stackTarget`, `pathsHeld`, `delegatedWork` and
   `MAX_ATTEMPTS` move into it.
2. **The decision asks for the facts it lacks, and the watcher reads them** (D2). There is no
   snapshot read up front: that would read the issue and blockers of every queued run on each
   tick (today reading stops once the slots are full) and would store wait reasons for runs that
   are not looked at today. The decision answers `need` (one fact) or a verdict; the watcher
   reads the fact, adds it to the facts, and asks again. It asks in today's reading order.
3. **The decision plans one round; launch rounds stay in the watcher** (D3). Given the free
   slots, it returns the runs to start (at most that many) and the verdict of every run it looked
   at. A launch that fails gives its slot back, and the watcher asks for the next round with the
   rest of the queue, as today.
4. **Making a lane and finding a merge commit stay in the watcher, as fact readers** (D4). They
   write (a branch, a lane row, a CI warning, `mergeSha` on the blocker's run). The decision gets
   their result: the run's base, or the wait reason the lane gave; whether a merge is in a branch.
5. **Wait reasons are `FactoryWaitReason` from `@funny/shared/contracts/factory`** (D5).
   `factory-run-vocabulary` (archived 2026-11-30) made the vocabulary of run states, failure
   reasons and controls; it left the wait reason as it was, already a closed union of kinds. No new
   type is made. The factory-level blocker (the "regression proof not configured" text) is a
   separate output of the decision, not a wait reason.
6. **The labelled-queue sync is split the same way, without a need loop** (D6). A function
   decides which labelled runs leave the queue and which listed issues are candidates; the
   watcher reads each candidate's history lazily (as `isAdmissible` does today, stopping at the
   first disqualifying read), and `mayQueueAgain(history)` applies `MAX_ATTEMPTS`.
7. **The clock is an input** (D2): the approval hold's `now` comes in with the pass, instead of
   `Date.now()` inside admission.
8. **The watcher becomes an instance, with one process holder** (D7). `createFactoryWatcher(deps)`
   owns the state. `startFactoryWatcher` / `stopFactoryWatcher` keep their names and keep one
   private `current` instance; nothing else in the process reads a module-level `deps`, `runs`,
   `flows` or `proofs`.
9. **Run control takes a `FactoryEngine` argument; its production value is the process's
   engine, not threaded through `createServerApp`** (D8). `createFactoryRunControl({ runs,
   engine })`. The default `engine` is `processFactoryEngine`, an object that forwards to the
   current watcher and answers "not running" when there is none (the accessors' behaviour today).
   Passing it from `main.ts` through the app, tRPC context and data handlers would touch four
   composition roots for no gain in testability: tests already pass the argument.
10. **`engine/factory-stacking.ts` stays in `engine`** (D1). It is what a stacked run does while
    it runs (waits for its blocker, retargets its pull request), not whether it is admitted.
    Only `stackTarget`, the admission's choice to stack, moves.
11. **Which watcher tests move** (D9): those whose assertions are only whether a run started,
    its stored wait reason, its base branch or lane and its `stackedOn`, and whose setup needs no
    agent step after the start. A test that also checks a write (a branch made, a CI warning, a
    comment, a dropped run's log), a launch, a triage agent or the capacity race stays. A moved
    test is deleted from the watcher suite in the same commit, and the commit message lists the
    pairs.
12. **No spec delta** (`skip_specs: true`): nothing observable changes.

## Context

See proposal.md for the motivation. How admission works today (`admitWork`):

1. `syncLabelledQueue`: in automatic mode, list the labelled issues, drop labelled runs whose
   issue is no longer listed (only when the listing page is not full), and queue listed issues
   that are not on hold, not queued, and `isAdmissible` (no active run, none merged or ended with
   no change, fewer than `MAX_ATTEMPTS` failures). In manual mode, drop every labelled run.
2. Count free slots (`maxConcurrent - countActive`); stop at zero.
3. Read every run of the factory and the queue; build the pass (`admissionContext`: the latest
   run state per issue, delegated issues, queued issues, the approval hold, incidents, and three
   per-pass caches: blockers, merges contained in a branch, flow proof-readiness).
4. `admitQueue`: in rounds, walk the queue in order; for each run, `admitQueued`:
   - a run without an issue (a trigger run): its base (recorded, else the default branch), held
     by a base incident, else admitted;
   - the flow not proof-ready → factory blocked + `proof-not-configured`;
   - the issue unreadable → skipped; closed → the run is cancelled;
   - `baseFor` → the run's recorded base, or the lane its labels name (made the first time:
     branch, row, CI warning), or the factory's / the send's branch; or a lane wait reason;
   - held by a base incident (`base-incident`);
   - `blockedReason`: the blockers, those on another branch whose merge is not in the base
     (`blockersOnOtherBranch`, reading `mergeCommit` and `branchContains`), the cycle walk over
     queued blockers, then `waitReasonFor`;
   - `stackTarget` may turn a blocker wait into stacking; else `pathsHeld`;
   - the reason is stored when it changed; no reason → `admitAndStart` (compare-and-set
     `runs.admit`, which may answer `NO_FREE_SLOT` and end the pass; then the flow starts).
     A round ends when its launches started or failed; failed launches give their slot to the next
     round.

Run control (`createFactoryRunControl(runs)`) is built in four places (`main.ts`,
`trpc/ports/factory.ts`, `engine/factory-queue.ts`, `onFactoryThreadTerminal`) and reaches the
watcher's state through seven exported functions of `factory-watcher.ts`, which return `null` or
do nothing when the watcher is stopped.

## Goals / Non-Goals

**Goals:**

- Which run starts and why each other waits decided in one pure function, tested as tables.
- The same reads, in the same order, and the same writes as today.
- No module-level mutable state in the watcher's parts; run control testable with a fake engine.
- `factory-watcher.test.ts` keeps the wiring and the side effects, not the decision's cases.

**Non-Goals:**

- Changing any admission rule, wait reason or reading order.
- Reading the whole queue up front, or caching facts across passes.
- Splitting the rest of the watcher's tick (supervising bases, lanes sync, parked runs, resume).
- The run-time stacking (`factory-stacking.ts`) and the lane module's own rules (`resolveLane`).
- Threading the factory engine through the server's composition roots.

## Decisions

### D1. `admission/`: a pure factory module

```
services/factory/admission/
  index.ts
  factory-admission.ts          decideQueuedRun, planAdmissionRound, admissionPass
  factory-labelled-queue.ts     labelledQueueChanges, mayQueueAgain, MAX_ATTEMPTS
  factory-dependencies.ts       (moved from engine/) waitReasonFor, unfinishedBlockers, inCycle, sameWaitReason
  factory-admission-holds.ts    stackTarget, pathsHeld, delegatedWork (moved from engine/)
```

`MODULES` gains `admission: { imports: ['runs', 'roles'], db: false, services: [] }`, and
`engine` lists `admission`. `roles` is `db: true`, but admission only imports the three pure
path helpers through its index; the module's own files may not touch the database or a server
service, which is what the check enforces.

Alternative: `engine/factory-admission.ts`. Rejected: `engine` may read the database and every
service, so nothing would keep the decision pure, and the review's point is that the decision is
hidden in `engine`.

Alternative: move `busyPathsOf` and its siblings from `roles/factory-triage.ts` into
`admission/` so that `admission` imports no module that reads the database. Rejected for this
change: triage uses them too, and moving them is a separate cut.

### D2. A decision that asks for what it lacks

```ts
/** What one pass knows before reading anything: built from the runs of the factory. */
interface AdmissionPass {
  factory: Pick<WatchedFactory, 'id' | 'flowName' | 'dependencies'>;
  repo: string;
  runs: readonly FactoryRunView[]; // newest first, as `runs.list` answers
  latestRuns: LatestRunState;
  delegated: ReadonlySet<number>;
  queued: ReadonlySet<number>;
  approvalHold: { now: number } | null;
  incidents: ReadonlyMap<string, string>; // base branch → incident
}

/** What has been read this pass. Missing key: not read yet. */
interface AdmissionFacts {
  proofReady: ReadonlyMap<string, boolean>;               // flow name
  issues: ReadonlyMap<number, FactoryIssueDetail | 'unreadable'>;
  bases: ReadonlyMap<string, AdmissionBase | { wait: FactoryWaitReason }>; // run id
  ownBranch: string | null | undefined;                   // the default branch (undefined: not read)
  blockers: ReadonlyMap<number, IssueBlocker[] | null>;
  mergeIn: ReadonlyMap<string, boolean>;                  // `${runId}:${branch}`
}

type AdmissionNeed =
  | { fact: 'proof-ready'; flowName: string }
  | { fact: 'issue'; issue: number; runId: string }
  | { fact: 'base'; run: FactoryRunView; issue: FactoryIssueDetail } // the run and its open issue
  | { fact: 'own-branch' }
  | { fact: 'blockers'; issue: number }
  | { fact: 'merge-in'; run: FactoryRunView; branch: string };     // the blocker's merged run

type QueuedRunVerdict =
  | { kind: 'start'; base: AdmissionBase; stackedOn: FactoryStackedOn | null }
  | { kind: 'wait'; reason: FactoryWaitReason; factoryBlocked?: string }
  | { kind: 'drop' }      // its issue is closed
  | { kind: 'skip' };     // its issue cannot be read now: nothing is stored

decideQueuedRun(pass, run, facts): { need: AdmissionNeed } | QueuedRunVerdict
```

`admissionPass(factory, repo, runs, incidents, now)` is today's `admissionContext` without the
caches and the reader. The watcher's per-pass caches become `AdmissionFacts`, so a fact is read
once per pass, as now.

The decision asks in today's order: proof-ready, issue, base (or own branch for a trigger run),
incident, the candidate's blockers, each other-branch blocker's merge, then the blockers of
queued blockers for the cycle walk. Re-running the function from the start after each fact is
cheap (a queue holds at most a few dozen runs, and every fact is a map lookup), and it keeps the
function free of continuation state.

The verdict's wait reason is whatever is stored today, `null` included: `wait` carries a reason,
`start` means the stored reason is cleared. `factoryBlocked` carries the proof-not-configured
text the watcher passes to `reportBlocked`.

Alternative: read everything for the whole queue, then decide. Rejected: more GitHub calls per
tick (rate limits on a long queue) and wait reasons written for runs today's pass never reaches;
both are behaviour changes.

Alternative: pass reader callbacks into the decision. Rejected: the function would be async and
its tests would need fakes again, which is what the change removes.

### D3. One round at a time

```ts
planAdmissionRound(pass, queue, slots, facts):
  { verdicts: Array<{ run; verdict: QueuedRunVerdict }>; rest: FactoryRunView[]; need?: AdmissionNeed }
```

It walks `queue` in order, deciding each run, until `slots` runs start, the queue ends, or a run
needs a fact; `verdicts` are in queue order, `rest` is what it did not decide, and `need` is the
fact it needs to go on. A verdict already given does not change when more facts come in (each
run's decision reads only facts it already had), so the watcher acts on each verdict as soon as it
appears, before reading the next run's facts: it stores the wait reason when it changed
(`sameWaitReason`), cancels a dropped run, reports the factory blocker, and admits a `start` with
`runs.admit`, whose flow starts at once. `NO_FREE_SLOT` ends the pass. After the round's launches
settle, the watcher asks again with `rest` and the slots still free.

**As built.** The first version returned either a need or the whole round, and the watcher applied
the round after reading every fact in it. A run's flow then started after the next runs' facts
were read, and `factory-queue.test.ts` ("cancelling one waiting issue keeps the order of the
others") saw the launches in either order, about one run in five. Returning the verdicts with the
need restores the old interleaving, including a `NO_FREE_SLOT` stopping the reads.

### D4. Reads that write stay in the watcher

`baseFor` (with `ensureLaneForChoice`, `makeLaneBranch`, `laneBranchTaken`) answers the `base`
fact, and `mergeIsIn` / `readMergeCommit` answer `merge-in`; both stay in
`engine/factory-watcher-admission.ts`, unchanged. `openQueuedIssue` splits: the read answers the
`issue` fact, and cancelling a closed one becomes the watcher applying a `drop`.

### D5. Wait reasons stay the contract's `FactoryWaitReason`

`FactoryWaitReason` is a closed union in `@funny/shared/contracts/factory` with every kind
admission writes. `factory-run-vocabulary` did not move it, and the board decodes it already. The
decision uses it as is. The literals now built inside the reads (`lane-ambiguous`,
`lane-invalid`, `base-incident`, `proof-not-configured`, the paths kinds) are built in
`admission/`; the lane reasons made while creating a lane (`laneUnusable`) stay with the lane
reads, which return them as the `base` fact.

### D6. The labelled queue

```ts
labelledQueueChanges({ mode, listed, listedPageFull, waiting }):
  { drop: Array<{ run; reason }>; candidates: number[] }   // candidates in listing order
mayQueueAgain(history: { active: boolean; settled: boolean; failures: number }): boolean
```

`candidates` excludes on-hold and already-queued issues. The watcher reads each candidate's
history with today's short-circuit (an active run skips the two other reads) and passes it to
`mayQueueAgain`; an unreadable history skips the issue, as today. `enqueue` and `cancel` stay in
the watcher.

### D7. The watcher instance (step 2)

```ts
interface FactoryWatcherContext {
  deps: FactoryWatcherDeps;
  runs: FactoryRunsRepository;
  flows: FactoryFlowRuns;
  proofs: ProofService;
  reportBlocked(factoryId: string, reason: string | null): Promise<void>; // owns blockedReasons
}
createFactoryWatcher(deps): FactoryWatcher   // start(), stop(), engine: FactoryEngine, …
```

`factory-watcher-state.ts` keeps the `FactoryWatcherDeps` type and the helpers that already
take `d` (`launchFor`, `cleanupMergedFor`); `closeSupersededFor` and `reportBlocked` take the
context. `admitWork`, the parked-run reconciler (`factory-watcher-parked.ts`), and the other
parts take the context as their first argument; their `if (!deps || !runs) return` guards go,
since a context exists only while the watcher runs. `jobs`, `busy` and `reproving` move into the
instance. `startFactoryWatcher(deps)` stops the current instance, creates and starts a new one;
`stopFactoryWatcher()` stops it and clears `current`.

**As built.** The context also carries `stopped`, set by `stopFactoryWatcher`: a tick still
running used to find `deps` gone at its next guard and stop acting, and now finds `stopped` at
the same places (the tick's start, admission, starting a flow, resuming runs, parked runs).
Four memo caches stay at module level, as before, because they describe GitHub rather than the
watcher and lose nothing across a restart of it: `laneConflictFailures`, `baseHeads`,
`blockerHeads` (`factory-watcher.ts`) and `lastReruns` (`factory-watcher-parked.ts`), next to
`clearedRedCommits`. `current` is the one process-wide holder.

### D8. Run control's engine

```ts
interface FactoryEngine {
  github(): FactoryGithubPort | null;
  runnerPorts(): RunnerPorts | null;
  browserEvents(): BrowserEventsPort | undefined;
  stopFlow(runId: string): void;
  poke(factoryId: string): Promise<void>;
  splitParked(...): Promise<Result<...>>;
  checkTarget(factory: WatchedFactory): Promise<FactoryTarget | null>;
}
createFactoryRunControl({ runs = createFactoryRunsRepository(), engine = processFactoryEngine } = {})
```

The getters keep today's `null` answers when no watcher runs, so run control's behaviour with a
stopped watcher does not change. `releaseStoppedIssue` and `onFactoryThreadTerminal` take the
engine too, with the same default. `factory-queue.ts` passes its own `control` through, as now.
The seven exported accessor functions of `factory-watcher.ts` are deleted once nothing calls
them; `processFactoryEngine` is their one replacement.

**As built.** `createFactoryRunControl(runs, engine)` takes the engine as a second positional
argument (default `processFactoryEngine`), so its three callers that pass `runs` alone did not
change; `main.ts` needed no change. `releaseStoppedIssue(run, engine)` and
`onFactoryThreadTerminal(threadId, status, engine)` take it last with the same default. The
queue (`createFactoryQueue({ engine })`), the flow setup (`factory-flow-setup-live.ts`) and the
lanes port (`trpc/ports/factory-port-lanes.ts`) used the same accessors and now read
`processFactoryEngine` (or the queue's `engine`). The seven accessor exports are gone;
`factory-watcher.ts` exports `FactoryEngine` and `processFactoryEngine` instead.

### D9. The tests

`factory-admission.test.ts` builds a pass from plain run objects and fills `AdmissionFacts` by
hand. It covers, per verdict: each blocker kind (with `factory-dependencies.test.ts`'s cases kept
where they test `waitReasonFor` alone), a trigger run with and without an incident, a flow not
proof-ready, an unreadable and a closed issue, a lane wait, a base incident on one lane only, a
blocker on another branch whose merge is or is not in the base, stacking with `dependencies:
stack`, the paths overlap and the approval hold, a run with a pull request ignoring the paths,
slot limits in a round, and the order of needs for one run with every fact missing. The labelled
queue gets its own table (manual mode, page full, on-hold label, already queued,
`MAX_ATTEMPTS`).

Step 2 moves the watcher tests that meet the criterion in decision 11. Candidates, to be checked
one by one against it: `does not take an issue carrying the on-hold label`, `an issue that
failed MAX_ATTEMPTS times is not admitted again`, `admits at most maxConcurrent issues per
tick`, the lane label waits (`an issue with the labels of two lanes…`, `a lane label that names
no branch…`, `with the default prefixes…`, `a label changed after admission…`, `a finished
lane's label…`), the `a blocker on another branch` group, `an incident on feature/a holds
feature:a…`, and the proof-ready group (`admission needs a proof-ready flow`). The watcher suite
keeps one wiring test per verdict kind (start, wait, drop, skip), so it still proves the watcher
stores what the decision says.

### As built (step 1)

- `admission` imports `github`, `runs`, `roles` and `settings` (`FactoryIssueDetail` and
  `WatchedFactory` are types of those modules), not only `runs` and `roles`.
- The default branch is read at most once per pass (`ownBranchOf`), where it was read up to three
  times for one lane issue (`baseFor`, `blockedReason`, `admitAndStart`). It is the `own-branch`
  fact, and the base reader uses the same cached value.
- `mayQueueAgain` takes the failure count only: the watcher keeps `isAdmissible`'s short-circuit
  (an active or settled run stops the reads), and the decision applies `MAX_ATTEMPTS` to the
  count. Manual mode is its own function (`labelledRunsOutOfAutomaticMode`), since nothing is
  listed then.
- A `start` that `runs.admit` refuses (the run was cancelled or taken by another pass) ends its
  round with one start fewer; the next round offers the slot to the runs behind, where before the
  same round went on. Same runs, one round later.

### As built (D9, step 2)

Of the candidates, three met decision 11 and moved: "does not take an issue carrying the
on-hold label" (covered by the labelled-queue table), "merged into the factory's own branch: a
lane's issue waits for its next sync" and "a blocker still working in another lane is not stacked
on". The others stay, because each also checks what the watcher reads or writes beside the
decision: the slot count from the database (`admits at most maxConcurrent`), the failure count
(`MAX_ATTEMPTS`), the lane reads and writes (`resolveLane`, the branch and row made, the CI
warning), `merge_sha` read once, the flow file's proof rules and the factory blocker, and the
sentinel's incident. The `drop` wiring is in `factory-queue.test.ts` already; a `skip` wiring test
was added there (an unreadable issue stays queued, unchanged, and the next run starts).

## Risks / Trade-offs

- [The need order drifts from today's reading order] → a test pins the sequence of needs for a
  lane issue with a blocker on another branch, and the watcher suite, unchanged in step 1, still
  passes.
- [A decision re-run per fact is quadratic in a pass's facts] → a pass reads at most a few dozen
  facts; measured in the test of a full queue. If it ever matters, the round can remember the runs
  it already decided.
- [`admission` imports `roles`, a module that reads the database] → the module's own files stay
  pure under the check; moving the path helpers is noted as a later cut (D1).
- [`processFactoryEngine` is still a process-wide object] → it holds no state of its own and only
  forwards to the current watcher; run control's tests no longer need it.
