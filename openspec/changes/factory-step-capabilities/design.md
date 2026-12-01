# Design

## Decisiones a confirmar

I made these without asking. Each one is argued under Decisions.

1. **Six capabilities, not four** (D2). The request named four: the run record, threads, the pull
   request and gates. Two more have a clear group of members: the run's **issue** (text, comments,
   labels, split: 9 members of today's bag, none about a pull request) and **coordination** with
   the factory's other runs (paths, review slots, merge queue, stacking: 13 members). Putting
   them under "record" or "pull request" would rebuild a wide bag under another name.
2. **A step module takes the capabilities it uses, not just one** (D3). The merge step needs the
   pull request, the gates, the record and the queue. Forcing one capability per step would mean
   either capabilities that wrap other capabilities or steps split along lines the flow does not
   have. Each module's factory declares its subset (`Pick<StepCapabilities, 'record' | 'threads'>`),
   and the measurement counts what each one can reach.
3. **Step 1 migrates triage and review (`roles.ts`)** (D6). It is the widest reader (29 of 66
   members), the most changed step file after `shared.ts` (10 commits), and the one where the
   role runner, already on master, becomes a capability (`threads.role(...)`). Its tests
   (`factory-roles-provider.test.ts`, `factory-triage.test.ts`: 3,007 lines) are the most
   detailed record of provider behaviour, so they are the strongest proof that step 1 changes
   nothing. Smaller alternative: `head.ts` + `approvals.ts` (the risk class and the approval:
   17 members). I rejected it because it would not test the threads or issue capabilities.
