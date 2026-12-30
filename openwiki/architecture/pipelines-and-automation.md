# Pipelines, review/fix stages, and automation

funny has two distinct "multi-step automation" systems that are easy to confuse. This page separates them.

## 1. The post-commit review/fix pipeline (in-app)

Documented in [`docs/architecture/pipeline.md`](../../docs/architecture/pipeline.md): an automated code review and fix loop that runs after every git commit inside a thread, using AI agents to review changes and iteratively fix issues.

```mermaid
flowchart LR
    A["Stage 0: Pre-commit auto-fixer\n(autoEdit, same worktree)"] -->|commit succeeds| Done
    A -->|hook fails, auto-fixable| A
    Commit["git commit"] --> A
    A --> R["Stage 1: Reviewer\n(read-only, own worktree)"]
    R <--> Cor["Stage 2: Corrector\n(write, own worktree)"]
    Cor -->|loop until clean| R
    R -->|approved| Done2["Done"]
```

**Key design principle:** every stage runs in its **own git worktree**, so multiple agents (and their review/fix stages) never collide on a checkout. Without this, a reviewer/corrector stage running against a parallel agent's shared working directory could apply a patch while that agent is still writing to it. Each stage thread is visible in the sidebar with its own status, and the parent thread keeps working while the pipeline runs in the background.

This pipeline is implemented via `packages/runtime/src/services/pipeline-manager.ts` and `packages/runtime/src/pipelines/yaml-loader.ts`. The pipelines use the generic `@funny/pipelines` engine (graph execution, JSONata expressions, Mustache templating) and define domain concepts (agents, git, commands) through the `ActionProvider` interface: the YAML compiler, the provider contract and approval gates live in `packages/workflows/src/compiler/` (`yaml-compiler.ts`, `action-provider.ts`, `approval.ts`), and `packages/runtime` supplies the agent/git/command actions.

## The engine: graphs, loops, joins, groups and the journal

`@funny/pipelines` runs every pipeline as a graph on a ready-queue scheduler (`packages/pipelines/src/scheduler.ts`, rules in `graph.ts`). Its public API is Promise-based (`runPipeline`); Effect is used inside for interruptible nodes, retry backoff and waits.

- **Graph.** A node starts as soon as its dependencies have finished, up to `maxConcurrency` at a time, so a slow branch never holds an unrelated one. In code, a pipeline where no node declares `dependsOn` is a chain in declaration order. In YAML, `depends_on` defaults to `[]`, so a node without it is a root and runs in parallel with the other roots: write `depends_on` to order steps. A node reads its dependencies' result (merged in declaration order when it has several), never "whatever finished last".
- **Joins** (`trigger_rule`). `all_success` (default): no dependency failed. `all_done`: every dependency finished, whatever the result. `one_success`: as soon as one succeeded. A node whose rule can no longer be met is skipped, and that skip propagates to `all_success` dependents; a node skipped by its `when` guard counts as done.
- **Failure.** `on_error: fail` (default) stops new nodes, aborts the nodes still running in other branches and waits for them (`stopGraceMs`) before reporting the first failure; cancelling a run does the same and returns `outcome: 'cancelled'`. `on_error: continue` marks the node failed and lets the joins decide, so a dependent on the default join (`all_success`) is skipped; before the graph engine the failure was swallowed and dependents ran. Give the dependent `trigger_rule: all_done` to keep that behavior. The parser warns about a dependent of a `continue` node that declares no `trigger_rule` (`packages/workflows/src/warnings.ts`); a warning blocks nothing: the editor shows it, the workflow API returns it as a diagnostic with `severity: 'warning'`, and the runtime and factory log it on load. Nodes must honor their `AbortSignal`: interrupting a wait cannot stop an arbitrary Promise.
- **Loops.** `loop` may sit on several nodes. A loop on X repeats its region, every node on a path from `loop.back_to` (X itself by default) to X, until `until` holds after X succeeds; after `max_iterations` visits X fails with "loop exhausted". Regions must be nested or disjoint, and a node outside a region that depends on it waits for the loop to exit. Each execution is identified by its visit path (`"2.1"`: second visit of the outer loop, first of the inner one).
- **Concurrency groups** (`concurrency: { group, limit }`). The node waits for a slot of the group, across every run of the host, after its `when` passes, reported as the node state `waiting_slot`, and holds it until its work has stopped (retries included). The group may use `{{inputs.*}}` only (e.g. `merge-{{inputs.repo}}`, one merge at a time per repository). A limit-1 group may batch: the first waiter leads and settles up to `max - 1` members, whose nodes do not run (`packages/pipelines/src/gate.ts`). Runtime, orchestrator, harness and scheduler share the in-memory FIFO gate of the process (`defaultConcurrencyGate`).
- **Journal and resume.** With a `Journal`, every node execution is recorded (`packages/pipelines/src/journal.ts`, `replay.ts`). A run that starts again skips executions recorded as succeeded (using their recorded output, so `when` / `until` follow the same path) and re-runs an unfinished one with `resume.recorded`, so the action can adopt the work it started. Only the server's two hosts (the issue factory and workflow runs, section 2) keep a journal; the other hosts run without one and do not resume after a restart.
- **Called workflows** (`pipeline: { name, inputs }`). A called workflow runs inside its caller's node. It is cancelled with its caller, waits for the same concurrency groups and, on a host with a journal, is recorded in it as `<run>/<node>/<visit>`, so a resumed run repeats nothing inside the call. A retry of the calling node is a new call (`~2`, `~3`). A step reads what the called workflow's steps gave as `<node>.output.<called node>`.

  ```yaml workflow
  name: ship
  inputs:
    message: { type: string, required: true }
  nodes:
    - id: check
      run_command: { command: bun test }
    - id: save
      depends_on: [check]
      pipeline:
        name: commit
        inputs: { message: '{{message}}' }
  ```

