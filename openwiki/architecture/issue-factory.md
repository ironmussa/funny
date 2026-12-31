# Issue factory (server-run)

The issue factory runs a workflow for each issue it takes, as the user who set it up (the
**enabler**): implement the issue, open a pull request, wait for CI, fix red CI, merge. The flow,
not a setting, decides how far a run goes. Issues come in two ways:

- **Sent from funny**: the member selects issues in the Issues tab and sends them with a flow.
  They wait in the factory's **queue** and start in the order they were sent.
- **By label**, only in **automatic** mode: the factory also takes the open issues carrying its
  label, after the queue. A **manual** factory (the default for a new one) takes only what is sent.

Specs: `openspec/specs/issue-factory/spec.md`. Changes: `openspec/changes/issue-factory`
(phases 1–5), the archived `factory-flow-execution`, and `factory-manual-queue` (queue, modes,
dependencies).

All code is in `packages/server/src/services/factory/`. The client part is the factory row in a
project's settings (`components/general-settings-project/ProjectFactorySetting.tsx`, the
configuration only; data in `data/factory/`) and the factory view (`/factory`,
`components/FactoryQueueView.tsx`: the runs, their controls, Clear queue / Stop all and the
integration figures), served over the `factory` tRPC group. See
[The factory view](#the-factory-view).

## Modules

The files under `packages/server/src/services/factory/` are grouped by responsibility
(openspec `factory-module-boundaries`). The file names in this document are basenames; each
lives in one of these folders:

| Module        | Responsibility                                                   |
| ------------- | ---------------------------------------------------------------- |
| `test-guard`  | What a pull request does to the tests, and its risk class        |
| `host`        | The two ports to the factory's host, and the records rules read  |
| `github`      | GitHub's adapter of the host's ports                             |
| `runs`        | The stored state of a run                                        |
| `runner-jobs` | Starting a job on the enabler's runner and reading its result    |
| `flow`        | Loading and validating a flow definition                         |
| `flow-setup`  | Guided flow setup                                                |
| `landing`     | Testing pull requests together and merging them as tested        |
| `proof`       | The regression proof of a pull request's head                    |
| `lanes`       | Integration lanes: store, sync, conflicts                        |
| `settings`    | A factory's settings, readiness and the member's lane operations |
| `role-runner` | Running a read-only role on a thread and reading its answer      |
| `roles`       | The agent roles: triage, review, sentinel, spec                  |
| `admission`   | Which queued run starts, and why each other one waits (pure)     |
| `engine`      | Moving a run through its flow, and the controls a person applies |

The rules reach the system that hosts the factory's issues and code only through the two ports
of `host` (openspec `factory-host-ports`, ADR 0003): `IssueTracker` (issues, labels, comments,
dependencies) and `CodeHost` (repository contents, branches, pull requests, CI, merge, lanes).
`host` imports no other module. `github` implements both ports with one object and turns each
failed GitHub call into a `HostCallError` with a closed kind (`github/factory-host-errors.ts`).
Only `engine` imports `github`, at `resolveFactoryHost` (`engine/factory-host.ts`). A member a
host may lack is `null`: `dependencies` (no blockers) and `pullRequests.queue` (no base requires
the host's merge queue). `fitness:factory-modules` also fails on a factory file outside `github`
that imports `@funny/core/github-app` or names a `Github…` identifier.

Code outside a module imports only its `index.ts`. The imports allowed between modules, and the
database and server services each may use, are the `MODULES` table of
`scripts/fitness/check-factory-modules.ts` (`fitness:factory-modules`, in `bun run lint`), which
also fails on a file at the folder's root. The table declares no exception: `engine` runs the
roles and imports `roles` through its index, and `roles` imports nothing of `engine` (a role
reaches its thread through `role-runner`, whose runner adapter `engine` builds:
`engine/factory-role-threads.ts`, and `engine/factory-spec-host.ts` for the spec writer).

`admission` reads neither the database nor GitHub (openspec `factory-admission-decision`).
`planAdmissionRound` walks the queue in order and answers, for one round, the runs that start
(their base branch, lane and the run they stack on, at most the free slots) and the verdict of
every other run it looked at: wait (with its `FactoryWaitReason`, and the factory's blocker when
its flow has no proof rules), drop (its issue closed) or skip (its issue unreadable). When it
needs a fact it has not been given (a flow's proof-readiness, an issue, a run's base or lane, the
default branch, an issue's blockers, whether a blocker's merge is in a branch), it answers that
need instead; `engine/factory-watcher-admission.ts` reads the fact and asks again, so the watcher
reads only what the decision needs, in its order, once per pass. The watcher keeps what writes:
making a lane's branch and row, storing a blocker's `merge_sha`, storing wait reasons, the
`runs.admit` compare-and-set and starting the flows, round after round. Which labelled issues
join or leave the queue is decided there too (`labelledQueueChanges`, `mayQueueAgain`).

The watcher holds no module state: `startFactoryWatcher` builds a `FactoryWatcherContext` (its
dependencies, runs repository, flows, proof service, polls, ticks in progress, last blocker
reasons and parked re-proofs), and admission, the parked-run reconciler and the tick take it as an
argument. Run control, the queue, the flow setup and the lanes port act through a
`FactoryEngine` (`createFactoryRunControl(runs, engine)`): GitHub port, runner ports, browser
events, stopping a flow, poking a factory, splitting a parked run and checking a target. Its
default, `processFactoryEngine`, forwards to the watcher running in this process and answers as
"not running" when there is none; a test passes its own.

**What a tick asks GitHub** (issue #777). The poll runs every 60 s whether or not anything
changed, so its reads are shared (`engine/factory-watcher-reads.ts`). A tick shares one reading of
the default branch's head (`createTickReads`): the parked runs' proof rules, the scorers, early
integration, the `.funny/factory.yaml` read and admission all use it. It lives for one tick of one
factory and is read as its enabler; the next tick asks again, also after a failure. The branch's
name comes from the adapter's 10-minute value, so a renamed default branch is seen that late. A
tick reads its issues in batches (`IssueTracker.getIssues`, one GraphQL query per 50 issues, as
`pullStates` does for pull requests): the runs waiting for information, the split issues with their
parts, the runs to resume, and the queued issues admission looks at. Each batch is read in the step
that acts on it. An issue missing from the answer is unknown, never closed or answered, and is
looked at again on the next tick. A new step that needs the head takes the tick's `TickReads`; one
that needs several issues calls `readIssuesNow`, never `getIssue` in a loop.

**Blockers named only in the text** (issue #798). The factory waits only for the tracker's
"blocked by" relation. When the `## Blocked by` section of a run's issue names issues that are
open, in the same repository and not in that relation, the run stores them
(`factory_runs.unlinked_blockers`: `named`, what the section names, and `unlinked`, what the notice
shows) and the run's detail panel lists them (`RunUnlinkedBlockers`), before and after admission.
It is **only a notice**: anyone may have written the text, so it never creates a relation, holds a
run or changes its order, and no gate reads it. `namedBlockers` (`admission/factory-named-blockers.ts`,
pure) finds the references: only in that section (level 2, up to the next heading of level 1 or 2),
not in code or HTML comments, at most 50 per issue. `engine/factory-unlinked-blockers.ts` runs after
the tick's admission has acted on every verdict. The text comes with the tick's batch read of the
queued issues (`getIssues` carries `body`), and the named issues are read in one more batch, only
for a run not looked at yet or whose section names other issues than before. A notice is therefore
as of that look: a named issue that closes later stays in it, and one linked later leaves it when
admission next reads the relation of the queued run. A named issue that cannot be read is left out;
when the batch or the relation cannot be read, nothing is claimed and the next tick tries again. A
tracker without dependencies (`dependencies: null`) gives no notice.

## Change events (openspec factory-change-events)

Every factory row write the browser shows (runs state, findings, gates, approval requests) emits a
synchronous **change notice** through `services/factory/notices/` (`noticeFactoryChange`), a module
with no imports and no database. The `notices` module is imported by `runs`, `gates` and `engine`;
it is the writers' only dependency for the event path.

`engine/factory-change-relay.ts` subscribes at watcher start, coalesces notices per factory within
a 250 ms window, resolves the factory's owner and project (a 5-minute in-process cache), and sends
`factory:changed { projectId, runIds | null, kinds }` through `relayToUser` — ids only, never
content (like `factory:setup_updated`). `runIds` is capped at 100 per event; beyond that
`runIds: null` and the client marks the whole project stale. On each flush the relay also runs the
run-wake phase for that factory (`wakeSubscribedThreadsOf`), debounced to once per 5 s. The 60 s
watcher tick stays as the backstop for wakes.

The client handles the event in `hooks/ws-event-dispatch.ts` → `applyFactoryChanged` in
`data/factory/queries.ts`, which maps `kinds` to query keys: `run` → run list, queue runs and
active runs; `gate`, `finding` and `approval` → their own queries for the named runs (or the whole
project when `runIds` is null) plus the run list; `settings` → the factory settings. The settings
show the last `.funny/factory.yaml` read (`engine/factory-definition-view.ts`): each read of them
asks GitHub again in the background, and a definition that changed is noticed with that kind. Only
the settings do this; what the factory acts on reads the definition itself. `invalidateQueries` refetches only queries with a
mounted reader. A run list read names the version it holds (`factory.runsSince`,
`@funny/shared/contracts/factory-runs-version`) and gets only the runs that changed since, while the
server process remembers that version for that reader; else the whole list. Fallback polling is 90 s; a reconnect already invalidates everything
(`data/resync.ts`). Lanes stay on their own poll (3–15 s while one is merging).

## Pieces

| File                                                        | Role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `factory-settings.ts`                                       | One row per (project, user): enabled (running / paused), `mode` (`manual` / `automatic`), label (automatic only), `flowName` (default `issue-to-merge`), `maxConcurrent`, `usageHoldPercent`, `blockedReason`, per-step agent overrides (`step_overrides`). Save needs `steer`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `factory-watcher.ts`                                        | One poll per factory (60 s; also paused factories with runs in flight). Per tick: re-check the enabler's `steer`, resolve runtime and repo, resume runs not driven in this process, then (automatic) queue the labelled issues that have no run as `requested` rows (`source = 'label'`, dropped again when the label goes or the factory turns manual) and fill free slots from the queue in order, starting the admitted runs together; blocked issues are skipped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `factory-queue.ts`                                          | Sending issues (checked live: running, target resolves, flow loads, each issue open and not a PR), the flows a send may pick, the send bar's blockers, Clear queue and Stop all.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `admission/factory-dependencies.ts`                         | Pure: whether an issue waits for its blockers (the tracker's "blocked by", read through `IssueTracker.dependencies`) and why.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `factory-flow.ts`                                           | Loads `.funny/workflows/<flowName>.yaml` from the repo's **default branch** at its head commit (contents API, App token), with its prompt files from the same commit, else the built-in; then refuses what the factory cannot apply (`factory-flow-validation.ts`, see Agent step options).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `factory-flow-runs.ts`                                      | Runs the compiled flow with `@funny/pipelines` and writes progress to `factory_runs`; decides how a run ends.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `factory-action-provider.ts`                                | The server `ActionProvider`: agent steps are threads; `create_pr` finds the agent's PR by branch; `wait_ci` / `merge` via `factory-ci-actions.ts`; `run_command` and `integrate` run on the runner (`factory-step-runner.ts`, `factory-integrate.ts`); approvals refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `factory-step-capabilities/`                                | What a flow step reaches of its run (openspec `factory-step-capabilities`): six capabilities built once per attempt, with no optional member: `record` (the run as the attempt read it, its writes, the member's merge approval), `threads` (launch, wait, follow-ups, the role runner per role, runner jobs), `issue`, `pullRequest`, `gates` (the factory's risk and merge settings; the merge gate itself is imported from `landing/`) and `coordination` (other runs' paths, review slots, merge queue, stacking). A step module takes the ones it uses (`Pick<StepCapabilities, …>`); none sees the others' inputs. `createFactoryActionProvider` takes the six plus the flow's settings and the stop signal (`FactoryProviderInput`, no optional member). The flow runs build them once per attempt (`build.ts`, `build-github.ts`, `build-coordination.ts`), every runner call for the enabler. Tests describe a flat host (`StepTestHost`) and build the provider with `testProvider` (`testing.ts`, tests only).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `services/thread-waits/`                                    | An agent step waits on the thread's persisted status, woken by `notifyTerminalStatusPersisted` and a 30 s DB poll; missing or > 24 h thread fails the step. A failed turn's reason is that turn's own stored `agent:result` error, else its `agent:error`, else a failed worktree setup (`dbReadFailure`), read again for 5 s because the runner stores the status first; without one the reason says that no cause was reported and to open the thread. A runner interruption (`interrupted`) is not an outcome: the run keeps its state and step and shows `runner-interrupted` ("waiting for the runner"), the factory resumes the thread on the owner's runner when the runner did not within `WAKE_GRACE_MS` (retried while it is offline), the 24 h counts from the latest (re)start, and only 3 interruptions in a row without an agent message fail the step (resume prompts counted from the thread's messages).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `factory-test-weakening.ts`, `factory-risk.ts`              | Pure, no agent: what a pull request does to tests and CI (removed or skipped tests, lowered coverage thresholds, edited workflows), and its risk class (`high` on any such finding, more changed lines than the factory's limit when its size gate is on (`sizeGateEnabled`, off by default; `maxLowRiskLines`, 400 by default), not counting tests, `*.md`, lockfiles, translations, stories, snapshots and the factory's `sizeIgnoredPaths`, or a sensitive path: `.github/**`, `.funny/**`, `.funny.json`, hooks, an agent's configuration and instructions (`.claude/**`, `CLAUDE.md`, `AGENTS.md`), package manager settings (`bunfig.toml`, `.npmrc`), migrations, `auth/`, plus the factory's own list, or a `package.json` whose install scripts change or could not be read). `wait_ci` runs both once per head commit and stores the class on the run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `factory-review.ts`                                         | The reviewer: one new read-only thread per head commit (`permissionMode: plan`, write tools denied, never the implementing thread), a server-built prompt (commit, pull request, issue URL, the server's findings), the validated verdict stored per commit in `factory_runs.review_verdicts`. No verdict after one re-emit request parks the run (`review gave no verdict`). Review threads are not in `threadIds`; `threadsOf` (`factory-runs.ts`) adds them for stop and cleanup. Once a verdict (or triage's answer) is stored, its thread's worktree and branch are removed at once (`releaseRoleWorkspace`, only when unchanged, reason `review-finished`), not at the run's end; the thread and its messages stay. A thread with no valid answer keeps its worktree until the run's own cleanup.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `factory-merge-lane.ts`                                     | What `merge` does after it holds the repository's lane (`merge:<repo>:<base>`, limit 1, applied to every merge node by `factory-flow.ts`): while the head is behind its base, GitHub's update-branch merges the base in and the checks are waited on again; a head made this way keeps the review of the commit it was made from when it is exactly a merge of it with the base. A conflict, or checks failing on the updated branch, ends `merge` with `outcome: sent_back` and feedback for the implementer (the merge loop goes back to `address`); any other failure fails the step and the run waits for a person.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `factory-parent-close.ts`                                   | An issue whose work went to other issues (its run ended `done` with `triage.splitInto` or `triage.existing`) stays open, and the issues it blocks wait on it as `blocker-in-progress`, never `blocker-failed` (`delegated` in `factory-dependencies.ts`). Each watcher pass reads those runs' parts; once every part is closed it comments on the issue, closes it as completed (a `factory.close_parent` activity) and records `triage.partsClosedAt`, so the run is not read again. An issue a person closed first is only marked; a part that cannot be read, or a close GitHub refuses, is read again next pass. The board shows such a run in Done (it holds none of its parts back; they are runs of their own), with its Split chip; only the issues it blocks wait, through `delegated`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `factory-triage.ts`                                         | Triage (the `triage` step, first in both built-ins): a read-only agent on its own thread answers `ready` with the run's contract (acceptance criteria, likely paths, risk hints; `factory_runs.triage`), or `needs_info` / `too_big`, for which the server posts one templated comment (five items of 300 characters, mentions and links removed) and parks the run in `needs_info` without a slot. With the factory's `tooBig: split` setting, a `too_big` answer instead opens each part as an issue (`splitPartIssue`: the part, the parent's description, the `SPLIT_MARKER`), queues them with the run's flow, comments the list on the parent, takes the factory's label off it and ends the run `done` (`triage.splitInto`); a part is never split again by itself, and nothing opened falls back to the comment. Without that setting a member can still split a parked `too_big` run from its card (**Split into N issues**, `factory.splitRun`, `split` in `factory-run-control.ts` → `splitParked` in `factory-flow-runs.ts`): the stored parts are opened the same way (`openSplitParts` / `announceSplit`, shared with triage), no agent runs, and the run moves `needs_info` → `done` by compare-and-set; parts an earlier attempt opened are not opened again. `already_done` (what the issue asks is already true of the code) and `not_actionable` (no change to the repository would fix it: a client's network, a service it does not configure) post the agent's evidence in the same template, close the issue (as completed / as not planned) and end the run `done`; an issue that cannot be closed parks the run in `needs_info`. No valid answer twice: the run goes on without a contract. A ready run whose likely paths overlap a run changing files (or one triaged `ready` and still `triaging`) goes back to the queue with `wait_reason` `paths-overlap`, keeping its contract; recording the contract and that check run one at a time per factory, so two triages that end together see each other. The hold stores the contract marked `heldForPaths` in the same write; when the run is admitted again and a run that changed those paths merged into its base meanwhile (`mergedPathsSince`), triage runs again on a new thread against the merged code, so a duplicate ends `already_done`. The mark is cleared once decided, and a `fromSpec` contract is never replaced. The watcher sends a `needs_info` run back to the queue when its issue's `updated_at` passed the triage time (`retriageAnswered`), as does Retry; the old answer is kept marked `superseded`. |
| `factory-sentinel.ts`, `factory-incidents.ts`               | The sentinel, run from each factory's tick (`superviseBase`): with a factory merge in the last 24 hours and the base branch red, it opens one incident per repository and base branch (`factory_incidents`, a compare-and-set insert), starts a read-only sentinel thread with the recent merges and the failing checks, and pauses the admissions of every factory on the repository (the reason is the factory's `blockedReason`; the settings carry the incident). The sentinel names a merge: the server opens a revert pull request and tells that run's enabler; anything else: every affected enabler is told. A revert is never merged by the factory. The incident closes when the base branch is green again, or by a member (`factory.closeIncident`, which holds for the commit it was closed on, `steer` and write access to the repository, since it is shared by every factory on it).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `factory-recheck.ts`, `factory-flaky-tests.ts`              | The re-check before an incident opens, and the issues of flaky tests. See [A red base branch is checked again first](#a-red-base-branch-is-checked-again-first)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `role-runner/`                                              | The role runner (openspec `factory-role-runner`): runs a read-only role on a thread and answers its validated result. It owns the role thread's lifecycle (adopt by title or launch the read-only body, wait, read the result with one re-emit request (`role-results.ts`, see Role results), free the checkout, stop a thread nobody will read) and its title (`role-identity.ts`). One port, `RoleThreads`, with the runner adapter in `engine/factory-role-threads.ts` and a fake in `role-runner/testing.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `factory-run-control.ts`, `factory-follow-ups.ts`           | Stop, retry, take-over.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `factory-thread-requests.ts`                                | Stop / follow-up to a run's threads, routed by the thread's path (`withRunnerFor` `request` target), waking a sleeping sandbox.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `thread-sandboxes/sandbox-server-launch.ts`                 | Starts a thread in the enabler's sandbox (the `thread-sandboxes` launcher, `source: 'factory'`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `factory-pull-requests.ts`, `factory-ci-actions.ts`         | CI verdict (green / red / conflict / timeout, `required_checks`) and merge only on green (checks still running are waited for, up to 15 minutes, then the merge is tried again), with the App token capped by the enabler (`accessCapToken`); a merge pinned to a SHA (`sha`) is direct, and enables auto-merge only when GitHub holds `funny/regression-proof` pinned to this App (`isCheckHeldByApp`); publishes the proof's check with a checks-only token (`issueCheckPublisher`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `factory-integrate.ts`, `runtime/services/factory-steps.ts` | Factory steps on the run's runner (`POST/GET/DELETE /api/threads/:id/factory-steps`), in the implementing thread's checkout, never on the server: a flow's `run_command` (10 min unless the step sets up to an hour, no `cwd`, output masked and kept to 64 KiB) and `integrate` (see step 4b). A step the runner lost is not started again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `runtime/services/regression-proof.ts`                      | The regression proof job on the enabler's runner (`POST/GET/DELETE /api/threads/:id/regression-proof`): head checkout twice, then base checkout, both temporary and prepared alike; verdict `pass` / `fail` (`failureKind` `test` / `environment`) / `skipped`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

## A run

**States and reasons** (openspec `factory-run-vocabulary`). The run states and what each means
are one table in `@funny/shared/contracts/factory-run-vocabulary.ts` (`FACTORY_RUN_STATES`): a
phase per state (`waiting`, `in-flight`, `parked`, `held`, `ended`) and whether it is `settled`
(ended without a failure). The server's sets (`TERMINAL_STATES`, `PARKED_STATES`,
`IN_FLIGHT_STATES`, … in `runs/factory-runs-model.ts`) and the client's are derived from it; do not
declare another list of states. Why a run stopped or waits is stored as text in `failure_reason`,
but every fixed reason's text comes from `FACTORY_RUN_REASON_TEXT` (`high risk`, `no review`,
`not pushed`, …), and `decodeFactoryRunReason` turns stored text back into a typed
`FactoryRunReason` (a fixed kind, a blocked CI verdict, a proof that failed on a new head, or the
server's own `message`). Add a fixed reason there, never as a literal at a writer: the stored texts
are pinned by a test, since rows, SQL comparisons and metric event names use them.

**What a run offers.** Every run the server sends (the board's lists, a control's answer, the
agent's tools) carries its decoded `reason` and its `controls`: `offeredFactoryRunControls`
decides them from the stored run (`engine/factory-run-offers.ts` adds them, judging
`close-replaced-pr` against the runs of the same factory in the answer). The run control
(`engine/factory-run-control.ts`) refuses a control the run does not offer, with that control's
one message (`FACTORY_RUN_CONTROL_REFUSALS`), before its compare-and-set. The client shows the
buttons it is given and words each reason kind in `lib/factory-run-labels.ts` (an exhaustive
`switch`: a new kind without wording does not compile); `fitness:factory-run-vocabulary` fails on
a `failureReason` read or a literal set of run states in `packages/client/src`. Settled runs
(`merged`, `done`, `no_change`, `stopped`) are what the board's Active filter hides and what an
agent's list shows among the recently ended; a run on hold offers Stop besides Release; a run held
for high risk offers the approval, never a retry.

0. **Queue** (sent issues): a send writes one `requested` row per accepted issue, with the chosen
   flow (`flow_name`) and a `queue_order`; issues sent together go oldest first. `requested` holds
   no slot and no flow drives it. A send is refused as a whole when the factory is paused or
   cannot work now (409, with the reason), and per issue when it is closed, a pull request,
   missing, or already in the factory.
1. **Admit**: in automatic mode each tick first records the open labelled issues that may run and
   have no run yet as `requested` rows (`source = 'label'`, behind the queue, oldest first), so
   the board's Queue shows everything that waits; one that lost its label (or every labelled one,
   once the factory is manual) leaves the queue. Then it fills `maxConcurrent − slot-holding
   runs` from the `requested` runs in queue order (compare-and-set `requested → queued`); the runs
   admitted in a round start together, and a launch that fails gives its slot to the next round.
   The tick's count is only a first guess: every write
   that puts a run in flight (admit, Retry, take-over) re-checks the cap in the
   same step (`withFreeSlot` in `factory-runs.ts`: serialized per factory in-process, and on
   Postgres in a transaction holding an advisory lock on the factory), so a Retry during the
   tick's GitHub reads cannot push the factory over `maxConcurrent` (#328). An issue whose blockers are unfinished is skipped,
   with its `wait_reason` recorded, and the next one is tried. A blocker is finished when its
   issue is closed or it has a merged run in this factory; an unreadable blocker list blocks for
   that tick. Only the tracker's own relation counts: blockers written in the issue's text hold
   nothing, and the run says so (see "Blockers named only in the text"). A partial unique index (migration 098) allows one non-terminal run per issue, so a
   queued issue cannot be sent or labelled into a second run.
   **Preparing** (openspec `worktree-setup-queue`): before its implement agent a worktree run
   moves to `preparing`, in flight but holding no slot (`slot` in `FACTORY_RUN_STATES`; slots are
   counted by it). The runner creates the thread with `holdAgent` + `requireSetup`; the run's
   reason says where its setup stands (its queue place from the runner's setup status, or
   "worktree ready, waiting for a free slot"). Once ready it takes a slot
   (`takeSlotFromPreparing`, a compare-and-set under `withFreeSlot`) and the step's prompt starts
   the agent as the thread's first message. A setup that failed fails the run with its reason. A
   tick admits `maxConcurrent − slot-holding − ready preparing` runs, and none while slot-holding
   plus preparing runs reach `2 × maxConcurrent`. The server turns it on (`prepareWorktrees`);
   without the runner's setup status (tests) the agent starts at once. Since installs, tests and
   typechecks go through the runner's queues, `maxConcurrent` can be raised in steps while
   watching load and setup failures. Stopped and on-hold runs whose pull request a person merged
   later have their worktrees removed by the parked sweep, keeping unsaved work.
2. **Agent steps**: the first is a new thread in a worktree on the enabler's runner (via
   `startThreadOnRunner`, so an unattended agent never works in their own checkout), or in their
   sandbox when they turned **Factory in sandbox** on (`project_sandbox_settings.factory_sandbox`,
   chosen apart from where their own new threads run; `defaultResolveRuntime`). Every later agent step (e.g. a CI fix)
   **continues that thread** with a follow-up message, so the agent keeps its context. When the
   agent cannot resume that session (0 turns, e.g. the agent's account changed), the runner
   clears the session and replays the message once with the thread's history in its prompt
   (`agent:resume-lost`, `AgentLifecycleManager.restartWithRecoveredContext`). Only when that
   replay fails too does the thread end with `Session resume failed (0 turns)`; the step then
   sends the message once more (`resendAfterLostSession`). The agent
   commits, pushes the run's branch (`factory/issue-<n>-<runId8>`) and opens the PR; the server has no
   checkout. A worktree thread is created on that branch (the launch passes `branch`), so the
   thread, its worktree and the PR share one branch. A new branch starts from the remote's copy
   of the repository's DEFAULT branch, fetched first (the launch passes `baseBranch` and
   `baseFromRemote`; `createWorktree`'s `fromRemote`), so the PR holds the agent's commits only:
   not the branch the enabler's checkout is on, nor their unpushed commits. A default branch that
   cannot be read fails the step. A factory may name another branch to merge into
   (**Settings > project > Factory > Merge into**, `factory_settings.base_branch`, migration 132):
   the GitHub side reads it for the enabler (`factoryBaseBranchOf`, passed to
   `createFactoryRepoReads`), so `defaultBranch()` answers it and every user of the base
   (worktree start, `branchAhead`, `integrate`, stacking's retarget, the merge lane, the sentinel)
   follows. The base is decided once per run, when it is admitted, and recorded on it
   (`factory_runs.base_branch`, migration 137; `ownBranchOf` in `factory-watcher-admission.ts`,
   written inside `runs.admit`, and only the first time). A send without a lane may also name a branch to
   START from that is not the one it merges into (`route.startBranch`, read with `startBranchOf`;
   the prompts' `{{start_branch}}`): the worktree starts there, the pull request still targets the
   base, and it carries whatever the start branch has and the base lacks, which the send dialog
   says. A stacked run starts on its blocker's branch either way, and a lane's run ignores it. The run's steps read it through
   `runReaderOf(scope)`, whose reader carries `baseBranch`, and `readerBaseBranch` prefers it over
   the factory's setting: a later change of **Merge into**, a retry or a restart does not move a
   run to another branch. A read with no run (the queue's flow checks, the sentinel) still gets
   the factory's setting, and a run from before migration 137 has none recorded and follows the
   setting. Flows and prompts are still read from the repository's default branch. `create_pr`
   retargets a pull request the agent opened against another branch (`retargetIfMisdirected`),
   and stops the run when it cannot. It also makes sure the pull request closes the run's issue
   (`closeIssueOnMerge`): the agent writes `Closes #N` from the prompt, and when the body has no
   closing reference to the issue (`withClosingReference`, `host/closing-reference.ts`; a bare
   mention, another issue or a line inside code does not count) the step appends one and keeps the
   rest. A body GitHub does not let it read or edit is logged and never stops the run. If the branch exists already (a retried
   run), the worktree checks it out and the agent goes on from the earlier attempt
   (`worktreeBranchName`, `createWorktree`'s `reuseExistingBranch`); only when another worktree
   still holds it does the runner fall back to a name from the title. The factory sends
   `requireBranch`, so for its threads that fallback is a 409 naming the worktree that holds the
   branch ("The agent could not start: …"), never a thread on another branch. A retry first frees the
   branch (`freeRunBranchForRetry`, reason `factory-retried`): it removes the worktrees of the
   threads it replaces and of any idle thread still on the run's branch, keeping the branch itself,
   and only when nothing would be lost (`remove-unchanged`). A worktree it cannot remove (unsaved
   work, runner offline) refuses the retry with its path, instead of starting a run every step of
   which would be refused. A kept first thread must be on the run's branch, else the retry starts a
   new agent. Each follow-up step sends
   `expectedBranch` (the run's branch): the runner refuses it with 409 while the thread's
   worktree is on another branch (`checkExpectedBranch`), so a worktree someone switched never
   gets the next fix, and the run parks with that reason.
3. **Regression proof** (the `regression_proof` step, between `create_pr` and `wait_ci` in the
   built-ins): the server starts a proof job on the run's thread and polls it
   (`factory-thread-requests.ts`). The changed test files must pass twice on the head and fail by
   an assertion or by a missing new module on the merge-base (the test files could not load,
   every module the output reports as missing is a file the pull request adds and the base does
   not have, and the output reports no other load error:
   `runtime/services/regression-proof-missing-module.ts`); a timeout or any other load error is
   inconclusive, and its finding names a missing module it could read. `Regression proof failed` (the agent can fix it) is retried
   with the implementer, `Regression proof unavailable` is not. A runner that is offline when the
   proof starts, starts again or is polled is waited for (`PROOF_OFFLINE_GRACE_MS`, 3 minutes);
   past that the run is parked with `proof-runner-offline`, which frees the merge lane, and a retry
   proves it again. When the implementer's turn leaves
   the pull request at the failed commit, that commit is not proved again (`sameAsFailed`,
   `engine/factory-action-provider/proof.ts`): the step ends with `Regression proof not run again`,
   the verdict and the agent's last message, a text no `should_retry` matches
   (`proof/factory-proof-stop.ts`). The failed proof is kept in memory for one execution of the
   run, so a member's retry proves the commit again, as do a changed kind of change and changed
   exempt labels. A run parked by a failed proof gets the member's choices added to its reason when
   it settles (`withProofChoices`), never in the step's error, which the fixing agent reads.
   `isProofReason` says which stored reasons are the proof's, behind the step's prefix or not; a
   corrected kind of change sends such a run back to its proof. The proof is stored in
   `factory_runs.regression_proof`. What is proved depends on the **kind of change** (openspec
   `factory-change-kinds`): `behavior` (the above, the default), `tests` (the changed tests pass 5
   times on the head) or `cleanup` (twice on the head, or `skipped` and allowed with no changed
   test). Triage names it (`changeKind` of the contract) or a member does
   (`factory.setChangeKind`, `steer`, audited, `factory_runs.change_kind`, refused while the run
   merges); `runChangeKind` decides whose word counts. It holds only when the flow's
   `change_kinds` lists it and the pull request's files agree: `proofPlanOf`
   (`test-guard/factory-change-kind.ts`) decides for each head, and a kind that does not hold is
   `behavior` with the refusal in the finding. The stored proof keeps its `kind` and is reused only
   for that kind; a runner that answers no `mode` ran the strict proof. A `behavior` change of
   test and support files alone cannot fail on the base: the runner is not asked and the run waits
   with `proof-impossible`. A kind lowers no risk class. Guide:
   [docs/guides/factory-regression-proof.md](../../docs/guides/factory-regression-proof.md).
4. **CI**: `wait_ci` polls the PR; red or conflict hands the failure (check names and log tails)
   to the fix step via `retry.before_retry`, up to the flow's attempts. A timeout is not retried.
   A look GitHub refuses for its API rate limit, or fails to answer (5xx, no answer), is not a
   verdict: the step looks again at its interval within its timeout, and the card says "Waiting
   for GitHub" with the reset time (`merge_wait` of kind `github`, sent as `activeWait`). If the
   last looks failed so, the timeout reason names it. Any other refused look (`failure` of
   `HostAccessError`, classed by `factory-host-errors.ts`) ends the step with GitHub's
   explanation. The merge's wait for pending checks is the same loop. Time GitHub could not be
   read does not count toward the grace of a commit without checks.
   Checks a GitHub limit kept from running (Actions budget, artifact storage, billing: the
   `blocked` verdict) are not handed to the fix step; the run waits for a person, and the
   watcher brings it back on its own (`factory-blocked-ci.ts`, from `reconcileParked`): it
   re-runs the blocked jobs on GitHub with the server's `actions: write` token, at once and
   every 15 minutes while they stay blocked (each one a `factory.ci_rerun` activity), and once
   the checks of the same commit have a verdict again it retries the run at its CI step
   (`resumeBlockedCi` in `factory-run-control.ts`, which never restarts the implementation).
   A push since, or a check blocked for another reason, still waits for a person.
   While such a run is parked, no queued run starts (see [GitHub not running the repository's
   CI](#github-not-running-the-repositorys-ci-issue-823)).
   1a. **Triage** (the `triage` step, first; change `factory-agent-roles`): see `factory-triage.ts`
   above. The contract goes to the implementing agent's first prompt
   (`{{triage.json.contract}}`), to the reviewer beside the issue, and its risk hints to
   the risk class. The tick that admitted the run waits for its implementing thread at most
   `ADMIT_WAIT_MS` while triage runs.
   4a. **Review** (the `review` step, after `wait_ci` in `issue-to-merge`; change
   `factory-agent-roles`): a second agent, the **reviewer**, judges the PR's head commit on its
   own new read-only thread and answers `pass` / `fail` with findings (see Role results). It
   never gets the implementing thread, and the server builds its prompt. It reviews on
   three axes, apart (openspec `factory-review-defects-axis`): **Spec** (the issue or contract,
   the regression test, weakened tests), **Defects** (bugs, races, broken callers, data loss and
   security problems the change introduces or makes reachable, whatever the issue says) and
   **Standards** (the repository's written standards, `CLAUDE.md` / `AGENTS.md` /
   `CONTRIBUTING.md` / guides, plus a fixed baseline of Fowler code smells). Spec and Standards
   are adapted from the `code-review` skill of `mattpocock/skills` (6f7f7831). Each axis runs
   in its own sub-agent when the provider has them (Claude; a read-only thread may start
   built-in foreground sub-agents), one after the other otherwise (Codex). Each finding
   carries its `axis`; a `critical` or `high` finding blocks, but a `standards` one only
   when it cites a written `rule`: one without (a smell) never blocks (`isCodeSmell`). The PR comment shows the axes apart. The
   review of an integration merge is one pass, and its findings are `defects`.
   The reviewer always gets the issue (`issue.md`) and, when there is one, the approved spec
   (`spec.md`) as role inputs, and answers the **acceptance criteria** (`criteria` in the result,
   openspec `factory-acceptance-evidence`, `roles/factory-review-criteria.ts`): the contract's as
   `C1`, `C2`, … and always `C0`, "the change solves the problem the issue reports, at its cause",
   judged against the issue and not the contract, so a contract with the wrong cause does not
   pass on its own terms (an approved spec's decisions win over the issue). The server gives the
   ids and matches answers by them. `met` needs evidence (a test, a place in the code or a CI
   check), `not_met` and `unverified` a note; a result that leaves one out or answers it twice is
   invalid. A `not_met` becomes a `high` finding on the `spec` axis and turns a `pass` into a
   `fail` (`withUnmetFindings`). An `unverified` one is listed in the PR comment, does not block
   and is not sent to the implementer. An issue that could not be read leaves `C0` `unverified`,
   whatever the reviewer said. The answers go with a verdict carried across a base merge, and the
   review of an integration merge is not asked for them: the server copies the reviewed commit's.
   The server does not check yet that the named evidence exists.
   The review starts when the
   commit's checks start (`wait_ci` is told about the step; `early: false` turns that off) and
   the step takes the stored verdict, waits for the review in flight or starts one; a review of
   a replaced commit is stopped and dropped. A `fail` with a `critical` or `high` finding loops
   back to `address` (the implementing agent's follow-up with the findings), then proof, CI and
   review run again on the new commit: three reviews, then the loop is exhausted and the run
   waits for a person. Each verdict is posted on the PR as a review with the event `COMMENT`
   and, when the installation accepted `statuses: write`, as the `funny/review` status.
   Invariants: only the implementing agent writes to the branch; no agent merges, approves or
   publishes; a verdict holds for one commit.
   4b. **Integrate** (the `integrate` step, after `create_pr` and at the start of both loops in
   `issue-to-merge`; change `factory-integration`): the runner merges `origin/<default branch>`
   into the run's branch (a merge, never a rebase), with `rerere` and, when `weave-driver` is
   installed, weave as the merge driver, both through `GIT_CONFIG_*` in the environment so
   nothing is written to the repository's config (the factory's writing agent threads get the
   same, `agent-startup/factory-git.ts`). A branch that already has its base is left alone.
   A conflicted path matching a regenerator of `.funny/integrate.yaml` (read from the default
   branch at the flow's commit; a file that does not validate fails the load and shows in
   Validate flow) takes the base's side and is rewritten by its command. Then the declared
   `checks`, the merge commit and the push; a failing check resets the branch. A conflict left
   is aborted: `outcome: conflict` with the paths and the base's diff of them goes to `address`.
   Review freshness: a merge that settled nothing (no path changed on both sides, nothing
   regenerated) keeps the review and the proof of the commit before it, once the server made
   the same merge again on GitHub (a temporary `factory/merge-check/…` branch, deleted after)
   and its tree is the same (`landing/factory-clean-merge.ts`): two parents alone, or the
   runner's word, carry nothing, and a host that cannot say means a new review. One that settled
   something is reviewed again, the reviewer told to judge only the settled paths
   (`git show --remerge-diff`). `merge`'s sent-back round starts again at `integrate`, so a
   conflict it can settle never reaches the agent. The merge loop has 10 rounds; the third
   round that would reach the implementing agent (an integration conflict, or checks failing on
   the new base) parks the run (`merge rounds spent`). Counters: `integrateRounds`,
   `conflictsResolvedWithoutLlm`, `conflictsSentToAgent`, `mergeRoundsToAgent`.
   4c. **Merge queue** (change `factory-integration`, D2-D3, D11-D12): the merge group batches
   (`batch: { max, wait }` from the factory's setting, default 5 pull requests and 60 s; size 1
   is one at a time). The run whose `merge` gets the slot leads the batch the gate gathered
   (`factory-merge-batch.ts`, `factory-batch-leader.ts`, `factory-merge-queue.ts`, rows in
   `factory_batches` / `factory_batch_attempts`, `factory-batches.ts`). It re-checks each member
   from its own run row with the merge gate (`gateHold` in `factory-queue-port.ts`, openspec
   `factory-merge-gate`), for the head it is tested at: the leader with its own flow's options,
   every other member with a review and a proof required. A held member (`review failed`,
   `high risk`) parks with that reason as its `failureReason`; one held for a cause without a
   fixed reason (the batch could not be tested, the merge was refused) stores the queue's own
   sentence, the leader like any member (`heldFailureReason`); a member that is not ready (no
   review, risk class or proof of that head) waits again and leads its own merge later, which
   brings its records up; a leader that is not ready ends the batch, every member waits again and
   it takes the serial path. It keeps members whose changed paths do not overlap, builds the batch from base B on
   `factory/staging/<id>` with `[skip ci]` merges through the merges API, points
   `factory/queue/<id>` at a tree-identical commit, and waits for the base's required checks, or
   the checks the members' heads reported (none is never green). Green, with the base and every
   head unchanged: each pull request merges in order with its own enabler's token, pinned to the
   tested head, and the base's tree is compared with the tested one. A moved base or head rebuilds
   the batch; a refusal after a landing is a partial landing (the rest wait again, and a branch
   whose up-to-date rule could not be read gets batches of one from then on). Red: the same tree
   once more (a flake), then halves from B in parallel, every red half split again; culprits go
   back to their loop with the failing checks (a culprit back at the same commit, its agent having
   changed nothing, waits for a person instead of entering another batch: `culpritAt` in
   `factory-batches.ts`), the rest are requeued; no red half: one at a time,
   in order. A member is settled with the output its own `merge` would have had
   (`merge.json.outcome`), and a landed one is recorded `merged` on its own run. Every write about
   a member uses its enabler's capped token (`integrationFor`, `@funny/core/github-app`
   `createGithubIntegration`). Where GitHub's merge queue is required, GitHub batches instead:
   `merge` enqueues the pull request and lets go of the merge lane as soon as GitHub accepted
   it (`NodeRunInfo.releaseSlot`), so the next run enqueues while the first is tested and
   GitHub's queue can merge them together; a batch the gate gathered is requeued, each member
   enqueuing itself. A pull request GitHub took out of its queue is brought up to date; when its checks
   pass there, it enters the queue once more by itself, and only a second removal parks the run. The serial path stays
   where pull requests must be up to date, where CI does not run on pushes to
   `factory/queue/**` (read from the default branch's workflows, `factory-readiness.ts`, or
   learned from a batch that got no check), and for a regenerable change (`merge.regenerate`,
   D9: a conflict re-runs that node, `regenerate_node` on the run). The merge group grants a
   blocker first, then a much smaller change (powers of four of its changed lines, recorded with
   the risk), then admission order. **Settings > Factory** shows the merge queue's batch setting
   and how the repository merges now, with what to change (`factory.readiness`): the merge
   driver the enabler's runner used at the last integration (`weaveIntegrations` on the run's
   metrics), the median CI time of the queue's last batch attempts against the batch wait
   (`ciDurations` in `factory-batches.ts`), and advice that never blocks a batch. Where CI does not
   run on the queue's branches it offers `factory.proposeQueueCi`: an issue, opened with the App
   token capped by the person who asked, sent to the factory as a normal run, so the trigger is a
   pull request the factory opens; nothing edits a workflow or a branch rule.
   4d. **Early integration and stacking** (change `factory-integration`, D8, D10): each tick
   that finds the base moved asks, for every run whose changed paths (its risk record's, or its
   contract's likely paths) overlap what merged, whether its pull request still merges, and runs
   `integrate` on the ones that do not (`factory-early-watch.ts`, at most every ten minutes per
   run). Steps that work in a run's checkout (agent steps, commands, `integrate`) hold its
   workspace lock (`factory-early-integration.ts`): asked while one does, the integration is
   pending (`integration_pending_at`) and runs before the next step; a run at merge is left to
   the queue; a conflict goes to the implementer at once. With `dependencies: stack` (factory
   setting, default `stack`; a send can choose it for its own runs, `route.dependencies`, read by
   `dependenciesOf` at admission), an issue whose one blocker is in flight with a pull request starts on
   the blocker's branch and opens its pull request against it (`stacked_on`, the prompts'
   `{{stack_branch}}`; its merge group stays the base's; a repository flow whose prompts never use
   it gets a warning in Validate flow, `staleStackingIssues` in `factory-flow.ts`). It waits for the blocker at the end of
   `ci` (never inside `merge`, whose slot is the blocker's way in), parks when the blocker ends
   without merging, and at `merge` is retargeted to the default branch and sent round to
   `integrate` first (`factory-stacking.ts`). While it waits, its row says so (`merge_wait`
   `blocker`), and the board shows "Waiting for #N to merge" instead of CI running. When the
   blocker merged before `create_pr` (a retry), that step leaves the blocker's branch, which
   GitHub may have deleted, for the run's own base. `integrate` retargets the pull request the same
   way (`integrationBase`); when it fails on the blocker's branch while the blocker's run still reads
   as in flight (GitHub deletes the branch up to half a minute before the run learns of the merge),
   it waits for the merge to be recorded and integrates the default branch once
   (`landedDuring`, #820 and #823). Each push to the blocker's branch integrates the runs
   stacked on it, so a squash merge of the blocker does not conflict with them.
   A **path overlap** stacks the same way (change `factory-stack-on-path-overlap`, #661): with
   `stack`, a queued run held only by `paths-overlap` with one issue, whose latest run has an
   open pull request still worked on (`pr_open` … `waiting_human`) on the same base branch,
   starts on that run's branch (`overlapStackTarget` in `admission/`), as long as the stack is at
   most two deep (`stackedOn` links not yet retargeted). With `stack`, a run parked in
   `waiting_human` with its pull request open also keeps its likely paths (`busyPathsOf`'s
   `openPullRequests`, read through `runs.parkedWithPullRequest` by triage's check), so the run
   overlapping it stacks on it instead of starting from the base without its changes. Several
   open pull requests, one without a pull request yet, another base branch, a deeper stack or a
   run parked for a high-risk approval: the run waits with `paths-overlap`, as before.
5. **Merge**: one at a time per repository and base branch (the lane, `factory-merge-lane.ts`).
   On entry, whatever path led to it, `merge` checks: the head commit has a verdict of the
   flow's own `review` step that allows a merge (unless `require_review: false`; an external
   bot's check or approval is not a review), the branch still contains the commit reviewed
   before it, and the risk class is one the factory merges by itself (`auto_merge`: `low_risk`
   by default). Otherwise the run waits for a person with the reason (`no review`,
   `review failed`, `high risk`, `branch history rewritten`). The rule itself is the **merge gate**
   (`landing/factory-merge-gate.ts`, openspec `factory-merge-gate`): a pure decision over one
   commit's records (review verdicts, risk class, the commit a merge approval covers, regression
   proof) that answers merge, hold (`review failed`, `high risk`) or not ready (no review, risk
   class or proof of that commit). `merge` first brings the records up to the head (carries them
   across a base merge, moves an approval, classifies, proves) and then asks its checks
   (`reviewCheck`, `riskCheck`, `proofCheck`); do not decide a merge anywhere else. A stored proof
   says whether it lets its commit merge (`allowsMerge`: a pass, or a skip when the issue needs no
   test; `proofLetsMerge` reads an older record as `verdict === 'pass'`). Then it brings the branch up to
   date with its base (update-branch, checks again) or, where the base requires GitHub's merge
   queue, enqueues and follows; a conflict or checks failing on the current base end the step
   with `outcome: sent_back` and the merge loop goes back to `address`. Unless
   `merge.require_regression_proof: false`, the merge reads the PR head and
   merges only a head with a passing proof of that commit (the step's, or a new proof it runs),
   pinned to that SHA; every proof is also published as the `funny/regression-proof` check. When
   the direct merge is refused for a requirement, auto-merge only where that check is required
   pinned to this App, and only for the proved head (`expectedHeadOid`); while such a run waits,
   the watcher re-proves a moved head (`reproveMovedHead`) and publishes again a check that did
   not reach GitHub (the stored proof's `checkPublished: false`), without proving again. A head
   the run's checkout lacks (pushed from elsewhere) is fetched and run only for a sandbox thread
   (`runsPushedCommits`); on a host runner it gets a failing check saying so. A flow that is not proof-ready (`isProofReady`: no rules and no opt-out)
   is never admitted: the watcher leaves its issues queued and sets the factory's
   `blockedReason`.
6. **End**: merged → `merged`; completed without a merge → `waiting_human`; failed with the PR
   open → `waiting_human` at the failed step + Web Push to the enabler; failed earlier → `failed`
   (a labelled issue is re-admitted up to 3 times; a sent one is not, use Retry); failed before
   any agent ran → a label run is dropped, a sent one goes back to `requested` in its place, and
   the reason is shown as the factory's `blockedReason`. The end is decided by the pure
   `settlementOf` (`factory-run-settlement.ts`) from the flow's result and the run **as stored**
   when the flow ends, read once (openspec `factory-run-settlement`): a write a step attempted
   that did not take effect (an illegal transition, a run stopped meanwhile) changes nothing, a
   run another writer took out of flight (held by triage, ended by a step, stopped, merged, on
   hold) is left alone, and a run that cannot be read then writes nothing (logged; a restart
   resumes it). `factory-flow-runs-settle.ts` performs the outcome it names.
   A review or merge step enters its state first (`enterStage`), from a state with a pull
   request or from `queued` when the run has one (reopened, or admitted again, with its
   journal). Refused, the step ends there and asks nothing of GitHub: a run still in flight is
   parked at the step, and only a run another writer stopped or parked is left without an end.
   **No change**: when `create_pr` finds no PR and the branch has no commits ahead of the
   default branch, the run comments the agent's last message on the issue and removes its
   worktrees (the flow stops there). With nothing left behind the run ends as `no_change`, a
   terminal state that is not a failure: the issue is not closed ("nothing to change" is the
   agent's opinion) but handed back to a person, its factory label swapped for `needs-triage`
   (`relabelIssue`), nobody is notified, and the label does not admit the issue again
   (`endedWithoutChange`); Retry starts a new agent. A worktree with uncommitted files or
   commits only its branch has is kept and named in the comment, and the run parks
   `waiting_human` with reason `no change` instead: the runner checks and removes in one
   request (`POST /api/worktrees/remove-unchanged`), and a runner that cannot answer leaves the
   worktree in place and counts as kept.
   **A finished turn is not a finished agent**: a `completed` thread with a background job
   still running or a watcher pending (or one that ended in the last 2 minutes, whose wake is
   starting) still counts as running (`awaitsWake` in `services/thread-waits/`), so the flow
   does not move on while the agent waits for its own tests.
   **A written answer is not always a finished turn**: the Claude CLI does not end a turn while
   a shell job it put in the background still runs, and in the read-only sandbox a bare `wait`
   never returns (it also waits for the sandbox's own proxies). The triage and review threads
   are waited on with `quietAnswerMs` (`ROLE_QUIET_ANSWER_MS`, 10 min): a `running` thread whose
   newest message is an answer (text, no tool call) that nothing followed for that long is
   `idle`, and `roleThreadWait` stops it and reads that answer as the role's result (metric
   event `role_turn_unclosed`). Their prompts also carry `READ_ONLY_SHELL_RULE`
   (`role-runner/role-results.ts`), as does the sentinel's, which already gives up after its own
   timeout.
7. **Finished outside the factory**: each tick looks at the parked runs (`waiting_human`, `failed`)
   that have a PR. If a person merged it, the run becomes `merged`; if it was closed without a
   merge, `stopped` with that reason. The write is a compare-and-set from the parked states
   (`closeParked`), so a run retried in the meantime is left alone. This works for any flow: a run
   with no recorded PR (its flow has no `create_pr` step) is looked up on its branch
   (`factoryRunBranch`, any state) for `BRANCH_LOOKUP_WINDOW_MS` (14 days) after it parked, and
   the PR found is recorded. A paused factory keeps polling while it has such a run
   (`awaitsPullRequest`), and stops once none is left.
8. **Cleanup on merge**: when a run becomes `merged` (by its `merge` step or by step 5), the
   server removes its threads' worktrees and local branches on the enabler's runner
   (`cleanupFactoryWorktrees`, `DELETE /api/worktrees`) and clears them on the thread rows.
   Only idle worktree threads on a local runner; a sandbox has its own lifecycle. Best effort:
   an offline runner leaves them in place. A run closed without a merge keeps its worktree.

Each run executes its own `flow_name` (resume, retry and take-over too); rows from before the
queue fall back to the factory's flow.

Built-in flows (`packages/workflows/defaults/`): `issue-to-merge` (default) and `issue-to-pr` (stops
at the PR for teams that merge by hand).

## Triggers and runs without an issue

A run records the **trigger** that started it in `factory_runs.source`: `manual` (an issue
sent to the queue), `label` (a labelled issue, automatic mode), `schedule` or `run_now`. The
last two have no issue (openspec `flow-triggers`): `issue_number` is `0` in the database and
`issueNumber: null` everywhere else (`factory-runs.ts` is the only reader of the column), the
branch is `factory/run-<id>`, and the flow's inputs are the values the trigger recorded in
`factory_runs.inputs` instead of the issue's.

- **Which flows may run without an issue.** `validateFlowForIssuelessRun`
  (`factory-flow-validation.ts`) refuses a flow that has a `triage`, `review`,
  `regression_proof` or `merge` step, or that requires an input nobody supplies (the
  factory supplies `repo`, `branch`, `base_branch` and `factory_id`, and they always win
  over a recorded input of the same name). It runs when a schedule is saved, on "Run a
  flow", and again at the start of every run (`factory-flow-runs.ts`), since the flow is
  read from the default branch each time. The action provider refuses those four steps
  again for a run without an issue. So such a run can open a pull request and never merges
  one by itself.
- **Schedule triggers** (`factory-triggers.ts`, table `factory_triggers`): a name, a cron
  pattern, a flow, input values and an enabled flag, saved with `steer` through
  `factory.saveTrigger`. On each tick of an enabled factory, `queueDueTriggers`
  (`factory-watcher.ts`) takes every due occurrence with a compare-and-set on `next_run_at`
  (one server instance wins), then queues a run in `requested`; `admitWork` admits it under
  the factory's cap like a sent issue. An occurrence more than five minutes late (the
  server was down, the factory paused) is dropped, not run late.
- **One working run per trigger.** The partial unique index
  `factory_runs_one_active_per_trigger` refuses a second run while one is queued or in
  flight; the watcher then records a `factory.trigger_skipped` activity. A run parked for a
  person (its pull request is open) does not hold its trigger.
- **How it ends.** With a pull request it parks in `waiting_human` like an `issue-to-pr`
  run and closes when a person merges or closes the pull request. Without one it ends in
  the terminal state `done` (an issue run still ends `no_change`).
- **Run a flow** (`factory.runFlow`) queues one such run now; it is refused, like a sent
  issue, while the factory is paused or cannot work.
- Input values are written by a member with `steer`, are shown to every member who sees
  the factory, and are interpolated into prompts: they must not hold secrets. A name the
  factory supplies, or one `validateSecretName` reserves, is refused.

## Agent step options

Each agent step of a factory flow (a `spawn_agent` node, a retry's `before_retry` fix step)
runs with its own options (change `factory-flow-step-options`). One pure rule decides them,
`resolveStepOptions` in `factory-step-options.ts`, used by runs and by Validate flow alike:

- **Fields:** `provider`, `model`, `effort`, `permission_mode`, `allowed_tools`,
  `denied_tools`, `thread`, and `prompt` or `prompt_file`. Any other field (`agent`,
  `output_format`) refuses the flow when it loads, naming step and field
  (`validateFactoryFlow`, `factory-flow-validation.ts`), as do permission modes other than
  `autoEdit` and `plan`, tool lists on a provider that does not apply them (only `claude` and
  `pi`, `TOOL_POLICY_PROVIDERS`), and a model the provider does not have
  (`providerModelProblem`, the runtime's own rule, in `@funny/shared/models`).
- **Precedence**, per field: the factory's step override (provider, model, effort only), the
  step, the flow's `defaults:`, the project's defaults, then the factory's (`DEFAULT_PROVIDER`,
  the provider's default model, `autoEdit`). A model counts only on the provider it runs on, so
  an override of the provider alone does not keep another provider's model. Provider, model and
  permission mode are always sent explicitly: the runtime keeps them on the thread, and a step
  that set none must not run on the previous step's.
- **Where they go:** the first step's thread-create body, and every later step's follow-up body
  (`sendFactoryFollowUp`). A model or provider change on a continuing thread resets its agent
  session and replays the transcript; Validate flow warns about it.
- **Step ids:** the node id, or `<node>.before_retry` for every attempt of a retry's fix step,
  so one override covers them all.
- **`thread: new`:** the step runs on a thread of its own instead of continuing the
  implementing one: titled `[Factory <step>] #N …` (so an interrupted launch is adopted by its
  own title), not on the run's branch, started `readOnly` (the runner holds it to reading), so
  it must resolve to `plan` and to a read-only provider (`claude`, `codex`), and it cannot be the
  first agent step. Its output reaches later steps as `{{<step>.output}}`. It is recorded in
  `threadIds`, so stop stops it and a resumed run waits on it instead of starting another.
- **Prompt files:** `prompt_file: prompts/x.md` is read relative to the flow's directory
  (`resolvePromptFiles`, `@funny/workflows`; absolute paths, `..` and backslashes refused): for a
  repository flow from the default branch at the same commit as the flow, for a built-in from
  `packages/workflows/defaults/prompts/`. The text is templated like an inline prompt.
- **How the implementer works:** the built-in `implement.md` asks it to reproduce a bug before
  it decides the cause, to write the regression test first, one case at a time, and to review
  its own diff (issue, defects, security; not standards) before it opens the pull request.
  Nothing checks that self-review, and the reviewer is not told of it. The rules are adapted
  from the `diagnosing-bugs` and `tdd` skills of `mattpocock/skills` at 6f7f7831 (the commit in
  `skills-lock.json`), which ask a person questions nobody answers in a run; compare with it
  when the skills are updated. A repository with its own copy of the prompt keeps its text
  until someone updates that copy.
- **Overrides** live on the factory (`factory_settings.step_overrides`, saved with `steer`,
  strict contract `factoryStepOverridesSchema`) and are read again at every agent step, so a
  change reaches the steps not started yet.
- **Recorded:** a run stores where its flow came from (`flow_source`, `repository` /
  `built-in`), the default-branch commit it was read at (`flow_commit`; written on the first
  start and on a retry, kept on resume), and every agent step's resolved options
  (`step_options`).
- **Validate flow** (`factory.validateFlow`, `view`, `factory-queue.ts`): loads the flow exactly
  as an admitted run would and answers every problem, or the steps by kind, each agent step's
  resolved options and thread, the overrides that name no agent step, and context-replay
  warnings. It starts nothing.

## Stage agents

Openspec `factory-stage-agents`. The agent threads the factory starts that are not `spawn_agent`
steps of its flow are its **own stages**, listed once in `FACTORY_OWN_STAGES`
(`@funny/shared/contracts/factory-stage-agents`) with whether each runs read-only: `triage`,
`spec`, `review`, `comments` (a run's and a lane finish's comment triage), `sentinel` and
`lane_finish_analysis` (read-only); `lane_sync`, `lane_finish` and `flow_setup` (they write).

- **One rule:** `resolveStageAgent` (`flow/factory-step-options.ts`) shares the provider / model /
  effort part of `resolveStepOptions` (`resolveAgentChoice`). Precedence: the member's choice for
  the stage (`factory_settings.stage_agents`, `stageAgents`), the flow step's own options
  (`triage:`, `spec:`, `review:` only), the project's defaults, the factory default. Every launch
  names the resolved provider and model: `RoleRequest.agent` is required, and the lane agents
  and the setup launch add theirs, so no factory thread runs on what the runner would pick.
- **Read-only stages are held to `claude` / `codex`:** saving another provider for one is refused
  (400); validating the flow reports each read-only stage that would resolve to another (so the
  factory cannot be enabled, `409 flow-not-ready`); at launch the stage starts no thread and uses
  no other provider. Comment triage keeps the comments pending (they hold the merge) with the
  reason, told to the owner once (`notePendingFailure`); the sentinel escalates its incident;
  triage, spec and review fail their step with the reason; a lane agent reports on the lane.
- **Read at launch:** the factory's current choices and the project's current defaults
  (`resolveFactoryStageAgent`, `memberStageAgent` for the guided setup), so a save applies to
  the next launch. The settings answer each stage's resolved agent, its source and any problem
  (`stageAgentViews`), shown in **Settings > Factory > Factory stage agents** whether the
  factory runs or not.

## The spec stage

Openspecs `factory-spec-stage` and `factory-spec-node`. A flow declares the stage with a `spec`
step after `triage` and before its first agent (`- id: specify`, `depends_on: [triage]`,
`spec: {}`, taking `provider`, `model` and `effort` only); both built-in factory flows have one.
There is no factory setting. With the step in the run's flow (`FactoryFlow.hasSpecStep`), triage
may answer a fifth way, `needs_spec`: the issue is workable but leaves **product decisions** open
that a wrong guess would waste (where an affordance lives, what it applies to, its edges). Its
answer names the open decisions and what triage learned in the code. Without the step the answer is
invalid (`triageResultSchemaFor`), so a run never parks on an answer no step of its flow handles.
Validate flow refuses a `spec` step that does not follow `triage`, a first agent that does not
wait for it, and a first agent prompt that never uses `{{spec}}` (`specProblems`). The step is
not named `spec`: a node's output enters a prompt's scope under its id, ahead of the inputs, so a
step named like a factory input (`spec`, `branch`, …) would replace it (`shadowingIdProblems`).

- **Triage records, the spec step parks.** Triage keeps its `needs_spec` answer and the flow goes
  on (a stored `needs_spec` is not asked again). The `spec` step (`roles/factory-spec-step.ts`)
  decides from the stored run: triage `ready` passes with no agent; an approved spec passes;
  `needs_spec` without approval writes the run `needs_spec` (no slot, holdable, stoppable), keeps
  the agent it resolved (`spec.agent`, from the factory's override for `spec`, the step and the
  project) and stops the flow. Nothing is posted on the issue.
- **A spec writer.** The server starts a **spec writer**
  (`factory-spec.ts`) with that agent: a read-only role thread of the enabler titled
  `[Factory spec] #N <title>` (adopted by title on resume), given the issue, triage's decisions and findings, and on a reopen
  the spec approved before, as role inputs (never inlined in its prompt). Its thread is recorded
  as `factory_runs.spec.threadId` and is among `threadsOf`, so a stop reaches it. Its worktree is
  kept while the run is `needs_spec` and released on approval, retriage, hold and stop.
- **The conversation is a funny thread.** Members answer by following up on the spec thread.
  Each completed turn (`onFactoryThreadTerminal` → `onFactorySpecTurn`; no flow runs) is read with
  `readRoleResult(factorySpecResultSchema)`: `questions`, or a `draft` in the `to-spec` skill's
  template (problem, solution, user stories as actor / feature / benefit, the decisions with their
  answers, implementation decisions without file paths or code, testing decisions with at least one
  seam, out of scope, notes), plus a validation checklist of at least one item and the contract.
  The writer reads the repository's glossary and ADRs first, prefers existing test seams (highest,
  fewest), and asks the team to confirm a new seam before drafting. The latest valid result is stored with the next `revision` and the enabler
  gets a Web Push; no valid result after one re-emit request stores `problem` and the run stays
  parked. A follow-up on the spec thread never takes the run over.
- **A member approves.** `factory.approveSpec({ runId, revision })` (`steer`, browser session
  only; `factory-runs-spec.ts`) writes, in one compare-and-set from `needs_spec` and the spec as
  read, `spec.approved` (who, when, revision), a `ready` triage with the draft's contract and
  `fromSpec: true`, and `requested` with the run's earlier `queue_order`. A newer draft or a run
  that moved answers 409 and the board reads the runs again. Audited (`factory.spec_approved`) and
  recorded as an activity. `factory.reopenSpec` drops the approval, writes `needs_spec` from
  `requested` or a parked state (refused in flight) and asks the kept thread for a revision, or
  starts a new writer given the approved spec when that thread takes no follow-up.
- **The spec binds the implementer and the reviewer.** A `fromSpec` triage is replayed, never
  superseded by an issue edit (`issueChangedSince`), and kept on a release from hold. The flow gets
  `{{spec}}` (the approved spec as Markdown) and `{{spec_commit_path}}` (`<Commit spec>/issue-N.md`
  when the factory's **Commit spec** setting names a folder) as inputs (`specInputsOf`); the
  built-in `implement.md` says the spec's decisions are fixed and open choices go under
  **Decisions** in the pull request. The reviewer gets the validation
  items and must answer each in `checklist` (an item left out is an invalid result); each item
  not met is added as a `high` finding and turns the verdict into a `fail`
  (`withUnmetFindings`), so it loops back to the implementer; the pull request's review
  comment lists the checklist.

## Role results

A read-only factory role (the reviewer; later triage and the sentinel, change
`factory-agent-roles`) ends its final message with one fenced `json` block. The server never
reads the role's prose as a decision:

- `readRoleResult` (`role-runner/role-results.ts`) takes the **last** `json` block of the thread's
  final message and validates it with the role's zod schema in `@funny/shared/contracts/factory`
  (`factoryReviewResultSchema`: `sha`, `verdict` `pass` / `fail`, `findings` with a `severity`).
  Unknown fields are dropped.
- A missing or invalid result gets **one** follow-up on the same thread asking to emit it again.
  The request names the problem and never repeats the invalid text.
- Still invalid: the caller applies the role's failure rule. A review fails closed (no merge,
  the run waits for a person).
- A review holds for the commit it names (`sha`, in full). `reviewAllowsMerge` decides what a
  verdict allows: a `pass`, or a `fail` whose findings are all below `high`.

### The role runner

`role-runner/` runs a role on its thread so the role keeps only its prompt, its inputs, its
schema and what it does with the answer. It has three ways to run, one per way a role reads its
thread:

- `run`: adopt the thread the run already started (newest since `since`, by its title prefix)
  or launch one, wait, read, `settle` the answer, then free the checkout. Triage and review,
  inside their step.
- `start` + `poll`: the sentinel and the pull request comment triage launch on one watcher
  tick and read their thread's stored status on a later one (`running`, `missing`, `ended`, or
  its answer). They are not asked to re-emit.
- `start` + `read`: the spec writer, read when each of its turns ends; a re-emit turn is the
  runner's own (`askingAgain`).

The launch body is fixed by the runner (`roleLaunchBody`): `readOnly: true`, `permissionMode:
plan`, the denied write tools, the issue's text only as `roleInputs`. Titles are built and
parsed only in `role-identity.ts` (`[Factory triage] #N `, `[Factory review] #N <sha8> `,
`[Factory spec] #N `, `[Factory sentinel] <branch> <sha8>`, `[Factory comments] #N PR#P rR `)
and must not change: a restarted server adopts the threads by them.

## Pull request comments

Openspec `factory-pr-comments`. Off by default: a member turns on **Act on pull request
comments** in Settings > Factory, and can list review bots whose comments count too. The setting
stores when it was turned on (`factory_settings.pr_comments_since`). Only comments written after
that are read.

**Recording** (`engine/factory-pr-comment-sweep.ts`, on every watcher tick). For each run with
an open pull request, the watcher reads three things: the reviews, the inline comments and the
conversation (`listPullRequestComments` in `@funny/core/github-app`). It records a comment in
`factory_pr_comments` (`runs/factory-pr-comments.ts`, one row per GitHub comment) when all of
these hold:

- its author has write, maintain or admin access, or is a listed bot;
- it does not carry the factory's marker (`<!-- funny-factory -->`, on every reply and review
  the factory posts);
- it says something: an approval with no body is skipped.

The rows are a state machine written with compare-and-set:

```
pending → triaging → answered
                   → addressing → addressed
                                → failed
pending → dropped
```

**Merge gate.** A run with a comment in `pending` or `triaging` is not merged. `merge` parks it
in `waiting_human` with the reason `pull request comments` (the `unhandledComments` gate
capability).

**Triage** (`roles/factory-pr-comments.ts`). Only for a run in `waiting_human`. A read-only
thread gets every pending comment of that one pull request as the role input
`pr-comments.md`, never in its prompt. It answers one decision per comment: `change`, `answer`,
`decline`, `clarify` or `no_action`. Each triage thread is a new round, so a failed attempt is
never adopted again. After two failed attempts the comments fail and the member is notified.

**Replies.** The server posts them from fixed templates, with mentions and links removed. An
inline comment is answered in its own thread; anything else in the conversation.

**Changes.** Triage's restatement, never the comment's text, goes to the implementing thread
as one follow-up from the enabler. When that turn completes:

- the head moved: each comment gets "Changed in `<sha>`", and the run is reopened like a
  take-over (`reopen(run, run.threadIds)`), so the proof, the checks, the review and the merge
  run again;
- the head did not move, or the thread failed: the comments fail and the member is notified.

A run gets at most three rounds of changes.

**A lane's finish pull request** (openspec `factory-delivery`, D4 to D6;
`roles/factory-lane-pr-comments.ts`, driven by `engine/factory-lane-comment-sweep.ts` on every
tick). The finish pull request is not a run, so its comments belong to the lane
(`factory_pr_comments.lane_id`).

- **Review state.** With comments on or off, the watcher reads the reviews of each active lane's
  open finish pull request and stores the decision in `factory_lanes.finish_review`
  (`reviewStateOf` in the `host` module: each writer's latest approval or request for changes;
  a dismissal drops it, the factory's own and non-writers' never count). The lane card then shows
  "Changes requested".
- **Comments** are recorded and triaged as a run's, by a read-only thread titled
  `[Factory comments] lane:<name> PR#<n> r<round>` on the lane's branch.
- **A requested change opens a follow-up issue**, never reopens a merged run: the change is
  claimed first (`addressing`, so a crash never opens a second issue), then the App opens the
  issue with the factory's and the lane's labels, from a template around the triage's
  restatement (never the comment's text), and queues it in the factory. Its lane label sends it to
  the lane, where the factory implements, reviews and merges it like any run. The comment is
  answered with the issue number. At most 10 follow-up issues a day per lane; over that, the
  change waits in `pending` and no new triage starts that day.
- **Rebuild.** When every follow-up issue's run merged into the lane (or the issue was closed)
  and no run of the lane is open, the watcher moves those comments to `addressed` (the
  compare-and-set that makes one watcher win) and runs the same use case as "Finish lane", as the
  enabler: the same pull request is updated. It then comments that it was rebuilt; changes made
  by hand on the finish branch are gone.
- Recording a `factory.lane_review_follow_up` activity for each issue opened and each rebuild.
- A merged run is never reopened by a finish comment.

## Account usage limit (openspec `factory-account-limit-pause`)

Every agent of a factory runs on its enabler's provider login, so a usage limit of that account
stops every factory the member enabled at once (issue #659). The factory waits through it instead
of failing its runs:

- **Classification, on the runner.** `handleRateLimit` keeps the provider's `rejected` rate-limit
  notice for the run (`AgentStateTracker.rateLimitRejected`); a turn that then ends on a provider
  error, or whose error is the provider's limit message (`/hit your .*limit/i`), is reported on
  `agent:result` as `errorReason: 'account_limit'` with `accountLimit: { resetsAt?, window? }`
  (`resultErrorFields`). The thread itself still ends `failed`.
- **The wait, in the thread waiter.** `services/thread-waits/` reads that stored result: with the
  run's `accountLimit` hooks (`engine/factory-step-capabilities/build-account-limit.ts`, built for
  every step and role thread of a run) a failed turn cut by the limit is not an outcome. The wait
  notes the limit on the account's pause, says it on the run (`failure_reason` `account usage limit
  until <ISO>`, the `account-limit` reason, a wait in its step like `runner-interrupted`), waits
  until the pause lifted or the run is its probe, then continues the same thread with
  `ACCOUNT_LIMIT_CONTINUE_PROMPT`. The run keeps its state, step, worktree and branch; a restart
  finds the same stored result and waits again. Triage cut by the limit stops without a decision,
  and a stored `none` from a triage thread that did not complete is triaged again.
- **One pause per account.** `factory_account_pauses` (migration 185, `(user_id, provider)` key),
  written only by `runs/factory-account-pauses.ts` with compare-and-set: `paused` → `probing`
  (one waiting run continues) → lifted (row deleted), or back to `paused` with a new reset when
  the probe hits the limit again. The probe passes when its continued turn runs 90 s or finishes
  (decided in its wait).
- **The tick** (`engine/factory-account-limit.ts`): each factory tick of the enabler moves their
  pauses along (`superviseAccountPauses`): 2 minutes after the reset (30 minutes after the limit was
  last seen when the reset is unknown) the oldest waiting run becomes the probe and its wait is
  woken; with no run waiting the pause expires; a probe whose run left its wait, or that has not
  answered in 30 minutes, goes back to `paused`. While a pause holds, the factory admits nothing,
  fires no trigger, gives queued runs the `account-limit` wait reason and reports the
  `blockedReason`.
- **Resume now.** `factory.resumeAccountLimit` (`steer`, audited `factory.account_limit_resumed`)
  lifts the caller's pauses; the factory settings carry the open pause (`accountLimit`), shown as
  a banner on the factory board (`FactoryAccountLimitBanner`).
- Every transition is logged (`namespace: 'factory'`) and counted (`factory.account_limit`,
  attribute `transition`).

## Account usage at the threshold (issue #799)

Before the account's limit cuts the runs in flight, the factory stops starting new ones, so what is
left of the 5-hour window goes to the work already begun:

- **The reading.** A runner sends the login's usage on `agent:account`. Once the event is accepted,
  the gRPC events handler gives it to `recordAccountUsage` (`runs/factory-account-usage.ts`), which
  keeps the `five_hour` window alone in `factory_account_usage`: utilization, reset and the time it
  was read, one row per user (the runner's, from its credential), provider and execution profile.
  A sandbox's event is not taken, since others may work in it: the LLM proxy reads the usage of a
  sandbox's agents from the headers of Anthropic's answers (`llm-proxy/anthropic-usage.ts`), at most
  every 30 seconds per thread. An older reading never replaces a newer one, and a payload that does not read as a usage is
  ignored: the provider's call is experimental. Weekly, per-model and extra usage never hold.
- **The threshold.** `usageHoldPercent` (`factory_settings.usage_hold_percent`, null: 90), a whole
  percentage from 1 to 100 in the factory settings. Member-only: `.funny/factory.yaml` cannot set
  it, since it is about the member's own login.
- **The hold** (`engine/factory-account-usage.ts`, `accountUsageHold`), computed at each tick and
  never stored. At or above the threshold the factory admits no new run and fires no trigger;
  queued runs get the `account-usage` wait reason and `blockedReason` names the usage and the reset.
  Runs in flight go on, and so does a run back in the queue after a retry or an approval. Only the
  login the project's agents use counts: the profile the enabler bound to the project for that
  provider, else the default login. A reading of any provider holds, as any account-limit pause does.
- **What ends it:** the window's reset, a newer reading below the threshold, a higher threshold, or
  a reading older than `MAX_USAGE_READING_AGE_MS` (5 hours, the window's own length: a shorter age
  would end the hold before the reset, because a held factory runs nothing that reads the usage).
  No reading, an unknown utilization and a failed read (logged) hold nothing.
- **Beside the limit's pause.** An open account-limit pause is said first, then GitHub's CI limit,
  then this. Resume now also drops the member's readings of that provider (`forgetAccountUsage`), or
  the reading that came with the limit would hold the queue in the pause's place; the next reading
  counts again. The settings carry the hold (`usageHold`), shown as a notice on the board and the
  settings page (`FactoryAccountUsageBanner`), and issues can still be sent meanwhile.

## GitHub not running the repository's CI (issue #823)

A limit on the repository owner's GitHub account (Actions budget, artifact storage, billing) stops
the checks of every pull request, so a run started then spends its triage, worktree and
implementation only to stop at CI. The queue pauses while a parked run shows such a limit:

- **What starts it.** On each tick, `reconcileParked` looks at the runs parked now. One in
  `waiting_human` whose reason is a blocked CI verdict naming a limit (`blockedByHostLimit`), and
  whose checks the recovery still waits on or re-runs, holds the queue (`engine/factory-ci-limit.ts`).
  It asks GitHub nothing of its own: it reuses the batch reads of the recovery (`pullStates`,
  `blockedCiStates`).
- **What waits.** `decideQueuedRun` gives every queued run, trigger runs included, the `ci-limit`
  wait reason, whose detail lists the limits (`ciBlockedCausesListed`); no agent starts and no
  schedule trigger fires. Runs in
  flight go on, and so does a run back in the queue after a retry or an approval (it has threads or
  a pull request). The factory's `blockedReason` names the limit and what to change on GitHub; an
  incident on its own base and the account usage limit are said first.
- **What ends it.** Nothing is stored, so it ends with its last run: the blocked checks have a
  verdict (the run resumes at CI and the queue starts on the same tick), or the run was stopped,
  closed, merged or taken over. The wait reason is taken off then, also while every slot is taken.
  The checks run again because the watcher re-runs them every 15 minutes.
- **When they cannot be re-run** (the App's installation did not accept `actions: write`, GitHub
  refuses, or no check links to a workflow run), the checks stay blocked after the limit is lifted,
  so the run holds the queue only for two hours after it parked (`REFUSED_RERUN_HOLD_MS`). New runs
  then start, and one the limit stops again holds the queue as long once more. `blockedReason` says
  so, with the time, and that a person can re-run the checks on GitHub or retry the parked run
  sooner. A re-run GitHub did not answer counts as neither.
- **Which blocked runs do not count.** One whose pull request head moved past the blocked commit,
  one with a check no limit explains, one whose checks have a verdict but could not be resumed,
  and one parked by a check waiting for approval or a commit status in `error`.
- **When GitHub cannot be read,** a run counts as it did at the last tick; after a restart, as the
  queue's stored wait reasons say.

## A red base branch is checked again first

openspec `factory-flaky-base-recheck`. A base branch that turns red after a factory merge is often
a flaky test, and an incident stops every factory on the repository. So the sentinel first runs the
commit's failed jobs again, once, and lets that CI result decide:

- The incident is inserted as `confirming`. The unique index lets one server win, and only that one
  asks for the re-run, with a token that can do nothing else (`CodeHost.rerunFailedChecks`). No
  sentinel thread starts and nobody is told.
- **Admissions go on** when each failed check had already passed on the same commit in another run of
  the same workflow (the merge queue's, usually; `CodeHost.passedElsewhere`) and fewer than five
  checks failed. Otherwise they wait for the answer (`holds`). `pauseReason` decides it for the
  watcher, and `incidentPauses` for the banner.
- Each tick asks the pure `nextRecheckStep` (`roles/factory-recheck.ts`): the checks passed (closed as
  `flaky`), failed again (`open`, today's incident), or were cancelled by a newer push, and then the
  branch's head decides. A failure is new only when its URL names another job. With no answer in 60
  minutes the incident opens.
- What cannot be checked again opens the incident at once: a check that is not an Actions job, a
  token without `actions: write`, a commit already checked again.

**Flaky tests** (`roles/factory-flaky-tests.ts`, table `factory_flaky_tests`). Each failed test
named in the job's log (`failedTestsOf` in core: bun, vitest, jest, pytest, go) gets one issue per
repository, or the check does when the log names none or more than three. Seen again, the issue gets a
comment and is reopened if it was closed. It has no label, so the factory never works on it by
itself. The names come from a log, so they are written inside code spans only.

A member's close of an incident holds for the red commit the branch was last seen at (`seen_sha`): the
next tick opens nothing for it, and another red commit does open one.

Metrics: `factory.integration_event` with `incident_recheck_started`, `incident_recheck_flaky`,
`incident_recheck_confirmed` and `incident_recheck_unanswered`.

## Restarts and races

- A run's flow lives in memory while its threads run. After a restart the next tick **resumes**
  every in-flight run: agent steps are numbered in call order and replay their recorded thread
  ids instead of starting new ones. A recorded step that a later step continued on the same thread
  counts as finished.
- `launch_started_at` is set just before a thread is started; a resumed run adopts a factory thread
  with the `[Factory] #N ` title prefix created since then (or a follow-up that reached the thread)
  instead of starting the agent twice.
- A follow-up step finishes when the thread's `completedAt` changes from its value before the
  follow-up (a compare, so the runner's clock does not matter).

## Operator controls

- **Pause**: turning the factory off stops admissions; runs in flight finish, the queue is kept
  and sending is refused. Pausing does not change the mode.
- **Cancel / Clear queue** (`factory.stopRun` on a waiting run, `factory.clearQueue`): waiting
  issues end `stopped`; runs in progress go on.
- **Stop all** (`factory.stopAll`, confirmed in the UI): clears the queue and stops every run in
  flight.
- **Approve / Reopen spec** (`factory.approveSpec`, `factory.reopenSpec`): see
  [The spec stage](#the-spec-stage). Retry on a `needs_spec` run triages it again.
- **Stop** (`factory.stopRun`): the run is `stopped`, its flow stops and its running threads are
  stopped on the enabler's runner. A thread whose launch raced the stop is stopped when recorded.
  A run the factory took by its label has that label taken off its issue (`releaseStoppedIssue`
  in `factory-run-control.ts`), so automatic mode does not admit it again; putting the label back
  admits it. Removing a labelled issue from the queue, or **Clear queue**, does the same.
- **Superseded pull requests** (openspec `factory-close-superseded-prs`): stopping a run leaves
  its pull request open, so a member can take it over by hand. Once another run of the same issue
  is recorded `merged` (by its flow, the merge queue, or a person on GitHub), the factory closes
  the pull requests of that issue's `stopped` / `failed` runs (`factory-superseded.ts`, called
  from `closeSupersededFor` in `factory-watcher-state.ts`): a comment naming the merged pull
  request, the close and the branch deletion, through the same `closeReplaced` a member's
  `factory.closeReplacedPr` uses, recorded as a `factory.close-pr` activity with origin `system`.
  It leaves a pull request open when it is not open any more, or when its head is not a commit the
  factory recorded for that run (reviewed, classified, proved or approved): somebody pushed to it.
  Runs come from the factory's rows, never from a branch search.
- **Retry** (`factory.retryRun`): a `failed` / `waiting_human` run goes back in flight on the same
  branch and PR; a completed implement step is kept, later steps run again. While the factory
  already runs `maxConcurrent` runs it goes to the head of the queue instead (`requested`, wait
  reason `no-free-slot`, the same steps to replay) and the watcher admits it at the next free
  slot; a merge approval and a take-over do the same (`reopen` in `factory-runs.ts`). A `no_change` run (or one parked with reason `no change`)
  keeps nothing (replaying its thread would only reach `no change` again): a new agent starts.
  The threads the retry does not keep are archived (unless one is still running), so the list does
  not show the old failed thread next to the new one under the same title.
  The later steps run again but do not redo what holds for an unchanged head: the review step
  keeps a stored verdict of the head commit, and the proof step keeps the run's stored passing
  proof of it (`reusedProof`, event `regression_proof_reused`).
- **Split** (`factory.splitRun`): a run parked because triage found its issue too large is
  split into the parts triage proposed, without an agent and whatever the factory's `tooBig`
  setting (see `factory-triage.ts` above). Audited as `factory.run_split`, shown as a
  `factory.split` activity.
- **Merge approval** of a high-risk change (`factory.approveMerge`): recorded for the held head
  commit only. The call carries the commit the member was shown (`expectedSha`) and is refused
  when the run is held on another one (openspec `factory-agent-tools`). When the base is merged into that commit and the merge settled nothing (the
  `integrate` step, or the merge lane updating the branch), the approval moves to the merge commit
  with its review and proof (`carryChecks` in `factory-action-provider.ts`,
  `carryMergeApproval` in `factory-runs.ts`, `carriedFrom` names the approved commit). Any other
  new commit needs a new approval.
  The hold is on a head that includes the base: before `merge` parks a high-risk change, it brings
  the base in (`heldOnCurrentBase`, the lane's `updateBase`) without waiting for the new head's
  checks, which run while the member decides. A conflict goes to integration first. Not where
  GitHub's merge queue is required (openspec `factory-approval-survives-integration`).
  The approval also follows the **same change** to any later commit: when the head is not the
  approved commit, the risk gate asks the run's runner for the change's delta (the factory step
  `change-delta`, `runtime/services/factory-change-delta.ts`: per file, the lines the pull request
  adds and removes against its base at the approved commit and at the head, without positions).
  A head that descends from the approved commit with a delta of zero is covered, whoever merged
  the base in and whatever that merge settled (`approvalCovers` in `factory-approval-carry.ts`);
  each move is kept in the approval's `moves`. A delta that is not zero, a rewritten branch, or a
  runner that cannot answer (offline, or from before the step) leaves the run waiting, with the
  reason in the hold message. The delta is always taken from the commit the member approved.
  A factory may also let the approval follow a **small adjustment** (`approvalAdjustMaxLines` in
  the factory settings, 0 to 200 lines, **0 by default: off**): the delta is at most that many
  lines, only in files the approved change touched, and the head's risk classification has no key
  the approved commit lacked. `classifyRisk` gives each reason a stable key (`size`,
  `sensitive:<path>`, `finding:<kind>:<path>`, `contract:<hash>`); approving stores them in the
  approval's `riskKeys`, and an approval without them follows only the same change. With the
  setting on the factory merges lines no person read: the review of the new commit is the
  remaining guard.
  An adjustment may also touch a file **the base brought** (openspec
  `factory-approval-follows-base-code`): the runner's `change-delta` step also diffs the base
  between the two commits' fork points, and reports in `baseBrought` the files outside the
  approved change that the base changed there and from which the change removes only lines the
  base added (the implementer fixing the base's new code, as a lint cleanup does after a base
  merge). `linesAcrossMoves` is the delta without the edits that moved with their code into such a
  file (a split by another pull request); the limit counts it. Moves between two files of the
  approved change still count. A runner that sends neither field leaves the file-by-file rule.
  The PR comment, the `factory.approval-moved` activity, the stored move and the gap list those
  files apart (`baseFiles`).
  When the approval does **not** follow, the hold keeps what differs instead of only a sentence
  (openspec `factory-merge-fewer-bounces`): `approvalGapOf` turns the same delta into the
  approval's `gap` (the held commit, the lines that differ, at most 20 files, the ones the
  approved change did not touch, the risk keys that are new, the reason), written by
  `noteApprovalGap` with a compare-and-set on the stored approval. `approvalGapFor(approval,
  heldSha)` (`@funny/shared/contracts/factory`) reads it only for the commit it is about. The
  approval card in the thread, the run panel, the board card ("Asks again after N lines
  changed") and `funny_factory_runs` show it (`ApprovalGapNote`), so a second approval costs the
  reading of the difference. The approval is still given for the whole held commit; a new
  approval replaces the record, so later adjustments are measured from the commit just approved.
  **A merge GitHub refuses** is told apart by which branch moved (`movedSince` in
  `factory-merge-lane.ts`): the head, the base (the head is behind it), or neither. With a branch
  moved the run goes back through `upToDate` (base in, checks, proof, the approval re-decided)
  and merges again, without parking; `MAX_STALE_MERGES` (3) such refusals in one visit to
  `merge` park it as `base keeps moving`. With neither moved it parks with GitHub's own message,
  which `pinnedMerge` now keeps next to the status. Seen on #450 (2026-11-25): a push to the base
  two seconds before the merge got a 405 and a run waiting for a person.
  **Lint cleanups.** Triage classes a run as a lint cleanup, never a member: its contract's
  `lintCleanup` and `lintRules`, the rules the issue asks to clear as the linter names them. The
  class holds only when every named rule is in `BEHAVIOR_NEUTRAL_LINT_RULES`
  (`@funny/shared/contracts/factory`: `max-lines`, `max-lines-per-function`, `max-statements`,
  `max-depth`, `max-nested-callbacks`, `sort-imports`), rules whose fix moves code without
  changing what it does. A cleanup of a type, validation, effect or style rule is classed like any
  change: #484 (`no-unknown-parameters`) narrowed a request schema, which its review caught. With
  the class, `classifyRisk` sets aside the size reason and the contract's risk hints (kept in the
  risk's `waived`), provided `lintCleanupRefusals` finds, in the diff alone, no added suppression
  (`eslint-disable`, `oxlint-disable`, `@ts-expect-error`, …; one removed with the same text, a
  suppression moved by a file split, pays for one added), no change to a lint or type-check
  configuration file, and no code file GitHub gave no patch for. Otherwise nothing is waived and
  the reason says why. Weakened tests and sensitive paths hold whatever the class. The check shows
  the warnings were not hidden, not that the change does nothing else: tests, review and proof
  answer that. Triage is an agent that read the issue's text, so its class can be wrong or
  steered by that text; the rule list bounds what it can waive. A member can only veto it ("Not a
  lint cleanup", `factory.setLintCleanup` with `false`, stored as `risk_waiver.kind`
  `not-lint-cleanup`, migration 129) and take the veto back, which puts a run held for its risk
  back in flight. `lintCleanupSource` decides. A run triaged before `lintRules` existed has none,
  so it is not a lint cleanup.
  **No change.** A run that ended as `no_change` stays on the board for a person: the member can
  retry it, or agree with the agent through "Mark as done" (`factory.markRunDone`, a
  compare-and-set from `no_change` to `done`). The issue on GitHub is left as it is.
  **Paths.** A run that already has a pull request waits for no paths (`pathsHeld` in
  `factory-watcher.ts`, triage's `busyPaths`): it has no implementer to start, and queueing it
  behind later runs let them merge first. With the factory's `holdPathsAwaitingApproval` setting
  (off by default) a run parked for a member's approval keeps its likely paths for
  `APPROVAL_PATH_HOLD_MS` (12 hours); a run that waits only for such runs has the wait reason
  `paths-awaiting-approval`.
  Every move is announced (`announceApprovalMove`): a comment on the pull request that says it is
  automated and that no person approved the new commit, the activity `factory.approval-moved` of
  the member who approved, and the run detail's "Merge approved at … moved to …". A comment that
  cannot be posted is logged and does not stop the merge.
- **Take over**: when the thread's **owner** follows up on a parked run's last thread after it
  parked (noted by `POST /api/threads/:id/message`), the run resumes from that step when the thread
  completes (when the factory is full, the run stays parked; a later completion of the follow-up,
  or a Retry, takes it over once a slot frees). A steer sharee's follow-up never does: it would otherwise move the flow toward a merge
  in the enabler's name. The note is in memory; after a restart use Retry.
- **Lost access**: if the enabler loses `steer`, the factory is turned off and their open runs are
  stopped (`factory.disabled_access_lost` audit).

## From a thread's agent

An agent in a project thread reaches the thread owner's factory through these tools of the `funny`
MCP server (openspec `factory-agent-tools`, `runtime/services/agent-factory-tools.ts`):

| Tool                             | What it does                                                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `funny_factory_runs`             | Lists the owner's runs in the thread's project: state, reason kind, the controls it offers, wait reason, risk, approval, its request. |
| `funny_factory_control`          | Retries or stops one run, through the board's control. The activity row names the thread.                                             |
| `funny_factory_request_approval` | Asks the member to approve a held high-risk merge. It never approves.                                                                 |
| `funny_factory_send_issues`      | Sends existing issues of the project's repository to the factory (flow: the one named, else the board's default), as the Issues tab.  |

A thread an automation started, or one that came from it, only reads: `factoryToolAccess` refuses it every
control, approval request and send, since an automation works on text nobody checked with nobody watching.

**An agent asks, a member approves.** The tools travel as data-channel types
(`data:factory_list_runs`, `data:factory_get_run`, `data:factory_control_run`,
`data:factory_request_approval`, `data:factory_submit_issues`, rule `refs`; executors in
`server/services/data-message-handlers-factory.ts`). A send goes through the same sender as the
Issues tab (`createIssueSender` in `trpc/ports/factory-port-queue.ts`): one `factory.send`
activity naming the thread (`implicit`), one `factory.issues_sent` audit record; it creates no
issue. The server takes the actor and the project from the thread's row
(`factory-agent-tools.ts` in `server/services/factory/`), re-checks the owner's `steer`, and has
no path from this channel to `approveMerge` or `approveSpec`: the control's action type never
names an approval. On a `needs_spec` run with a draft, `funny_factory_request_approval` creates a
request of kind `spec` for that draft's revision (stored as `spec:<revision>` in the request's
`sha` column), which expires when the revision changes or the run leaves `needs_spec`; the member
answers it with `approveSpec` on its card in the thread (`FactorySpecRequestCard.tsx`: the
run's stored draft for that revision, Approve / Decline for a member with `steer`). `funny_factory_run` returns the run's spec (questions, draft,
problem) and its approval.

`factoryToolAccess` decides where the tools are refused: a sandbox thread or runner (also refused
by type: the operations are declared `sandbox: 'never'` in the runner data operation catalog,
from which `data-scope.ts` derives `NEVER_FROM_SANDBOX_TYPES`), a read-only thread, a scratch thread, and
a thread the factory started. In a thread shared at `steer`, only listing works. Each refusal is
audited (`factory.agent_tool_refused`) and answered to the agent as a tool error.

An approval request is a row of `factory_approval_requests`, bound to one run and one commit, at
most one pending per run. It carries no text: the card in the thread
(`FactoryApprovalRequestCard.tsx`, a timeline card placed at the time the agent asked, kept after
the answer with the run's current state) and the marker on the board read the run. Its states are
`pending → approved | declined | expired` (`factory-approval-requests.ts`): approving the run
closes it as approved, `factory.declineApprovalRequest` declines it and leaves the run held, and
it expires when the run is held on another commit or leaves the hold. The server brings a request
in line with its run when the run is approved, retried or stopped, when the agent asks again, and
whenever requests are read. The agent learns the outcome from `funny_factory_runs`.

The run list an agent gets holds no text written outside funny: no issue title, no review text.

## The factory view

`/factory` lists every run of the caller's factories, as a list (the default) or a board
(openspec `factory-pipeline-board`; the choice is kept in localStorage, `funny:factory-view-layout`).
The search, project and state filters and the **Active** filter (hides `merged`, `no_change`,
`stopped`) apply to both.

- **Columns** (`components/factory-board/board-columns.ts`) come from the run's `state`, never from
  its thread's stage (which folds every active step into `in_progress`): Queue (`requested`,
  `queued`), Triage, Implementing (`working`, `fixing`), PR · Proof · CI (`pr_open`, `waiting_ci`),
  Review, Merging, Delivery, Needs a person (`needs_info`, `needs_spec`, `waiting_human`, `failed`, `no_change`, and any state
  the client does not know) and Done (`merged`, `stopped`, only the last 24 hours; older ones are
  counted and left to the list).
- **Done means delivered** (openspec `factory-delivery`): code is done when it reached its
  destination branch. **Delivery** holds the runs the SERVER marks as in delivery
  (`delivery` on every run view, `isFactoryRunInDelivery` in
  `@funny/shared/contracts/factory-run-vocabulary`: `waiting_human` with its pull request open and no
  reason, or a reason whose `FACTORY_RUN_REASON_DELIVERY` entry is true; a high-risk approval or a
  failed proof stays in Needs a person) and one card per lane in delivery (`LaneDeliveryCard`, the
  lane's `delivery` stage from `laneDeliveryStage` in `contracts/factory-lanes`: `collecting`,
  `building`, `needs_person`, `open`, `changes_requested`). A lane card holds the `merged` runs of
  that lane, folded, so they are not in Done until the lane's finish pull request merges; a run whose
  lane is not listed goes to Done. The card offers "Finish lane" (or "Update pull request" once
  the finish pull request is open) through the lanes list's action. The board never decides
  delivery itself, and the agent tools (`funny_factory_runs`) send the same `delivery`. The list
  layout has a `delivery` section between the active runs and the queue, and the run panel's
  steps end with a "delivered" marker (`factoryRunDeliveryStatus`).
- **Read-only**: there is no drag and drop. Only the server moves a run; the card carries the same
  PR / Retry / Stop controls as the list row.
- **Card**: the flow strip is `factoryRunSteps` (`lib/factory-run-labels.ts`) plus the review round
  and each agent step's provider / model / effort from `stepOptions`; the gate chips
  (`run-gates.ts`) are risk, the latest review (`factoryRunReviewLabel`), the regression proof and
  CI rounds, greyed when they are for an older commit than the head; the waiting line
  (`run-waiting.ts`) is the queue's `waitReason`, triage's questions, or the reason the server
  recorded in `failureReason` when the run parked or failed.
- **Limits**: with exactly one project selected, the Implementing and Review headers show the count
  against that factory's `stageLimits.implement` / `stageLimits.review` (else `maxConcurrent`), and
  Merge says one at a time per repository. Across projects there is no shared limit, so only counts
  show.
- The column layout is `components/board/BoardColumn.tsx`, shared with the thread kanban.
- **Clear queue / Stop all** (`components/factory-board/FactoryQueueActions.tsx`) sit in the
  toolbar and act on the projects the project filter keeps (every project with runs when it keeps
  all): one `clearQueue` / `stopAll` per project that has something to clear or stop. Stop all asks
  for a confirmation first.
- **Analytics layout** (`FactoryAnalytics.tsx`, the toggle's third layout, `?view=analytics`):
  the view's figures, as `MetricCard`s like the analytics view; the header shows none. First the
  health figures, then the integration figures.
- **Integration figures** (`FactoryIntegrationStats.tsx`, in the analytics layout): merge rate,
  time in the queue and to merge, CI rounds, red rounds, conflicts, agent fixes and merge queue
  batches, from `summarizeFactoryRuns` (`data/factory/metrics.ts`) over the filtered runs of the
  last 14 days (the view lists runs that ended within 14 days). The project settings no longer
  list runs or figures.
- **Run detail panel** (openspec `factory-run-detail`, `components/factory-board/run-detail/`): a
  board card, or a list row's details button, opens a popup named by the `run` search
  parameter (`/factory?run=<id>`, `use-selected-factory-run.ts`), so it can be linked; an id that
  is not listed clears the parameter once the runs have loaded. It is a view of the listed run, so
  it follows it live: header with the run controls and why it stopped, the flow, triage's decision
  (contract, questions or split), the regression proof, one entry per review verdict with its
  findings, risk and CI, and every agent thread (`thread-links.ts`: triage, implementer, one
  reviewer per review). The list row's title still opens the run's thread.
- **Health figures** (`FactoryHealthHeader.tsx`, `factory-health.ts`, in the analytics layout):
  over every listed run, not
  the filtered ones: in flight, needing a person, merged in 24 h, and over 7 days the first-pass
  review rate, merge holds and median time to merge (7 days, because the queue lists ended runs
  for 14). Above the layouts, one banner per project whose factory has an open incident
  (`ProjectFactoryIncident`, the same banner as the project settings, read from each project's
  factory settings), or is paused by its member's account usage limit
  (`FactoryAccountLimitBanner`, with Resume now), or starts nothing new because of that account's
  5-hour usage (`FactoryAccountUsageBanner`). While an incident's checks run again its
  banner names them, and offers to close it only when new issues wait for the answer.
- **Step timings** (openspec `factory-step-timings`): the run lists (`factory.queueRuns`,
  `factory.runs`) carry `stepTimings`, each flow node execution (step, visit, attempt, status,
  start, end) read from the workflow journal `workflow_node_executions` in one batched query of
  its small columns (`services/factory/runs/factory-step-timings.ts`); other answers that return a run
  leave it out. A card says how long the run has been in its current step, or waiting for it
  (no execution of the step yet: its slot, such as the merge lane); the panel shows a timeline
  with the waits between executions; the Triage to Merge column headers show the median time in
  the stage over 7 days, for the built-in flows' node ids (`step-stage.ts`). The engine writes an
  execution once its slot is granted, so a slot wait shows only as the gap before the step, and a
  run reopened from scratch has its journal, and so its timings, cleared.

## Lanes (parallel feature branches)

A factory can work on several long-lived feature branches in parallel (openspec `factory-lanes`).

- **Convention and two labels**: an issue joins a lane when it carries **both** the factory's own
  label (for example `ready-for-agent`, in automatic mode, or when sent manually) **and** a lane
  label matching `laneLabelPrefix` (default `lane:`, so `lane:<name>`; factories saved before
  migration 141 keep `feature:`). Carrying only `lane:<name>` without the factory label never
  admits the issue or creates a lane. The lane's branch is `<laneBranchPrefix><name>` (default
  `lane/<name>`); a branch that an active lane of another factory of the same project uses is
  refused with `lane-invalid` (`branchOfAnotherFactory`). Both prefixes live on
  `factory_settings` and are fixed while the factory has lanes, as is **Merge into**. Two lane
  labels park the issue in the queue with `lane-ambiguous`; an invalid name, a branch matching
  **Merge into** or the repository's default branch, or a branch GitHub cannot create parks it with
  `lane-invalid`.
- **Frozen base**: at admission, the server resolves the lane (`resolveLane`), creates the
  `factory_lanes` row and missing branch from **Merge into** if needed, inspects repository
  workflows for `pull_request` / `push` filters that exclude the lane branch (`ci_warning`), and
  freezes the branch on the run (`factory_runs.base_branch` and `factory_runs.lane`). Each lane
  holds its own merge concurrency group (`merge:<repo>:<lane branch>`), so two lanes merge in
  parallel.
- **Sync and merge-commit requirement**: `factory-lane-sync.ts` keeps active lanes up to date with
  **Merge into** (`idle → merging → checking | resolving → checking → idle`, with `needs_human` on
  unrecoverable errors or after three conflict-resolution attempts). The watcher starts a sync when
  **Merge into** has moved and at least an hour has passed since the last sync start (and **Merge
  into** has no open sentinel incident); a member can also trigger **Sync now** or **Retry sync**
  (`factory.lanes.sync`). Clean syncs open a `factory/sync/<name>` pull request into the lane and
  merge it with the **`merge`** method (holding `merge:<repo>:<lane branch>`) so git records both
  parents; if the repository disables merge commits, the sync moves to `needs_human` with the
  reason. Checks that a GitHub limit kept from running (Actions budget, artifact storage,
  billing) are not handed to the agent: the sync stays in `checking`, names the limit in the
  lane's `sync_error`, re-runs the failed jobs every 15 minutes, and goes on once they have a
  verdict; after a day it moves to `needs_human`. Syncs do not consume issue-stage concurrency
  slots, and every transition records a `factory.lane_sync` activity. A sync is not a run, so the
  factory board shows the lanes whose sync is under way or stuck in a strip above the runs
  (`FactoryLaneSyncStrip.tsx`, fed by `factory.queueLanes`), with the error, the sync pull
  request and **Retry sync**. The same strip shows a lane as **Ready to merge** once a run merged
  into it, none is still open, its sync is at rest and it has no final pull request
  (`readyToFinish`, computed in `factory-port-lanes.ts`), with **Finish lane**; after that, the
  link to its final pull request.
- **Cross-branch dependencies**: `factory-dependencies.ts` checks whether a blocker merged on
  another branch (its `merge_sha`, read once from GitHub and stored on `factory_runs.merge_sha`) is
  already contained in the candidate's base branch. Until it is, the candidate waits with
  `blocker-on-other-branch`, and `factory-stacking.ts` never stacks across different base branches.
- **Closing a lane run's issue**: GitHub only auto-closes issues on merges into the default branch.
  When a run whose base is a lane branch merges, the server closes its issue and posts a comment
  naming the lane branch (unlaned runs are untouched; a refused close is recorded without failing
  the merged run).
- **Finishing a lane**: `factory.lanes.finish` (Settings > project > Factory > **Finish lane**)
  refuses while any run of the lane is in flight, starts a sync if the lane is behind, and opens a
  pull request from the lane branch into **Finish into** (`factory_settings.lane_finish_branch`,
  migration 145; empty: **Merge into**) listing the lane's merged issues with a note
  that a person merges it (`finish_pr_number`, `factory.finish_lane` activity). When the watcher
  sees that pull request merged, it marks the lane `finished` (compare-and-set from `active`),
  stops its syncs, and routes any later issue naming that lane to **Merge into**.
- **Finish into lacking the lane's base**: when **Finish into** does not contain the branch the
  lane started from (a lane cut from `main` finishing into a `qa` that lacks `main`), a pull
  request from the lane would carry every commit of that base. "Finish lane" then picks only the
  lane's own commits (not its merges of the base) onto `factory/finish/<lane>`, cut from **Finish
  into**, on GitHub (`cherryPick` in `github/factory-lane-picks.ts`: GitHub has no cherry-pick
  endpoint, so each pick is a merge onto a commit with the branch's tree and the picked commit's
  parent), each with the `(cherry picked from commit …)` line of `git cherry-pick -x`, and opens
  the pull request from there. The picks are made on `factory/finish-build/<lane>` and the
  published branch is then moved to it in one push (`publishFinishBranch`): cutting the published
  branch again at **Finish into**'s head would leave its open pull request without commits, and
  GitHub closes it (a rebuild after review fixes closed goliiive #2183 and opened #2410). A rebuild
  of an open finish pull request keeps that pull request and rewrites its description. A pick that
  conflicts goes to an agent (`finish_state`
  `idle → resolving`, migration 152; `lanes/factory-lane-finishing.ts`): a thread on the enabler's
  runtime, on the build branch, picks the remaining commits with `-x` and settles the conflicts; the
  watcher publishes it and opens the pull request once it carries every commit (read from those
  lines). The thread's worktree starts from the remote build branch (it holds the factory's own picks),
  and before a lane's agent starts (finish or sync) the factory removes the idle worktrees of
  earlier threads that still hold its branch (`freeLaneBranch`): one with uncommitted files is
  kept and the start fails naming it; one with commits no remote has loses its folder only.
  Three turns or three hours, then `needs_human`: a person settles it on the same branch (with
  `-x`) and asks for "Finish lane" again, which uses a branch that already carries every commit.
- **Finish pull request description** (`lanes/factory-lane-finish-report.ts`): written in the
  `pr` template's sections so a reviewer sees, fix by fix, what proved each one. When it opens,
  the server writes per issue the **Evidence** section of that issue's own lane pull request
  (`## Evidence`, or an older `How it was tested` / `Cómo se probó`; "No evidence section in #N"
  when there is none), whether each pick carries its lane commit unchanged (patches compared
  without hunk headers, `normalizedPatch`) and the areas the diff touches. Two parts follow on
  the watcher's tick, each replacing a block marked by HTML comments whose attributes are their
  state (`<!-- funny:ci state=pending -->`): the head's checks once every one ended (written
  again after a new head), and a read-only analysis agent (`laneFinishAnalyst`, launched like
  the reviewer) that reads `git diff origin/<into>...HEAD` and answers the Summary tree, a
  `## Review` of the lane as a whole on two axes, Spec and Standards (whether the
  fixes still work together, and the standards), and the Merge Danger (door, blast radius, risks by area) as a json block
  (`laneFinishAnalysisSchema`). One attempt, one hour; without a usable answer the server's text
  stays. A person who removes a block or rewrites the description takes that part over.
- **Finish into**: a lane still starts from and syncs with **Merge into**; only its final pull
  request targets **Finish into**. With **Merge into** `master` and **Finish into** `qa`, fixes cut
  from production collect on the lane and land on QA together. It is not fixed while lanes exist,
  and a lane's branch may not be it (`lane-invalid`). Issues without a lane label still merge into
  **Merge into**.
- **Branches chosen at the send** (D13): the send dialog's branches go with that send
  (`route` of `factory.submitIssues`, kept on the queued runs as `factory_runs.requested_route`,
  migration 146), never to the settings. Without a lane, the run's base is the chosen branch. For
  a lane the send makes, the lane is cut from the chosen **Starts from** and keeps it and
  **Finish into** on its row (`factory_lanes.base_branch`, `finish_branch`; null: the factory's
  settings): it syncs with its own base and finishes into its own branch, then the factory's
  **Finish into**, then its base. A send does not change the branches of a lane that exists; a
  send naming a branch GitHub does not have is refused.
- **Changing a lane's branches** (`factory.lanes.setBranches`, `settings/factory-lane-branches.ts`,
  the pencil of a lane in the factory view's **Factory lanes** dock, `LaneBranchesEditor.tsx`):
  a member with `steer` sets that lane's own base and
  finish branch (empty: back to the factory's setting). Refused once the lane is finished, while
  its finish pull request is open, for the lane's own branch, another lane's branch, a sync
  scratch branch or a branch GitHub does not have. The finish branch may change in any sync state.
  A new base only while the sync is `idle`: the compare-and-set (`setBranches`) clears
  `last_synced_base_sha` and `sync_started_at`, so the next tick merges the new base into the lane
  through the usual sync pull request (or finds it there already). Whatever the new base has that
  the old one did not comes into the lane with it. Audited as `factory.lane_branches_changed`.

## Enable gate and guided flow setup

Turning a factory on (from off or absent) validates its configured flow through `validateFlow`
(openspec `factory-flow-bootstrap`, D1):

- **Proof-ready** (`ok: true, proofReady: true`) — saved and enabled.
- **Not proof-ready** (`ok: true, proofReady: false`) — refused (`409 flow-not-ready`).
- **Invalid flow** (`ok: false`) — refused (`409 flow-not-ready`) with the flow's problems.
- **Repository unreadable** — refused (`503 flow-not-checked`).

Saving other fields of an already enabled factory does not re-check. When a flow loads cleanly but
is not proof-ready, the factory settings offer **Generate configuration** (`factory-flow-setup.ts`,
`factory_flow_setups`, D4):

1. **Detect** — creates an idle `factory-setup` worktree thread on the member's own runner from
   `origin/<default>` (never another user's runner), runs deterministic stack detection
   (`detectTestStack` in `@funny/core`), and sends the built-in setup prompt with the facts and
   starting flow file.
2. **Verify** — when the setup thread completes, the server checks that only `regression_proof`
   changed (`checkOnlyRegressionProofChanged`), parses the YAML, checks `isProofReady`, and runs a
   runner verification job in a clean temporary worktree at the setup's `base_sha` (discarding any
   other edits the agent made). Each rule must pass its passing canary, fail its failing canary by
   assertion, pass an existing non-infrastructure repository test, and pass a two-file run naming
   both files. Rejected rules are pruned.
3. **Confirm or PR fallback** — only the member who started the setup can confirm the exact file
   shown (`proposedFileSha`), or choose the explicit opt-out (`require_regression_proof: false`,
   also offered on a failed setup). The runner commits only the flow file (and unchanged copies of
   the built-in prompt files when starting from a built-in flow) and pushes `HEAD:refs/heads/<default>`
   without `--force`. If branch rules reject the direct push (`push_rejected`), the member can open
   a pull request from the setup branch (`pr_open`); the factory stays off until the file lands on
   the default branch.

## Factory definition file (`.funny/factory.yaml`)

An optional `.funny/factory.yaml` on the default branch supplies team-wide defaults for definable
factory settings (openspec `factory-definition-and-measurement`, D2; guide in
`docs/guides/factory-definition.md`). The pure `definition` module (`services/factory/definition/`)
parses and validates the file against a strict schema (ignoring `x-` keys and refusing member-only
switches: `enabled`, `mode`, pull request comments) and resolves effective values with
`resolveFactorySettings`: **member override** (`factory_settings.overridden_fields`) >
**repository default** > **built-in default**.

- The watcher loads `.funny/factory.yaml` from the default branch (at the tick's shared head) on each enabled tick before
  admission, records `definition_commit` on admitted runs, and blocks new admissions (while letting
  in-flight runs finish) if the file is invalid.
- `factory.dropOverride` (`projectProcedure('steer')`) removes one field from `overridden_fields`
  so the repository's default applies from the next admitted run. The factory settings screen
  (`ProjectFactoryDefinitionCard.tsx`) shows each field's source and any validation errors.

## Stage environment (`stages.<step>`)

`.funny/factory.yaml` may give a writable step a secret allow-list (`secrets`, applied in
`resolveThreadSecrets`) and a host allow-list (`network.allow`), sent with the step's agent start
(`networkPolicy`) and enforced by the runner's sandbox: Claude with `strictAllowlist`, Codex only
for an empty list; any other case refuses the step (`canEnforceNetworkPolicy`), never starts it
open (guide: `docs/guides/factory-definition.md`). When the step ends, the hosts the sandbox
refused it (`refusedConnectionsIn`, `@funny/core/agents`, read from the stored tool results by
`refusedConnectionsSince`) are recorded on its step options (`refusedHosts`), shown in the run
panel's Flow tab and by `funny_factory_run`, and appended to a failed step's reason.

The environment lives in one column, `threads.stage_environment`, that no runner can change
(`runner-thread-updates.ts`) and no browser can set. `engine/factory-stage-environment.ts` reads the
stages when a run starts (a resumed run reads the commit it recorded; a file that cannot be read
starts no agent), sends the stage's environment with the launch, checks that the created thread holds
it, and rewrites it before the follow-up of a later step that has limits of its own (a step without
them keeps the thread's; `<node>.before_retry` and `<node>.on_reject` steps have their node's). `resolveThreadSecrets` filters by it, and the
runner reads the hosts at every start through `stageNetworkOf` (`thread-context.ts`). A value that
cannot be parsed allows nothing.

## Declared gates (`approval` steps)

Factory flows may declare `approval` steps before `merge` with deterministic `when` conditions
(openspec `factory-definition-and-measurement`, D4). Flow validation refuses `approval` steps
placed after `merge` or using free-text `when` prose.

- State is stored in `factory_gate_answers` (`services/factory/gates/`) with a compare-and-set
  state machine (`open -> approved | rejected | timed_out`), so concurrent answers settle exactly
  once.
- Only a member's browser session can answer via `factory.answerGate` (`projectProcedure('steer')`,
  never exposed to agent MCP tools), passing `expectedSha` when the gate was opened against a pull
  request head commit. An approval also needs the pull request to be at that commit now: the server
  reads its head, points the gate at a new one and refuses (`head-moved`, the member answers again),
  and refuses when the head cannot be read (`head-unknown`). A rejection needs neither.
- While a gate is open the run stays in flight with the `gate` reason (`waiting at gate <step>:
  <message>`, `@funny/shared/contracts/factory-run-vocabulary`), listed under Needs a person
  (`isFactoryRunAtGate`). Answering is not a run control, so a run at a gate offers only `stop`,
  and `funny_factory_run` lists the open gates (`openGates`: step, visit, message, commit, when it
  closes) with no way to answer them.
- The step's output is `{ answer: "approved" | "rejected", comment }`
  (`<step>.json.answer`, `<step>.json.comment`; the YAML compiler's `approvalEngineNode`). A
  rejection goes on only when a later step's `when` reads the gate and holds for the rejection;
  that step (and any agent step that depends on the gate) gets the member's comment in its prompt
  as their restated request (`SpawnAgentOpts.memberRequests`). With no such step, or when nobody
  answers within `timeout_ms`, the gate parks the run (`waiting_human`) with `gate-rejected` (the
  comment) or `gate-timed-out`, which offers retry. Guard the steps after a gate on its answer:
  an unconditioned step runs after a routed rejection too. Each visit of a loop asks again
  (`visit`).

```yaml
- id: confirm-schema
  depends_on: [review]
  when: "review.json.verdict = 'pass'"
  approval: { message: 'The migration drops a column. Approve?' }
- id: rework
  depends_on: [confirm-schema]
  when: "`confirm-schema`.json.answer = 'rejected'"
  spawn_agent: { prompt: 'Change the migration as the member asked.' }
- id: merge
  depends_on: [confirm-schema]
  when: "`confirm-schema`.json.answer = 'approved'"
  merge: {}
```

## Scorers (`.funny/scorers/<slug>/scorer.md`)

Post-merge LLM-as-a-judge scorers (`services/factory/scorers/`, openspec
`factory-definition-and-measurement`, D5; guide in `docs/guides/factory-scorers.md`) grade settled
runs asynchronously against repository rubrics on the default branch.

- Claims are atomic per `(run_id, scorer_name)` in `factory_scores` (`ON CONFLICT DO NOTHING`),
  sampling is deterministic from `(runId, scorerName)`, and daily scorer threads are capped per
  factory (`DEFAULT_DAILY_SCORER_CAP = 20`).
- `landing` and `admission` do not import `scorers` (enforced by `fitness:factory-modules`): a
  score never gates admission, review, or merge. `engine` imports it only for the watcher's
  `scoring` phase (`engine/factory-scorer-sweep.ts` → `scorers/scorer-sweep.ts`, openspec
  `factory-outcomes-over-time`, D7): one scoring thread per factory, none while the enabler's
  account is paused, no concurrency slot; the thread id is stored on its claim and adopted after a
  restart; a thread that cannot start or does not answer in 2 hours is a `failed` score, never
  retried. A scorer declares the `outcomes` it grades (`merged` by default; `failed`, `stopped`,
  `no_change` after 24 hours ended), runs of the last 14 days only, and a score is keyed by
  `(run, scorer, graded_state)` (migration 188). Scores surface as per-scorer pass columns in
  the outcome breakdown (`factory.outcomes`) and the series, merged and not merged apart.

## Outcome breakdown

The `outcomes` module (`services/factory/outcomes/`, openspec `factory-definition-and-measurement`, D1)
computes rolling-window outcome figures (`7`, `30`, or `90` days) over all runs stored for one
factory, independent of run-list filters or pagination, exposed through the `factory.outcomes`
tRPC procedure (`projectProcedure('view')`, scoped to the caller's own factory) and rendered in
the factory view's analytics layout (`FactoryOutcomeBreakdown.tsx`):

- **Group key:** `(step, provider, model, flow version)`, where `flow version` is `flowCommit` for
  repository flows and `flowBuildVersion` (the server's build version recorded when the run starts)
  for built-in flows.
- **Attribution rule:** step-level figures (median completed step duration from
  `workflow_node_executions`) belong to that step's group. Run-level figures (runs merged, median
  time to merge, first review pass rate, mean `agentFixes`, red CI rounds) are attributed to the
  run's implementing step (the first `implement` or `continue` step in `stepOptions`).
- **Read-only roles:** `triage` and `review` record their resolved `provider`, `model` and `effort`
  on `roleThreads` when launched, getting their own groups with durations and verdict counts. Older
  runs without recorded role agents appear under `"Not recorded"` (`provider = null`, `model = null`)
  and are never mixed into per-agent rows.
- **Cost (openspec `factory-outcomes-over-time`, D1/D2):** a run's cost is the sum of
  `threads.cost` over its implementing and role threads (`threadsOf`; scoring threads are not
  among them), written to `factory_runs.cost_usd` (migration 186) by `recordRunCost`
  (`runs/factory-run-cost.ts`) whenever a write ends the run (`afterStateWrite`, `stopMany`,
  `markSplit`), so it survives the deletion of its threads; a retried run that ends again
  overwrites it with the new, cumulative sum. A sum of zero is stored as null ("not recorded")
  and left out of the figures. At server start `backfillEndedRunCosts` fills ended runs whose
  column is null from the threads that still exist (compare-and-set on `cost_usd IS NULL`). A
  run that has not ended is summed live at read. Implementing groups show the total cost (with
  the number of runs with a cost), the mean cost per run and the **cost per merged run**: the
  total cost of the group's runs with a cost, merged or not, divided by those of them that
  merged (null, never zero, when none merged). Role groups show the total and mean cost of that
  role's threads that still exist. The run detail shows the run's cost under its threads.
- **Waits for a person (D4):** from the gate outcome records of each implementing group's runs
  (`readGateOutcomesForRuns`, `outcomes/person-waits.ts`): a holding record (`fail`, `hold`,
  `sent_back`) resolved by `person`, or still `open` on a run that is parked, on hold or ended,
  is one wait. The breakdown shows the mean waits per run (with the number of runs that have a
  record), the median time the person-resolved holds lasted, and the merged runs nobody acted
  on beside the merged runs. A group whose runs have no record at all shows them as not
  recorded.

### Figures per period (openspec `factory-outcomes-over-time`, D3)

- **`factory.outcomes`** takes either `windowDays` (7, 30 or 90; 30 by default) or `period`
  (`week` | `month`) with `start` (any instant inside the period), never both
  (`factoryOutcomesInputSchema`, `outcomesSelectionOf`). For a period the response has
  `windowDays: null` and `range`.
- **`factory.outcomeSeries`** (`{ projectId, period, count }`, at most 26 weeks or 12 months,
  `projectProcedure('view')`, the caller's own factory) answers one row per period, oldest first,
  ending with the current one (`readFactoryOutcomeSeries` → the pure `summarizeSeries`).
- **Bucket rule:** a run belongs to the period it **started** in, an ISO week from Monday or a
  calendar month, both in UTC (`@funny/shared/contracts/factory-outcome-periods`). A run that
  failed has no merge time, and a period's figures must include its failures; the rolling windows
  select by start time too. Each period is summed with the same per-run arithmetic as an
  implementing group of the breakdown (`summarizeRunSet`), and names the flow versions and the
  implementing models that ran in it. A period without runs is present with `empty: true` and
  `figures: null`, never zeros.
- **Open mark:** a period is `open` while it is the current period, while any of its runs has not
  ended, or while any of its merges is still inside its durability watch; its figures are shown
  with the mark.
- **Client:** the breakdown's window selector offers Week and Month with a period picker
  (`OutcomeSelectionPicker`), and the factory analytics show an "Over time" table
  (`FactoryOutcomeSeries`) with the open badge. Nothing is stored per period: the series is
  computed at read.

### Merge durability (openspec `factory-outcomes-over-time`, D5/D6)

What a merged run's change became in the 14 days after its merge, so the figures show merges that
did not hold and not only merges. Module `durability` (`services/factory/durability/`, imports only
`host`), table `factory_merge_checks` (migration 187, one row per merged run, deleted with it).

- **Machine:** a watch is inserted `watching` (insert-if-absent), then leaves it once by
  compare-and-set for `regressed` (the first signal) or `held` (the 14 days ended with none); both
  are final (`MERGE_CHECK_TRANSITIONS`, listed in `docs/architecture/state-machines.md`).
- **Sweep:** `engine/factory-durability-sweep.ts`, the watcher's `merge durability` tick phase.
  Each tick starts a watch for the factory's runs merged in the last 14 days that have none (this
  is also the backfill at deploy: older merges are never watched and count in no figure), then
  checks the watches that are due: at most once an hour each, and once more after their 14 days
  (a server that was down judges only signals inside the window). A host error leaves the row
  `watching` for the next hour.
- **Signals** (`signalOf`, only after the merge and inside the 14 days; with several, the first of
  `reverted`, `reopened`, `follow_up`): `reverted`, a commit on the branch the run merged into
  whose message says `This reverts commit <merge sha>` (git revert) or `Reverts <owner>/<repo>#<pr>`
  (GitHub's revert button); a hand-made undo is not recognized. `reopened`, the run's issue
  reopened. `follow_up`, an issue (never a pull request) opened after the merge that references
  the run's issue or its pull request; a weak signal, reported apart. A run without an issue is
  watched for `reverted` and for a `follow_up` of its pull request.
- **GitHub requests:** through the host ports `IssueTracker.activitySince` (the issue timeline,
  `GET /repos/{repo}/issues/{n}/timeline`, its first 100 events: `reopened` and
  `cross-referenced`) and `CodeHost.commitsSince` (`GET /repos/{repo}/commits?sha=&since=`, one
  listing per watched branch per sweep). With the App token capped by the enabler; about two
  timeline reads per watched run and one commit listing per branch each hour (some 60 requests an
  hour with 30 merges watched).
- **Readers only:** the breakdown and the series show, for merged runs, how many are watching,
  held and regressed by signal, and the share that held over the ended watches
  (`durabilityFiguresOf`); a run's view carries `mergeCheck` (the board's run detail, "After its
  merge", links the issue or commit) and `funny_factory_run` returns it. **No gate reads the
  result**: `landing`, `admission` and the merge never import `durability` (`fitness:factory-modules`),
  and a result never reopens, retries or relabels a run, its issue or its pull request. A factory
  the watcher stops ticking (disabled with no work left) stops being checked.

## Run findings (openspec `project-orchestrator-tools`)

The agent implementing a run reports what it noticed outside its ticket (a bug elsewhere, a flaky test, debt, a follow-up) with `funny_factory_report_finding`, listed only to that thread (`canReportFindings` in `runtime/services/thread-context.ts`) and allowed from its own sandbox. The first prompt of every implementing step's thread ends with a fixed paragraph: report, do not fix, keep working (`FINDINGS_INSTRUCTION`, `engine/factory-action-provider/shared.ts`). The server finds the run from the stored thread (`findingReportAccess`, `engine/factory-finding-tools.ts`: a thread the factory started that is among the run's `threadIds`, never a read-only role thread), bounds 10 per run, title 120, detail 2,000 and 10 paths.

- **Store**: `factory_run_findings` (migration 190), written only by `runs/factory-run-findings.ts`. A finding is `open`, `issue_opened` or `dismissed`; claiming, settling, releasing and dismissing are compare-and-sets from the stored state.
- **Becoming an issue**: `funny_issue_create` with `findingId` claims the open finding, opens the issue with a line naming the run and its pull request, then writes the number. A lost claim answers with the number already there; a failed open releases the claim. One call, so two orchestrators never open two issues for one finding.
- **Dismissing**: a member on the board (`factory.dismissFinding`, `steer`, audited `factory.finding_dismissed`) or an owner's thread with `funny_factory_dismiss_finding` (a run control's access), with a reason.
- **Where they show**: the run view an agent reads (`funny_factory_run`, between nonce markers as another agent's report) and the board's run detail (`run-detail/RunFindings.tsx`, `factory.findings`).
- **No gate reads a finding.** Admission, review, the merge gate, the merge and the run's state never import the store (`factory-findings-no-gate.test.ts` lists who may), so a run with open findings merges as it would without them, and `scripts/factory-gate-audit.ts` is unchanged.

## Run wake (openspec `project-orchestrator-tools`, D7)

A thread follows its owner's factory runs with `funny_factory_subscribe` (`runIds` or every run, `hours` default 24 up to 168, `wakes` default 50 up to 200; subscribing again replaces it; `funny_factory_unsubscribe` ends it). Access is the factory tools' `list` rule; never from a sandbox runner (`data:factory_subscribe` / `_unsubscribe`). One row per thread in `factory_run_wakes` (migration 191), written only by `runs/factory-run-wakes.ts`. The answer lists the covered runs that already wait for a person: only what happens after subscribing wakes the thread.

- **Events, from stored rows** (`engine/factory-run-wake-events.ts`, pure): `factory_runs` keeps no time of a state change, so the subscription keeps each covered run's state key (`live`, `waits:<state>`, `ended:<state>`) and a change to an ended or parked state is an event; a gate opened and a finding reported are events by their time after the subscription's `cursor`.
- **The `run wakes` tick phase** (`engine/factory-run-wakes.ts`, after the factory's measures): an idle thread (not `running`, `waiting` or `pending`) gets one follow-up listing every event since the last one; a busy thread keeps them for after its turn. The wake is claimed first with a compare-and-set on the stored cursor and wakes left, so several server processes deliver it once, and a failed delivery (runner offline) puts the claim back for the next tick. A subscription past its lifetime or out of wakes gets one last wake saying it ended; an archived thread's ends silently. The phase also releases finding claims older than ten minutes that never got their issue's number.
- **Delivery**: `postThreadFollowUp` on the owner's own runner, as a thread-message delivery with `source: 'factory'`: saved with the `factory` author (shown "From the factory", never as the owner's typing), queued while a turn is open, never a shell escape, slash command or answer to a question. The browser route refuses the field (`refuseForgedThreadMessage`). The text is a server template: run ids, issue numbers, states and kinds, never issue text.

## Gate outcomes (harness audit)

Openspec `factory-gate-outcomes`. The outcome breakdown above compares agent configurations; this
records the factory's **gates**, to tell which earn their time and cost. One row in
`factory_gate_outcomes` (migration 180, deleted with its run) per decision a gate makes on a run:
`triage`, `spec`, `admission` (a wait on other runs' files), each `ci` round, each `review` verdict,
each `regression_proof` (`waived` when reused or carried), the `risk` class of the commit to merge,
each `merge` hold or send-back, each `integrate` round that merged the base, and each `pr_comments`
triage. A row names the commit judged, the outcome (`pass | fail | hold | sent_back | waived`), a short
reason, the deciding agent thread and its cost, and its `mode` (always `enforce`; `shadow`, a gate that
records but does not hold, is reserved).

- **One writer:** `runs/factory-gate-outcomes.ts`. Steps reach it through `record.gates` (`decided`,
  `resolved`) on the `record` capability; the queue (`factory-runs-queue.ts`), the approvals, the
  spec control and the PR comment watch call `noteGateOutcome` / `noteGateResolution` directly. A
  failed write is logged and never changes the run; no gate reads the table.
- **Resolution:** a holding row (`fail`, `hold`, `sent_back`) is `open` until the run gets past the
  gate, then `resolved` once, by compare-and-set, with who did it and the commit it carried on with
  (`resolveGate`, pure): the same gate passing on a new commit is `agent`, on the same commit
  `automatic`; a member's approval, retry or take-over is `person`; an admission and the merge are
  `automatic`. A run that ends without getting past leaves the row `open`.
- **Audit:** `bun run factory:gate-audit --project <id> [--days N]` (read-only, SQLite) prints
  per gate the decisions, holds, who resolved them (`person, unchanged`: the gate only added
  waiting), the median time held and the agents' cost (`summarizeGateOutcomes`, `outcomes/`).
  Abbacchio gets the counter `factory.gate_outcome` (gate, outcome); per-event streams stay there.

## Security boundaries

- Every thread, follow-up and stop is the enabler's, on their own runner or sandbox
  (`withRunnerFor`), never another user's.
- GitHub calls use the deployment's GitHub App token for the repo, capped by the enabler's own
  access; a read-level enabler cannot merge. A merge happens only on green checks and does not
  bypass branch protections.
- An agent never approves a merge. A thread's agent can retry or stop the owner's runs and ask for
  an approval; the approval itself needs the owner's browser session and names the commit shown.
- The flow is read only from the default branch; issue text is not inlined into prompts (the agent
  reads the issue by URL).

Possible improvements not yet implemented (orphaned-worktree sweep, metrics, …) are
listed in [issue-factory-improvements.md](issue-factory-improvements.md).