4. **Admission is not used: it is not on master** (D8). `factory-admission-decision` has not been
   proposed. `PLAN.md` put it before this one ("removes the watcher's module-level state
   before 5"). This change stays on the provider side: it does not touch `FactoryWatcherDeps`,
   `factory-watcher-state.ts` or run control, which is admission's scope. The paths a run's triage
   reads (`busyPaths`, `holdForPaths`, `mergedPathsSince`, `exclusive`) become `coordination.paths`,
   built from the runs repository as today. When admission lands, it can supply their
   implementation without changing their shape.
5. **The run settlement is not a step capability** (D8). How a run ends is decided after the flow,
   from the stored run (`settlementOf`); no step calls it. Steps keep writing through the
   attempt's `record`, which already ignores writes once the run is terminal, and the merge queue
   keeps writing other runs through `updateInFlight`. The settlement is not touched.
6. **The merge gate stays a plain import** (D2). `landing/factory-merge-gate.ts` is a pure
   function, and injecting it would only add a member. The **gates** capability holds what the
   gate and the risk class read about this factory: sensitive paths, size limit, ignored paths,
   auto-merge, how far an approval follows, and whether a member marked the run as a lint
   cleanup. The issue's labels (for `require_test`) belong to `issue`.
7. **No optional members in any capability** (D4). A feature a host may lack (merge queue,
   continuation, split, proof, runner steps, closing an issue) is `T | null`, so a test fake
   says what it turns off. Where a call site today treats "absent" differently from "empty"
   (triage with no `busyPaths` skips the path hold; with `[]` it checks and finds nothing), the
   capability keeps the `null`. A compile-time check rejects a `?:` member.
8. **The pull request's URL moves into the pull request capability in step 2** (D5). Today it is
   `ActionCore.state.prUrl`, written by `create_pr` and read by six files. In step 1 the
   capability reads the core's state; in step 2 it owns the value, and `ActionCore` keeps only
   the counters and the per-execution progress.
9. **Links that only forward a capability member are removed; links that carry state of this
   execution stay** (D5). `enterStage`, `retarget` and `base` become capability members.
   `classifyHead`, `carryChecks`, `integrationOf`, `publishVerdict` and the like stay as links:
   they are the provider's own logic, not the host's. The measurement counts links before and
   after.
10. **The role ports (`FactoryTriageDeps`, `FactoryReviewerDeps`) do not change** (D6). The roles
    step builds them from capabilities. Narrowing them is the roles' own refactor.
11. **`FactoryFlowRunsDeps` (19) does not change** (D7). The capabilities are built from it. Its
    16 optional members are the host's (the watcher passes all of them in production), and making
    them required would touch the watcher, which is admission's scope.
12. **The measurement is a committed script** (D9), `scripts/factory-step-width.ts`, not a
    fitness check. It prints the table below; the numbers go under "As built" after each step.
    The guard against regrowth is the compile-time check of decision 7, not a threshold.
13. **No spec delta** (`skip_specs: true`): nothing observable changes.

## Context

See proposal.md for the motivation and the measurements. The current shape:

```
watcher (FactoryWatcherDeps, 26) ──builds──▶ createFactoryFlowRuns(FactoryFlowRunsDeps, 19)
  createRunProvider(ctx, attempt)            factory-flow-runs-provider.ts, 580 lines
    ├─ issueDepsOf / splitDepsOf / approvalDepsOf / triageDepsOf / reviewDepsOf
    ├─ integrationDepsFor / continuationFor / proofFor
    └─▶ createFactoryActionProvider(FactoryActionProviderDeps, 66)
          createActionCore(deps) ─▶ ActionCore { deps, scope, state, count, pullRequest, reader }
          createStepThreads(core, links) createHeadChecks(core, links) createRunRoles(core, links)
          createProofGate(core, links)   createApprovalMoves(core, links)
          createMergeHolds(core, links)  createMergeStep(core, links)  createPullRequestStep(core, …)
```

Every `create*(core, …)` can read all of `core.deps`. Seven test files build the bag by spreading
a partial over defaults (`providerWith(over)`, `journaledProvider(over)`, …).

## Goals / Non-Goals

**Goals:**

- A step module reaches only the capabilities it names; nothing reaches all 66 members.
- No optional member in what the provider takes.
- The glue in `factory-flow-runs-provider.ts` replaced by one builder per capability.
- The same reads and writes, in the same order, as the same user. Every existing provider test
  passes unchanged in step 1 and with only its fixture changed in step 2.
- Measured width before and after.

**Non-Goals:**

- `FactoryWatcherDeps`, the watcher's module state, run control, admission.
- `FactoryFlowRunsDeps` and its host side.
- The role ports, the merge gate, the run settlement, the role runner.
- `MODULES` / `EXCEPTIONS` in `check-factory-modules.ts`: everything new is inside `engine`.
- Moving the provider's own logic (risk class, carry, merge rounds) out of `engine`.

## Decisions

### D1. Where the capabilities live

`engine/factory-step-capabilities/`: one file per capability (types and builder), `index.ts`
(the `StepCapabilities` type, `buildStepCapabilities`), `from-deps.ts` (the step-1 adapter,
deleted in step 2) and `testing.ts` (the fake, for tests only, as in `role-runner/testing.ts`).
It is inside `engine`, which already owns the runs repository, the GitHub port and the runner
jobs, so `MODULES` does not change. `module-size-limits.test.ts` adds the folder to `SPLIT_OUT`.

### D2. The six capabilities

Every member of today's bag goes to exactly one place. Sketch (final names in apply):

| Capability                  | Members                                                                                                                                                                                                                                                  | From today's bag                                                                                                                                                                                                                                                                                               |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `record`: the run's row     | `scope`, `stored` (the run as the attempt read it), `legacyReplay`, `current()`, `write(input)`, `enterStage(stage)`, `noteStepOptions(entry)`, `noteRoleThread(role, id)`, `approval { carry, noteGap, moved }`                                         | `scope`, `threadIds`, `prUrl`, `metrics`, `reviews`, `storedProof`, `triage`, `admittedAt`, `launchStartedAt`, `specValidation`, `legacyReplay`, `record`, `enterStage`, `recordStepOptions`, `recordRoleThread`, `mergeApproved`, `mergeApproval`, `carryMergeApproval`, `noteApprovalGap`, `onApprovalMoved` |
| `threads`: the run's agents | `launch`, `find`, `abandon`, `wait`, `continuation \| null`, `lastMessage`, `lastError`, `agentOptions()` (project defaults under the overrides read now), `removeUnchanged()`, `role(role)`: a `RoleRunner`, `steps \| null`, `proof \| null`           | `launch`, `findLaunched`, `abandon`, `waitThread`, `waitRoleThread`, `continuation`, `lastThreadMessage`, `lastAgentError`, `projectDefaults`, `stepOverrides`, `removeUnchangedWorktrees`, `findTriageThread`, `findReviewThread`, `releaseRoleWorkspace`, `steps`, `proof`                                   |
| `issue`: the run's issue    | `labels`, `text()`, `updatedAt()`, `comment(body)`, `close \| null`, `release()`, `dropLabel()`, `split \| null`                                                                                                                                         | `issueLabels`, `issueText`, `issueUpdatedAt`, `github.commentOnIssue`, `github.closeIssue`, `releaseIssue`, `dropLabel`, `split`                                                                                                                                                                               |
| `pullRequest`               | `ref()`, `found(url)`, `port` (the pull request operations), `find()`, `branchAhead()`, `retarget(base)`, `defaultBranch()`, `startBranch`                                                                                                               | `github.findPullRequest`, `github.pullRequests`, `github.branchAhead`, `retarget`, `defaultBranch`, `startBranch`, `ActionCore.state.prUrl`                                                                                                                                                                    |
| `gates`                     | `policy { sensitivePaths, maxLowRiskLines, sizeIgnoredPaths, autoMerge, approvalAdjustMaxLines }`, `lintCleanup()`                                                                                                                                       | `sensitivePaths`, `maxLowRiskLines`, `sizeIgnoredPaths`, `autoMerge`, `approvalAdjustMaxLines`, `lintCleanup`                                                                                                                                                                                                  |
| `coordination`              | `paths { busy \| null, mergedSince, hold \| null, exclusive }`, `otherPullRequests()`, `reviewSlot(holder, signal)`, `queue \| null`, `stacking { stackedOn, blockerState() }`, `registerEarly(early)`, `onChangeSize(lines)`, `spec { stage, start() }` | `busyPaths`, `mergedPathsSince`, `holdForPaths`, `exclusive`, `otherPullRequests`, `reviewSlot`, `queue`, `stackedOn`, `blockerState`, `registerEarly`, `onChangeSize`, `specStage`, `startSpec`                                                                                                               |

What the provider takes: `{ record, threads, issue, pullRequest, gates, coordination, flow:
{ integrate, integrates }, signal }`: 8 members, none optional, against 66 (56 optional) today.

`threads.role(role)` is the role runner (`createRoleRunner` over the runner adapter in
`engine/factory-role-threads.ts`), already bound to the role's adoption search, its wait (which
may report `idle`), its workspace release and the run's role-thread note. Today `roles.ts` builds
this adapter from eight bag members; it moves into the threads capability.

