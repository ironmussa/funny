# Design

## Decisiones a confirmar

Taken without asking; each one is argued under Decisions.

1. **The runner adapter lives in `engine`, not in `role-runner`** (D2). `role-runner` defines the
   port and holds the fake; `engine/factory-role-threads.ts` implements the port with the waits,
   follow-ups, cleanups and launches `engine` already owns. Putting the adapter in `role-runner`
   would make it import `engine`, and a new cycle would replace the one removed.
2. **The result parser moves from `roles/` into `role-runner/`** (D4). `lastJsonBlock`,
   `parseRoleResult`, `readRoleResult`, the re-emit prompt and `READ_ONLY_SHELL_RULE` are the
   runner's: "answers a validated result" is its job. The schemas stay in
   `@funny/shared/contracts/factory`, and a role's own refinements (the reviewer's "the `sha` is
   the commit you were asked to review", the spec checklist) stay in the role and are passed in
   the request.
3. **Three ways to run, not one** (D3): `run` (adopt or launch, wait, read: triage and review,
   inside a flow step), `start` + `poll` (the sentinel, across watcher ticks) and `start` +
   `read` (the spec writer, read when its turn ends). Forcing the sentinel and the spec writer to
   wait inside one call would change when they are read.
4. **Differences between the roles are kept as request options, not unified** (D5): the
   sentinel is not asked to re-emit, triage does not relaunch an adopted thread that gave no
   answer while review does, review stops its thread when the run stops and triage does not,
   triage never adopts the thread of a superseded answer. Unifying them would change behaviour;
   they are listed under Open Questions.
5. **Titles stay byte-identical**, including the sentinel's 8-character red commit and the
   200-character cut (D6). A test pins each role's title.
6. **The four non-lifecycle imports move out of `engine` in step 2** (D7): `IntegrationScope`
   to `roles` (review owns what it judges), `FactoryRunControlError` to `runs`, `NotifyOutcome`
   written out as `Promise<number | void>` in the role ports (its value is never read), and
   `FactoryLaunchBody` / `IssueRunScope` replaced by the role runner's own `RoleLaunchBody` and
   `RoleScope`, which `engine`'s types satisfy structurally.
7. **The `roles ↔ engine` exception is deleted, not narrowed** (D8). Measured: after step 2,
   `roles` imports `engine` in 0 statements. `engine` keeps importing `roles` (it runs them), so
   `engine` lists `roles`, `roles` stops listing `engine`, `EXCEPTIONS` is empty, and `engine`'s
   18 direct imports of `roles` files go through `roles/index.ts`.
8. **`factory-spec-host.ts` moves to `engine`** and becomes the spec writer's runner adapter
   (D2): every one of its imports is `engine` plumbing.
9. **No spec delta** (`skip_specs: true`): no observable behaviour changes.

## Context

See proposal.md (Why) for the lifecycle repeated in the four roles and the import measurement.
How each role uses a thread today:

| Role        | Started from                        | Adopts by title                          | Waits                                        | Reads result                  | Re-emit | Frees checkout                    |
| ----------- | ----------------------------------- | ---------------------------------------- | -------------------------------------------- | ----------------------------- | ------- | --------------------------------- |
| triage      | `triage` step (action provider)     | newest since admission, not superseded's | `roleThreadWait` in the step                 | `readRoleResult`              | yes     | after acting on a valid answer    |
| review      | `review` step, or early at CI start | newest since admission, per head commit  | `roleThreadWait`, inside a review slot       | `readRoleResult` + sha refine | yes     | after storing a valid verdict     |
| spec writer | `startSpecWriter` (run parks)       | newest since the run parked              | none: `onFactorySpecTurn` on each turn's end | `readRoleResult`, own re-emit | yes     | when the run leaves `needs_spec`  |
| sentinel    | watcher tick (`superviseBase`)      | no: thread id stored on the incident     | none: next tick reads the thread's status    | `parseRoleResult` only        | no      | `retire` after the answer is read |