- **Structured answers** (`output_format`, `packages/workflows/src/output-format.ts`). The JSON object an agent step must answer with, in a subset of JSON Schema: `type`, `properties`, `required`, `items`, `enum` and `description` (which nothing checks). Any other keyword is an error of the workflow, so a rule an author wrote is never ignored. Later steps read the answer as `<node>.json.<field>`. `checkOutput` takes the last JSON block of the answer, or the JSON object it ends with. A workflow run (section 2) enforces it: an answer that does not match goes back to the same thread with the problem, two times at most, and then the step fails. The issue factory refuses `output_format`; the post-commit pipeline reads what JSON it finds and enforces nothing.

  ```yaml workflow
  name: triage-report
  nodes:
    - id: read
      spawn_agent:
        prompt: Read the failing test and say what kind of failure it is.
        output_format:
          type: object
          properties:
            kind: { type: string, enum: [bug, flaky, environment] }
            files: { type: array, items: { type: string } }
          required: [kind]
    - id: fix
      depends_on: [read]
      when: 'read.json.kind = "bug"'
      spawn_agent:
        prompt: 'Fix the bug in: {{read.json.files}}'
  ```

- **Hosts can add rules** through the parser's `validate` hook: the issue factory refuses two agent steps in parallel branches, because its run has one agent thread (`packages/server/src/services/factory/flow/factory-flow.ts`).

On the server, the journal of the issue factory lives in `workflow_node_executions` and the one of workflow runs in `workflow_run_executions`, both through `packages/server/src/services/workflow-engine/journal-repository.ts`, and concurrency groups are leases shared by every server instance (`lease-gate.ts`, `lease-store.ts`): a lease is renewed every 30 s and expires after 2 min without renewal, and batch members are stored with their leader's lease. The execution and lease state machines are in [`docs/architecture/state-machines.md`](../../docs/architecture/state-machines.md).

The workflows canvas (`packages/client/src/components/WorkflowsSettings.tsx`, nodes in `components/workflows/WorkflowNodeView.tsx`) draws loop regions, non-default joins, concurrency groups and the `waiting_slot` state.