`stored` replaces ten snapshot members with the run view the attempt already holds
(`job.run`), so a new stored field reaches a step without a new member.

### D3. A step module names its capabilities

Each `create*` takes `(core, caps, links)` where `caps` is a `Pick` of `StepCapabilities`, e.g.
`createRunRoles(core, caps: Pick<StepCapabilities, 'record' | 'threads' | 'issue' |
'pullRequest' | 'coordination'>, links)`. `ActionCore` loses `deps` and `reader`; it keeps
`scope`, `state`, `count` and `threadIds`. Planned subsets:

| Step module                                    | Capabilities                                              |
| ---------------------------------------------- | --------------------------------------------------------- |
| `threads.ts` (`spawn_agent`, `run_command`)    | record, threads, pullRequest                              |
| `pr.ts` (`create_pr`)                          | record, threads, issue, pullRequest                       |
| `head.ts` (risk of the head, publishing)       | record, pullRequest, gates, coordination (`onChangeSize`) |
| `roles.ts` (`triage`, `review`)                | record, threads, issue, pullRequest, coordination         |
| `proof.ts` (`regression_proof`)                | record, threads (`proof`), issue (`labels`), pullRequest  |
| `approvals.ts`                                 | record, threads (`steps`), issue, pullRequest, gates      |
| `holds.ts`, `merge.ts` (`merge`)               | record, pullRequest, gates, coordination (`queue`)        |
| `factory-action-provider.ts` (ci, lane, early) | all; it builds the others                                 |