Each role builds its launch body with `readOnlyRoleLaunch` (`roles/factory-review.ts`), except the
sentinel, which writes the same fields by hand. The read-only rules of `CLAUDE.md` (Read-only
threads) are enforced by the runner from `readOnly: true`; the issue's text goes as
`roleInputs`, never in the prompt.

## Goals / Non-Goals

**Goals:**

- One module owns a read-only role thread from launch to freed checkout, tested with a fake
  adapter and no database.
- A role's dependency bag holds only what the role itself decides with.
- A role thread's title is built and parsed in one place.
- `roles` stops importing `engine`; the declared exception is removed.

**Non-Goals:**

- Agent step threads (`[Factory <stepId>] `, `engine/factory-action-provider/threads.ts`), lane
  threads (`[Factory sync]`, `[Factory finish]`) and the flow setup thread: not read-only roles.
- Moving the role threads' identity from the title to a column: titles stay the identity (D6).
- The review slots, early review and the head-change loop: they stay in the reviewer.
- What each role decides from its answer (triage's park / split / close, the sentinel's revert,
  the spec's revisions).

## Decisions

### D1. A `role-runner` module, a leaf

`services/factory/role-runner/` with `MODULES` entry `{ imports: [], db: false, services: [] }`.
It may use `lib/` (logger, telemetry) and `@funny/shared`. Its index exports:

- `createRoleRunner(threads: RoleThreads): RoleRunner`;
- the port `RoleThreads` and the types `RoleRequest`, `RoleSubject`, `RoleScope`,
  `RoleLaunchBody`, `RoleAnswer`, `RolePoll`, `RoleThreadEnd`, `RoleWaitAfter`;
- `roleThreadTitle`, `roleThreadPrefix`, `roleOfThreadTitle` (D6);
- the result parser (D4).

`role-runner/testing.ts` holds the fake adapter (`createFakeRoleThreads`), imported by tests
only, the way `@funny/sandbox/testing` is.

Alternative: put it in `roles/`. Rejected: `engine` must reach the port types to implement the
adapter, and it would keep reaching into `roles` for them; a leaf module both import breaks the
cycle at its cause.

### D2. One port, two adapters; the runner adapter is built in `engine`

```ts
interface RoleThreads {
  launch(body: RoleLaunchBody): Promise<Result<{ threadId?: string }, { message: string }>>;
  /** The newest role thread titled with `prefix` since `since` (the runner skips `except`). */
  find(prefix: string, since: string): Promise<string | null>;
  wait(threadId: string, signal: AbortSignal, after?: RoleWaitAfter): Promise<RoleThreadEnd>;
  /** The stored status, or null when the thread no longer exists. */
  status(threadId: string): Promise<string | null>;
  finalMessage(threadId: string): Promise<string | null>;
  /** Absent: a role on these threads cannot be asked again. */
  followUp?: {
    send(threadId: string, text: string): Promise<Result<void, string>>;
    completedAt(threadId: string): Promise<string | null>;
  };
  abandon?(threadId: string): Promise<void>;
  /** Free the checkout of a role whose answer is stored (best effort). */
  release?(threadId: string): Promise<void>;
  /** Note the thread on the run as soon as it runs. */
  noted?(threadId: string): Promise<void>;
}
```

`RoleThreadEnd` and `RoleWaitAfter` are the role runner's own copies of the subset of
`ThreadOutcome` / `WaitAfter` it reads (`status`, `reason`, `output`); `engine`'s types satisfy
them structurally, so `engine` does not change its waits.

`engine/factory-role-threads.ts` builds the runner adapter for one place a role runs:

- for a run's triage and review: the run's `launch`, `findLaunchedThread(scope, prefix, since,
  true)`, `roleThreadWait(waitRoleThread ?? waitThread, abandon, scope)`, `lastThreadMessage`,
  the run's continuation follow-up, `stopThreads`, `cleanupRoleThread`, `recordRoleThread`;
- for the sentinel: `launchFor(d)` as the enabler, the thread's stored status, and a `release`
  that does what `retire` does today (`finishRoleThreadStage`, then `cleanupFactoryWorktrees`
  with `keepUnsaved`);
- for the spec writer: what `createSpecHost` wires today (it moves here).

Alternative: the runner adapter inside `role-runner`. Rejected: it needs `engine`'s waits,
follow-ups and cleanups, so `role-runner` would import `engine` while `engine` imports
`role-runner`.

### D3. Three ways to run a role

```ts
interface RoleRunner {
  /** Adopt or launch, wait, read; on an answer, `settle` it, then free the checkout. */
  run<S, T>(request: RoleRequest<S>, options: RunOptions<S, T>): Promise<RoleAnswer<T>>;
  /** Adopt (when `adoptSince` is given) or launch; the thread id, or why there is none. */
  start(request: RoleRequest<unknown>, adoptSince?: string): Promise<Result<string, string>>;
  /** Where a started thread is: running, missing, ended (not completed), or its read answer. */
  poll<S>(threadId: string, read: RoleRead<S>): Promise<RolePoll<z.output<S>>>;
  /** Read a completed thread's answer, with one re-emit request when the read allows it. */
  read<S>(threadId: string, read: RoleRead<S>): Promise<Result<z.output<S>, RoleResultError>>;
  /** Whether the runner is waiting for a re-emit turn on `threadId` (that turn is its own). */
  askingAgain(threadId: string): boolean;
  release(threadId: string): Promise<void>;
  abandon(threadId: string): Promise<void>;
}

type RoleAnswer<T> =
  | { kind: 'settled'; threadId: string; value: T }
  | { kind: 'no-answer'; threadId: string; reason: string; asked: boolean }
  | { kind: 'ended'; threadId: string; status: string; reason?: string }
  | { kind: 'not-started'; error: string }
  | { kind: 'stopped'; threadId?: string }
  | { kind: 'discarded'; threadId?: string };
```

`run` is what triage and review do today, in this order: `find` (skipping `except`), else
`launch`; `noted`; `wait`; on the signal: `abandon` when `abandonWhenStopped`, answer
`stopped`; `isCurrent()` false at any of the three checkpoints the reviewer has today: answer
`discarded`; a non-completed end: `ended` (or, for an adopted thread with
`relaunchAdoptedWithoutAnswer`, launch afresh once); `read`; an invalid result: `no-answer`; a
valid one: `settle(value, threadId)`, then `release`. The checkout is freed only after a valid
answer was acted on, which is when both roles free it today.

`poll` is the sentinel's `collect` without its decisions: `status` null → `missing`; terminal
and not completed → `ended`; completed → `read`; otherwise `running`. The sentinel keeps its
timeout (it is measured from the incident's opening, which only it knows).

`read` is the spec writer's `onFactorySpecTurn` read, and its `askingAgain` set moves into the
runner: a re-emit turn belongs to the runner, whatever role asked.

### D4. The result parser is the runner's

`roles/factory-role-results.ts` moves to `role-runner/role-results.ts` unchanged in behaviour.
A request carries `read: { schema, reemit: boolean, who: string }`; `who` names the role in
errors ("the reviewer", "the triage agent", "the spec writer"), as today. The reviewer passes
its refined schema (`sha`, checklist) built per commit.

### D5. Role differences are request options

| Option                         | triage                                       | review        | spec | sentinel |
| ------------------------------ | -------------------------------------------- | ------------- | ---- | -------- |
| `read.reemit`                  | yes                                          | yes           | yes  | **no**   |
| adopt (`adoptSince`, `except`) | yes, `except` the superseded answer's thread | yes           | yes  | no       |
| `relaunchAdoptedWithoutAnswer` | no                                           | yes           | n/a  | n/a      |
| `abandonWhenStopped`           | no                                           | yes           | n/a  | n/a      |
| `isCurrent`                    | —                                            | not discarded | n/a  | n/a      |

Every cell is today's behaviour. Unifying is a later decision (Open Questions).

### D6. Titles: one builder, one parser, byte-identical

```ts
type RoleSubject =
  | { role: 'triage'; issueNumber: number; issueTitle: string }
  | { role: 'review'; issueNumber: number; issueTitle: string; sha: string }
  | { role: 'spec'; issueNumber: number; issueTitle: string }
  | { role: 'sentinel'; baseBranch: string; redSha: string };
```

`roleThreadPrefix(subject)` answers `[Factory triage] #N `, `[Factory review] #N <sha[0..8]> `,
`[Factory spec] #N `; `roleThreadTitle(subject)` appends the issue title (or, for the sentinel,
`[Factory sentinel] <branch> <redSha[0..8]>`) and cuts at 200 characters. `roleOfThreadTitle`
parses a title back to its role, for the test fakes that dispatch on it today
(`factory-watcher.test.ts`, `factory-queue.test.ts`). A table test pins the four titles against
the literals of today, since adoption after an upgrade and the stored issue-title backfill
(`factory-run-issue-title-backfill-migration.test.ts`) depend on them.

Alternative: identify role threads by a new column (`threads.factory_role`). Rejected for this
change: a migration, and threads started before it would still need the title.

### D7. The launch body is built by the runner

`RoleRequest` carries `subject`, `scope: RoleScope` (`projectId`, `mode`, and `runId` / `repo`
for logs), `base` (`baseBranch`, `baseFromRemote`), `agent` (`provider`, `model`, `effort`),
`prompt` and `roleInputs`. The runner builds today's `readOnlyRoleLaunch` body:
`source: 'factory'`, `readOnly: true`, `permissionMode: 'plan'`, `disallowedTools`
(`REVIEWER_DISALLOWED_TOOLS`, which moves with it), and the issue's text only as `roleInputs`
(the role calls `issueInputs` from `github` and passes the result, as the spec writer does
today). No field of a request turns `readOnly` off: it is a literal in `RoleLaunchBody`.

The four imports that are not lifecycle move in step 2:

- `IntegrationScope` → `roles/factory-review.ts`, re-exported from `roles/index.ts`;
  `engine/factory-integrate.ts` imports it from there (`engine → roles` is the allowed
  direction).
- `FactoryRunControlError` → `runs/`, re-exported from `engine/factory-run-control.ts`.
- `NotifyOutcome` → the role ports declare `notify(...): Promise<number | void>` (the same
  type, written out; `Promise<unknown>` is refused by the anti-slop lint).
- `FactoryLaunchBody`, `FactoryThreadMode`, `IssueRunScope` → `RoleLaunchBody`, `RoleScope`.

### D8. `MODULES` after each step

Step 1: add `'role-runner': { imports: [], db: false, services: [] }`; add `role-runner` to
`roles.imports` and `engine.imports`. The exception stays (13 `roles → engine` statements left: the sentinel's
two and the moved parser's one are gone).

Step 2: remove `engine` from `roles.imports` and the `roles ↔ engine` entry of `EXCEPTIONS`;
`roles/index.ts` exports what `engine` imports (`createFactoryTriage`, `createFactoryReviewer`,
`createFactorySentinel`, `startSpecWriter`, `onFactorySpecTurn`, `setFactorySpecHost`,
`specMarkdown`, `createSpecControls`, `releaseSpecOf`, `busyPathsOf`, `issueChangedSince`,
`allAwaitApproval`, `overlappingIssues`, the split helpers, `reviewComment`, `reviewHeadline`,
`createFactoryIncidentsRepository`, `IntegrationScope` and the types `engine` names). The fitness
check then fails on any `engine` import of a `roles` file other than its index, and on any
`roles` import of `engine`.

| Measure                       | Today | After step 1 | After step 2 |
| ----------------------------- | ----- | ------------ | ------------ |
| `roles → engine` statements   | 16    | 13           | 0            |
| `engine → roles` direct files | 18    | 18           | 0 (index)    |
| Declared exceptions           | 1     | 1            | 0            |

## As built

Where the code differs from the decisions above:

- **`run` takes the subject and a request builder** (`run(subject, options)`, with
  `options.request()` called only when a thread must be launched), so a role reads what a launch
  needs (the base, the issue's text) only then, as before.
- **`checkpoint(at)` replaces `isCurrent`** (D3, D5). Triage and review check different things
  at different points (triage: a stopped run after the wait and after the read; review: a
  stopped run or an old head after the launch, after the wait and after the read), so the role
  answers `stopped`, `discarded` or null at each of `launched`, `ended`, `read`.
- **The run adapter of triage and review is built in `engine/factory-action-provider/roles.ts`**,
  from the provider's own deps (`launch`, `findTriageThread` / `findReviewThread`,
  `roleThreadWait`, `lastThreadMessage`, the continuation follow-up, `abandon`,
  `releaseRoleWorkspace`, `recordRoleThread`), not in `factory-role-threads.ts`: those deps are
  the provider's. Their tests (`factory-triage.test.ts`, `factory-roles-provider.test.ts`) go
  through the provider and pass with no change to their deps or assertions. One helper of
  `factory-roles-provider.test.ts` (`gates`) now keeps a `finish` called before the reviewer
  waits: the runner reaches the wait a few microtasks later, and the helper dropped such a
  `finish`.
- **`RoleThreads.status` is optional**: only `poll` (the sentinel) reads it.
- **The runner has `send`**, a plain follow-up, for the spec writer's revision request (a
  member's message, not a re-emit).
- **The spec host keeps `runs`, `target`, `issueText`, `notify` and `roles(owner, runId)`**,
  which builds a role runner on `specRoleThreads` (`engine/factory-role-threads.ts`).
  `factory-spec-host.ts` moved to `engine/`. `releaseSpecWorkspace` takes the factory as owner.
- **Types moved to `runs/`** (D7): `FactoryRunScope`, `IssueRunScope`, `FactoryThreadMode`
  (`runs/factory-run-scope.ts`), and `FactoryRunControlError` with the `KeptWorktree` it names
  (`runs/factory-run-control-error.ts`). The engine re-exports them where they were.
- **`NotifyOutcome`** is written out as `Promise<number | void>`.
- Measured after step 2: `roles → engine` 0 imports; `engine → roles` 13 files, all through
  `roles/index.ts`; `EXCEPTIONS` empty. `roles/` went from 3,631 to 3,293 lines (`factory-spec-host.ts` and the parser moved out); `role-runner/` is 809 lines with
  its fake, and the engine adapters 161.

## Risks / Trade-offs

- [A title changes by a character and a resumed run launches a second triage or review] → the
  title table test (D6) against today's literals; the role tests assert the launch body's title.
- [Step 1 changes the sentinel's launch body] → its existing test asserts the body; it must pass
  unchanged except for how the fake is built.
- [A fourth option is needed by a role and `RoleRequest` grows into the old dependency bag] → an
  option is added only for a difference that exists today (D5); a new difference needs a design.
- [The reviewer's discard checks move into `run` and a review of an old head is stored] →
  `isCurrent` is read at the same three points as today; the existing "discarded review" tests
  in `factory-roles-provider.test.ts` stay unchanged.
- [`engine` grows by the adapters] → they replace `factory-spec-host.ts` and the lifecycle
  wiring in `factory-action-provider/roles.ts` and `factory-watcher.ts`; net size is measured in
  the commit.

## Migration Plan

Two commits, each passing `bun run lint`, `bun run typecheck` and the server factory test
suites. No data or protocol change: a deploy mid-run adopts the role threads the previous
server started, because their titles do not change. Rollback is a revert.

## Open Questions

- Should the role differences of D5 be unified later (re-emit for the sentinel, abandoning
  triage's thread when its run stops, relaunching an adopted triage thread that gave no answer)?
  Each is a behaviour change with its own spec delta.
- An agent step whose id is a role name (`spawn_agent` with `thread: new` and `id: triage`) gets a title with a
  role's prefix (`[Factory triage] ...`) and could be adopted as that role's thread. With the
  prefixes in one place, `validateFlow` could refuse those ids; out of scope here.