Related runtime services: `git-pipelines.ts`, `pipeline-adapter.ts`, `git-workflow-service.ts`, `pipeline-approval-store.ts` (the post-commit pipeline's approvals only, in memory), `pipeline-prompts.ts`.

**This is distinct from `packages/reviewbot`.** `reviewbot` is a standalone webhook service that reviews already-opened GitHub PRs via the Anthropic API and posts a `gh pr review` — it is not referenced anywhere in `docs/architecture/pipeline.md` and nothing in the runtime pipeline imports it. See [integrations/extensions-and-services.md](../integrations/extensions-and-services.md).

## 2. Workflows and scheduled automation

- **`packages/workflows` (`@funny/workflows`)** defines YAML-based workflow catalogs (graph builder + Zod schema + serialize/parse). Its `@funny/workflows/compiler` subpath compiles a workflow into a `@funny/pipelines` definition against an `ActionProvider`; consumed by `packages/runtime/src/pipelines/yaml-loader.ts`, surfaced in the UI at `packages/client/src/components/WorkflowsSettings.tsx`, and used by `packages/scheduler/src/dispatcher.ts`.
- **Workflow runs** of ordinary threads (`>> name`, the Workflows view) are stored and driven by the **server**, `packages/server/src/services/workflow-runs/` (openspec `durable-workflow-runs`). The runner has no executor of its own for them; it reads the files and runs the commands.
  - **What runs.** `workflowRuns.start` asks the owner's runner for a bundle of the thread's checkout (`POST /api/threads/:id/workflow-bundle`: the workflow, the ones it calls and the agents they name). The checkout can be written by its agent, so the run starts only when the bundle's digest (`workflowDigest`) is the one the member was shown; otherwise the client offers the thread's version by its file (`lib/run-workflow.ts`). The whole definition is stored with the run, so an edit never changes a run in progress. A worktree not made yet answers "preparing" and the client asks again. Refusals (sandbox, read-only or scratch thread, a run already working there, bad inputs, an old runner) store nothing.
  - **Driver and lease.** `run-driver.ts` holds a run by a lease (renewed every 30 s, expired after 2 min) taken with compare-and-set. A sweep at startup and every minute takes the runs whose lease expired, after asking `mayStartWork` again. Finished steps are read from the journal and never repeated. States are in [`docs/architecture/state-machines.md`](../../docs/architecture/state-machines.md); waiting is not a state, it is read from the open approvals and `wait_reason`.
  - **Every side effect has an identity stored first.** An agent step stores its thread id before it creates the thread (`agent-step.ts`), so a restart finds it. A command, commit, push or pull request is a keyed step on the owner's runner (`runner-step.ts` → `POST /api/threads/:id/workflow-steps`, runtime `services/workflow-steps.ts`): the server polls it, waits while the runner is offline, and starts a key once. A key the restarted runner no longer knows has an unknown outcome: the step fails and says so, and is not run again on its own.
  - **Options.** A `spawn_agent` step runs with its own options, then its named agent's, then the flow's `defaults:`: denied lists add up, and a mode that waits for a person (`ask`, `confirmEdit`) fails the step.
  - **Approvals** are rows (`workflow_run_approvals`, `approval-store.ts`) that wait as long as needed, across restarts. The first answer wins, a deadline expires one, and `on_reject` runs its agent with the reason. The thread shows them above its composer and the run in its detail; a dot on the toolbar's Workflows button says the user has one open in any project.
  - **Control.** The owner cancels a working run and resumes a failed one, which keeps its finished steps. Archiving or deleting the thread cancels its run. Ended runs are deleted after 90 days.
  - **Isolation.** A run belongs to the member who started it: another user gets 404. Its concurrency groups are prefixed with the project and the owner. It imports nothing of `services/factory`; both wait for threads through `services/thread-waits/`.
  - **Browser.** The `workflowRuns` tRPC group (`list`, `get`, `start`, `cancel`, `resume`, `answer`, `approvals`) and `packages/client/src/data/workflow-runs/`. `workflow:node_state` and `workflow:run_changed` only say that something changed; the client reads the run again. The old REST paths (`POST /api/workflows/:name/run`, `/api/workflows/runs/*`) answer 404 on the server.
  - **Telemetry.** Span `workflow_run.step`; metrics `workflow_run.started`, `.resumed`, `.taken_over`, `.ended` and `.duration` (by outcome).
- **Automations** (user-defined prompt + cron schedule, `automations` / `automation_runs` tables) are run by the **server**, not the runner:
  - `packages/server/src/services/automation-scheduler.ts` keeps one croner job per enabled automation. The automation routes reschedule on create/update/delete. There is no catch-up after downtime.
  - On each tick, or on `POST /api/automations/:id/trigger`, it starts a read-only `source: 'automation'` thread on the **owner's** runner via `startThreadOnRunner` (`services/runner-thread-launcher.ts`), which delegates to the `modules/threads` creation use case that interactive threads use. Runner isolation and the project ↔ runner binding therefore apply unchanged.
  - The run is recorded in `automation_runs`. If the owner's runner is unreachable, the run is recorded as failed and is not retried on another runner.
  - `services/automation-runs.ts` completes the run when the runner persists the thread's terminal status (`data-handler.ts` → `notifyTerminalStatusPersisted`), with no polling, and archives runs beyond `maxRunHistory`.
  - Every server process holds a timer per automation, and each scheduled occurrence is taken with a compare-and-set on `automations.next_run_at` before its run starts (`claimOccurrence` in `automation-repository.ts`, `occurrenceTaken` in `services/schedules.ts`), then records the occurrence in `automation_occurrence_claims` (`recordOccurrenceClaim`, keyed by the next run time it moves to), so several processes start one run per occurrence. The row is what holds when `next_run_at` moved back: scheduling (`recordNextRun`, at startup or after an edit) writes that column without a condition, so a process that schedules just before an occurrence can move it back after a peer took it (found by model checking with tla-ts). The hourly sweep prunes claims older than a week. A process that loses either claim starts nothing and records no skip. An edit reschedules only in the process that handled it, so each tick first compares the pattern its job was made from with the stored `schedule`: when they differ, the process starts no run, replaces its job with one of the stored schedule and leaves `next_run_at` and the claims alone, since a peer may be about to take an occurrence of the new pattern due at that moment (`replaceStaleJob`; model `formal/scheduler/stale-pattern.tla.ts`). A tick of a disabled or deleted automation drops the job the same way. Manual runs take no occurrence.
  - **Checks** (openspec `repo-automations`, D1-D7). An automation may have a command that runs before its agent (`automations.check_config`, schema `automationCheck` in `@funny/shared/contracts/automations`):

    ```json automation-check
    {
      "command": "bunx knip --reporter compact",
      "findings_exit_codes": [0, 1],
      "timeout_minutes": 10
    }
    ```

    - The server (`automation-check-run.ts`) creates the run's thread with its agent held, waits for its worktree, and asks the owner's runner to run the check there (`POST /api/threads/:id/automation-checks`, `runtime/services/automation-checks.ts`), so the agent later works on the commit the check ran on. **Try the check** has no thread: it uses `POST /api/projects/:id/automation-checks` and a temporary worktree. The command's environment holds no credential of funny or the project. It still runs as the runner's user, as any command there: approve only what you would run yourself.
    - Each line of its standard output is a finding, identified by the `id` of a JSON object or else by its text, so the text should hold no time, line number or path that changes on its own. Any other exit code, a timeout or too much output fails the run and changes no finding.
    - `planFindings` (`automation-findings.ts`, pure) compares them with `automation_findings`. Nothing new: the run completes, its thread is deleted and it stays out of the inbox. Something new: at most 50, the oldest first, go to the run's **read-only thread** with its first message, as the role input `findings.md`, and count as handled only when that run completes.
    - The provider must hold a read-only thread (Claude or Codex), or saving is refused. An agent's automation tools refuse a `check`: only a member sets one, in the browser, where **Try the check** runs it once and stores nothing.
    - **Issues** (D6, D7; `automations.issues_config`, schema `automationIssues`: `mode` `grouped` or `separate`, `label`, `max_open`). Only with a check. The agent is given each finding with an id and ends with a JSON block that proposes issues and dismisses findings (`automation-issue-answer.ts`); an answer that is not valid is asked for once more on the same thread, and a second one fails the run and opens nothing. The server opens them as the automation's owner through the factory's `IssueTracker` (`automation-issues.ts`), at most 10 per run and `max_open` at once (5 by default when grouped). With no room the run ends after its check, without an agent. A finding the agent leaves out, or that does not fit, is given again.
      - `running → opening` is a compare-and-set, so one process opens a run's issues. A run left in `opening` past `check_deadline_at` is taken over by the hourly sweep.
      - Asking again moves the run `opening → running` with the refused reply in `refused_reply_id`, before the request leaves, so it is asked once. The next end of the thread is handled like the first; the same end told twice is ignored. Past `check_deadline_at` the sweep settles a run whose request or answer was lost with a server (`endOverdueAnswers`).
      - A run cut off by its runner's restart (thread `interrupted`) fails with `interrupted_at` set. When its owner continues the thread and it completes, the run goes `failed → running` and is settled like any other, issues included. A run that failed for another reason stays failed.
      - A run that fails though its agent ended well says why in its thread: an `automation:failed` thread event (`postFailure` in `automation-runs.ts`).
      - A finding's row says when its issue was asked for before the request leaves. A row with that and no number lost its answer: the issue is looked for by the hidden marker in its text, which names the findings, before anything else is decided.
      - `grouped` issues are sub-issues of one permanent issue (`automations.permanent_issue`), reopened when closed and replaced when deleted. The issue factory refuses it (`automation-permanent-issues.ts`), whether sent by a member, by an agent or by its label.
      - The hourly sweep closes that permanent issue, as its automation's owner, once it has sub-issues and all are closed (`automation-permanent-close.ts`), also for an automation that is off and with no factory. Sub-issues that could not all be read (`SubIssues.list`) close nothing. The sweep reads them again after the close, and a run reads the permanent issue again after hanging one from it, so whichever is last opens it again. A failure is logged with the automation's id and tried again an hour later; a close is an `automation.close_parent` activity.
      - A finding that goes and comes back is new again, unless it was dismissed or its issue is still open. Moving the automation to another project forgets its findings.
    - A run in `checking` counts as in progress: a scheduled tick is skipped and **Run now** answers 409 (a manual run without a check still starts beside another).

  - **A run's workspace** (openspec `automation-workspace`; `services/automation-workspace.ts`). Every run, with a check or not, works in a new worktree of the remote's default branch (`fromDefaultBranch` on thread creation: fetched now, whole checkout, and the thread fails if it cannot be fetched), never in the member's checkout. `automations.runs_in` names the place, and a run never uses the other one.
    - **`sandbox`**: the thread is made by `sandboxServerLauncher` (`thread-sandboxes/sandbox-server-launch.ts`, shared with the issue factory) in the owner's sandbox for the project, always read-only. With a check it is held (`holdAgent`: the queue entry carries `held` and no message, and the thread goes `setting_up → idle` when the machine is up). It takes the last rank of the line. The check's requests go through `requestThreadRunner` (`sandbox-use.ts`), which wakes the machine and counts as use. `sandboxRefusal` (`automation-sandbox.ts`) is asked on save, turn on and at each run: the provider, the sandbox settings and a machine that can hold a read-only agent.
    - A sandbox thread that fails before its agent works gets that status from the server, not from a runner: `onSandboxThreadFailed` (`sandbox-thread-failures.ts`) is how its run ends.
    - An ended run's machine is destroyed with `retireThreadSandbox`: the sandbox becomes `lost`, so the owner's next message recovers it with a new machine.
    - When a run ends, `clearRunWorkspace` removes the worktree and its branch. An agent that never started leaves no thread either: the worktree goes, then the run is unlinked (`thread_id = null`), then the thread is deleted, since deleting it first would delete the run. An agent that worked leaves its thread, which keeps its path, so a later message answers `worktree-missing`.
    - The worktree of an interrupted run is kept three days (`INTERRUPTED_KEEP_MS`), so its owner can continue the thread there. A sandbox goes at once: a message opens a new one.
    - `automation_runs.workspace_cleared_at` is set once that is done. The hourly sweep tries the others again for 14 days (`clearEndedWorkspaces`).

  - **A run that failed** says why with a code, `automation_runs.failure_cause` (`AUTOMATION_RUN_FAILURES` in `@funny/shared/contracts/automations`: `runner`, `workspace`, `settings`, `check`, `agent`, `interrupted`, `answer`, `issues`, `lost`), set by whoever ends it (`endRun` requires one; null on runs from before). The contract adds what only the stored rows can tell: `canRetryIssues` (some of its findings are still undecided) and `solvedBy` (a later run that completed).
    - The client shows one card, `RunRecoveryCard` (`components/automation-recovery/`), on the run's page and at the end of its thread while the run waits for review. `runSolution` (pure) picks its first action from those fields.
    - `automations.runAgain` and `automations.retryIssues` (`services/automation-recovery.ts`) are decided on the server. Running again answers the run in progress instead of starting a second one, and marks the failed one reviewed only when there is a run to follow.
    - Opening issues again moves the run `failed → opening` by compare-and-set and only considers findings of that run with no issue and not handled or given to a later run. An answer that was not valid cannot be opened again: its run is run again.

  - **Automations of the repository** (openspec `repo-automations`, D8-D13; guide in [docs/guides/repo-automations.md](../../docs/guides/repo-automations.md)). `.funny/automations/*.yaml` on the default branch defines automations; a definition runs only while one member has it on. Code in `server/services/repo-automations/`:
    - `repo_automations` holds one row per project and `id` (definition, git ids it was read from, version, error, `removed_at`); `repo_automation_syncs` holds one per project (repository, head commit, next poll, lease). Turning one on gives the definition its ONE `automations` row (`source = 'repo'`, `repo_automation_id` unique): a takeover changes the owner of that row, so findings, issues and history stay. It is possible only while it is off with no run in progress.
    - `sync.ts` reads through the factory host's `CodeHost` (every 15 minutes for projects in use, or **Check now**), one process at a time by a lease taken with compare-and-set. The same head commit reads nothing; the same git ids write nothing. `plan.ts` is the pure plan. `follow.ts` then brings the `automations` rows to it: adopts a saved one whose `id` appeared, turns off one whose file is gone, copies a new version and records `automation.definition_changed`.
    - **The repository comes from the project OWNER's checkout, or from what it said last** (`repositoryOf`). A member chooses the path of their own checkout: reading it there would let them make other members' automations follow a repository they control. Do not resolve it as the caller.
    - `automations.approved_check` holds the approved check whole, in one spelling (`approvalOf`; `'null'` is "no check"). `awaitsApproval` compares it with the current one, and the scheduler asks it before every run, manual ones too (409 `not-approved`, no run recorded). Turning on sends back the `checkVersion` it showed, so a check that changed meanwhile is refused.
    - A definition's fields cannot be edited in funny: `automations.update` takes only `enabled: false`; turning on goes through `automations.turnOn`, where the check is shown. A skill reaches the agent as role inputs from the stored version, never from a checkout.
    - `save.ts` offers an automation as a file with a pull request, as the member (`CodeHost.proposeFile`, capped by `mayWrite`); the row keeps `pending_definition_id` until the merge.

  - Automations are **not** run by the issue factory's flow executor (ADR 0002, amendment): an automation is one read-only thread and needs no GitHub repository; the executor belongs to a factory. They share only how a schedule is fired.

## Optional durable-workflow infra (not part of the above)

`docker/docker-compose.hatchet.yml` spins up a self-hosted Hatchet stack (Postgres, RabbitMQ, hatchet-engine, hatchet-dashboard on `:8080`). No package uses Hatchet today — not `packages/scheduler`, `packages/workflows`, or the in-app pipeline above. Don't assume Hatchet needs to be running for normal thread automation.