### D4. No optional members, checked at compile time

`factory-step-capabilities/index.ts` declares `type NoOptional<T> = { [K in keyof T]-?: {} extends
Pick<T, K> ? never : T[K] }` and asserts each capability and their nested groups against it. A
host that lacks a feature passes `null` (or an implementation that answers "none" where today's
call site falls back to one: `lastMessage` answers `null`, `exclusive` runs the work directly,
`mergedSince` answers `[]`). Each fallback is the one written at today's call site, listed in
`from-deps.ts` next to the member it replaces.

### D5. Links and per-execution state

`ActionCore.state.prUrl` moves into `pullRequest` in step 2 (`found(url)` writes it, `ref()`
reads it). Links that forward a host member disappear: `RoleLinks.enterStage` and
`MergeStepLinks.enterStage` become `record.enterStage`, and `PullRequestTarget.retarget` becomes
`pullRequest.retarget`. `stacking`, `lane`, `ci`, `classifyHead`, `carryChecks`, `integrationOf`,
`publishVerdict`, `publishCarriedStatus`, `worktreeBase` and `diffBase` stay links: they are built
inside the provider from capabilities plus this execution's state.

`enterStage`'s fallback for tests (write `reviewing` / `merging` when absent) moves into the fake;
production always passes `enterStage`.

### D6. Step 1: the adapter and the roles

`from-deps.ts` builds `StepCapabilities` from `FactoryActionProviderDeps` and the `ActionCore`
(for `prUrl`). `createFactoryActionProvider` calls it once and passes the result to
`createRunRoles`; the other modules keep `core.deps`. The roles module stops reading `core.deps`
and `core.reader`. It builds `FactoryTriageDeps` and `FactoryReviewerDeps` from the capabilities
with the same values, including the nulls (`busyPaths` absent → `undefined` to triage, as today).

Proof that nothing changed: no test file is edited in step 1, and the provider suites
(`factory-roles-provider`, `factory-triage`, `factory-action-provider`, `factory-journal-resume`,
`factory-step-options-provider`, `factory-commands`, `factory-integrate`) and the flow-runs and
watcher suites pass.

### D7. Step 2: the rest, the builder, the fake, the deletions

1. The other step modules take capabilities (through the adapter), one commit per group: threads
   and `pr.ts`; `head.ts`, `approvals.ts` and `proof.ts`; `holds.ts`, `merge.ts` and the
   provider file itself. Tests stay unedited.
2. `buildStepCapabilities(ctx, attempt)` builds them from `FlowRunsContext` and `RunAttempt`,
   replacing `createRunProvider`'s object and the eight glue functions. `splitDepsFor` (also used
   by `factory-flow-runs-split.ts`) becomes the issue builder's split. `scopeOf`, `blocksOthers`
   and `MergeOrder` stay in the flow runs. Every runner call in the builder is bound to
   `scope.userId`, the enabler (runner isolation); a builder test asserts it for `launch`,
   `followUp`, `proof`, `steps`, `stopThreads` and the cleanups.
3. `createFactoryActionProvider` takes `StepCapabilities` (+ `flow`, `signal`). `testing.ts`
   exports `fakeStepCapabilities(over)`, where `over` is per capability (`{ coordination: {
   queue } }`) and the defaults are today's `providerWith` defaults. The seven test files switch
   their fixture helper; test bodies change only where they pass a bag member.
4. `FactoryActionProviderDeps`, `from-deps.ts` and the glue functions are deleted. `shared.ts`
   keeps its constants and the types other modules import (`FactoryLaunchBody`,
   `StepAgentBody`, `FactoryContinuation`, …).

### D8. What is used from master, and what is not

| Change on master or not               | Used as                                                                                       |
| ------------------------------------- | --------------------------------------------------------------------------------------------- |
| merge gate (`landing/`)               | imported by `holds.ts` and the queue port as today; its inputs come from `gates` and `record` |
| role runner (`role-runner/`)          | `threads.role(role)`                                                                          |
| run settlement (`engine/…settlement`) | not a step capability; untouched                                                              |
| admission decision (not on master)    | not used; `coordination.paths` is the place it plugs into later                               |

### D9. How the width is measured

`scripts/factory-step-width.ts` (Bun, no TypeScript API: the repository's `typescript` is 7.x,
which ships no JS API) scans the source for:

- each bag and capability interface: members, optional members, callbacks (a brace-depth scan of
  the declaration, comments stripped);
- each step module: the members it can reach (the whole bag today; the sum of the capabilities in
  its `Pick` after) and the members it reads (`deps.x` / `caps.<capability>.x`);
- link interfaces: members;
- the glue: lines of `factory-flow-runs-provider.ts`, and co-change of the files under
  `factory-action-provider/` with the capability builders (from `git log`).

Before (`6fabd3a5a`, the branch's base when apply started; the proposal's counts were taken at
`e45ed11c8` with a scan that missed generic methods such as `exclusive?<T>()`, and master has added
`startBranch` since):

| Measure                                        | Before          |
| ---------------------------------------------- | --------------- |
| Provider entry: members / optional / callbacks | 68 / 58 / 38    |
| Members reachable from every step module       | 68              |
| Members read, widest module (`roles.ts`)       | 29              |
| Link interfaces / members                      | 8 / 25          |
| `factory-flow-runs-provider.ts` lines          | 582             |
| Glue functions in it                           | 8               |
| Test files building the bag                    | 7 (5,414 lines) |

Target after step 2: provider entry 8 / 0 / 0; no capability or nested group with an optional
member; no module reaching all capabilities except the provider file; no link that forwards a
host member; no glue function. The real numbers go under "As built".

**As built (step 1).** Measured with `bun scripts/factory-step-width.ts`. "Reachable" counts the
top-level members of the capabilities a module names (a nested group such as `record.approval`
counts as one); "Read" counts the distinct members it uses.

| Measure                                                                 |  Before |                                               Step 1 |
| ----------------------------------------------------------------------- | ------: | ---------------------------------------------------: |
| Capabilities: members (record, threads, issue, PR, gates, coordination) |       - |                                    8, 12, 8, 9, 2, 8 |
| Optional members in any capability or group                             |       - |                                                    0 |
| `roles.ts`: sees the bag                                                |     yes |                                                   no |
| `roles.ts`: reachable / read                                            | 68 / 29 |                                              45 / 17 |
| Other step modules: reachable                                           |      68 |                                                   68 |
| Link interfaces / members                                               |  8 / 25 |                 8 / 24 (`RoleLinks.enterStage` gone) |
| Test files edited                                                       |       - | 0 (one added, `module-size-limits` lists the folder) |

Deviations from the plan:

- `stored` is a `RunSnapshot` (the ten fields steps read), not the whole run view: the step-1
  adapter has no run view to give, and the snapshot names what a step may read.
- `approval` keeps both `approved(sha)` and `current()`: tests pass them apart today.
- The adapter keeps the turn count of every call it wraps (`orElse`: the bag's function as it is,
  or `Promise.resolve(fallback)`). With `async` wrappers, the early review of `wait_ci` launched
  a few microtasks later and two `factory-roles-provider` tests saw no launch yet.
- `ActionCore` gained `signal` (the roles read it from the core, no longer from the bag).

**As built (step 2).** Same script, on the branch's last commit.

| Measure                                                        | Before (`6fabd3a5a`) |                                 Step 2 |
| -------------------------------------------------------------- | -------------------: | -------------------------------------: |
| Provider entry: members / optional / callbacks                 |         68 / 58 / 38 |     8 / 0 / 0 (`FactoryProviderInput`) |
| Capabilities (record, threads, issue, PR, gates, coordination) |                    - |         8, 12, 8, 10, 2, 8; 0 optional |
| Step modules that see the bag                                  |             10 of 10 |                                      0 |
| Reachable from a step module (min / max)                       |              68 / 68 | 8 (`core.ts`) / 48 (the provider file) |
| `roles.ts`, `threads.ts`, `merge.ts`: reachable                |           68, 68, 68 |                             46, 30, 26 |
| Link interfaces / members                                      |               8 / 25 |                                 8 / 21 |
| `factory-flow-runs-provider.ts`: lines / glue functions        |              582 / 8 |                                108 / 0 |
| `shared.ts` lines                                              |                  582 |                                    366 |
| Provider test files: lines changed                             |                    - |          4 to 9 each (import and call) |

Lines: production code under `engine/` grew by about 480 (the capability types and the three
builders replace the glue and the bag, plus the doc comments every capability member carries).
The measure this change aimed at is width, not lines.

Deviations from the plan:

- **The tests keep a flat host (D7, item 3).** `testing.ts` is the step-1 adapter, moved out of
  production: `StepTestHost` is the old bag's shape, test-only, and `testProvider(host)` builds
  the provider from it. The seven provider test files change only their import and the call
  (`testProvider` for `createFactoryActionProvider`), so every test in them still runs as it was
  written. Per-capability overrides (`{ gates: { policy: { autoMerge: 'all' } } }`) would have
  meant about 400 edits across 5,400 lines, each making its test longer to read. The bag no longer
  constrains production: adding a member means the capability, its builder, and the test host's
  mapping in `testing.ts`.
- **Three builder files, not one per capability** (D1): `build.ts` (record, threads, gates and the
  entry), `build-github.ts` (issue, pull request, and `splitDepsFor`, which the split of a too-large
  issue also uses) and `build-coordination.ts`. The capability files hold only types.
- **`createFactoryActionProvider` keeps its name** and takes `FactoryProviderInput` (the module-size
  test and the docs know it by that name).
- **`ActionCore` holds `flow`** (`integrate`, `integrates`) beside `signal`: the provider's input
  carries them, and `holds.ts` reads whether the flow integrates.
- **`pullRequest.comment(body)`** was added: the approval-move comment goes on the pull request,
  not on the issue.
- **Builder test, no host-wide test of runner isolation beyond it**: `factory-step-capabilities-
  build.test.ts` checks that `launch`, both follow-ups, the proof, the steps, `stopThreads`, and
  both cleanups are called for the enabler.

## Risks / Trade-offs

- [A fallback in `from-deps.ts` differs from the one at the call site it replaces] → the fallbacks
  are listed per member, and step 1 and the first part of step 2 change no test.
- [`stored` exposes the whole run view to every step that takes `record`] → it is read-only and
  was already in `job.run`; it replaces ten members that were copies of its fields. A step that
  needs the value as it is now uses `current()`, as `mergeApproved` does today.
- [Merge conflicts with the admission change] → the overlap is `factory-flow-runs-provider.ts`
  (`triageDepsOf`'s path reads) and `factory-stacking.ts`. Whichever lands second rebases; the
  `coordination.paths` shape does not depend on admission.
- [Seven test files change in step 2] → the change is to their fixture helper; a test that passes
  a bag member maps it to one capability member (D2 table).
- [More files] → six small builders replace eight glue functions in one 580-line file; the
  module-size test covers the folder.

## Migration Plan

No data migration. Step 1 is one commit. Step 2 is one commit per group of step modules, then one
for the builder, the fake and the deletions. Reverting the last one restores the bag and the glue
while keeping the step modules on capabilities (through the adapter).

## Open Questions

- Should `FactoryFlowRunsDeps` lose its optional members once admission has made the watcher's
  dependencies explicit? Left to after both changes.
- Should the role ports (`FactoryTriageDeps` 26, `FactoryReviewerDeps` 30) take the issue and
  coordination capabilities directly? Out of scope here (decision 10).
