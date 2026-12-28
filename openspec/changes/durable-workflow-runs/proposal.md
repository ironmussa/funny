# Proposal

## Why

A workflow started from the Workflows view or with `>> name` runs in the runner's memory. When the
runner restarts, the run and any approval it waits for are lost, there is no list of past runs, and
an agent step's `output_format` is not enforced. The issue factory already runs the same YAML with a
journal on the server and resumes after a restart; ordinary workflows should be as durable, so a run
can wait days for a person.

## What Changes

- Workflow runs move from the runner to the server. Each run is stored with the definition it
  started with, and resumes after a server or runner restart without repeating finished steps.
- Approvals are stored. They survive restarts, can wait days, and can be answered from the thread
  or from the run.
- `output_format` on an agent step is enforced: the agent is asked to correct an answer that does
  not match, twice at most, and then the step fails.
- A failed run can be resumed from the step that failed.
- The Workflows view lists runs (working, waiting for you, ended) with their steps, threads and
  errors. Closing the page or changing device no longer loses the run.
- A workflow called by another one is journaled and is cancelled with its caller. Today it is
  neither.
- The Workflows button is always in the app toolbar. With no single project picked, the view asks
  for one instead of the button being hidden.
- **BREAKING**: a workflow is refused on a sandbox thread, with the reason shown, until a later
  change runs its agent steps there.
- **BREAKING**: one workflow run at a time per thread, since its steps share one checkout.

Not in this change: triggers (schedule, webhook, issue, pull request), new wait steps (`sleep`,
signals, `wait_ci` outside the factory), state shared between runs, and workflows written in
TypeScript.

## Capabilities

### New Capabilities

- `workflow-runs`: how a workflow run on a thread is started, stored, resumed, approved, cancelled,
  listed and access-checked, and how an agent step's structured output is enforced.

### Modified Capabilities

- `workflow-engine`: a called workflow resumes and is cancelled as part of its caller.
- `workflow-yaml-designer`: a run started from the designer runs on the server, and its state is
  read from the stored run.
- `composed-views`: the Workflows button is always shown.

## Impact

- **Server**: new `services/workflow-runs/` module, tables `workflow_runs`,
  `workflow_run_executions` and `workflow_run_approvals` (SQLite and PostgreSQL), a `workflowRuns`
  tRPC group. The factory's thread waiter moves to a shared module; the factory's behavior does not
  change.
- **Runner**: new routes that read a workflow's definition and run one step in a thread's checkout.
  `POST /api/workflows/:name/run`, its cancel route and `PipelineDispatcher` are removed.
- **`@funny/workflows`**: the definition digest, output validation, and nested runs.
- **Client**: the Workflows view, the approval card and the app toolbar.
- **Unchanged**: the post-commit review pipeline (`pipeline-manager.ts`) stays on the runner, and
  the factory keeps its own runs, table and settings.
- **Depends on** the open change `fix-workflow-thread-actions` (agent steps in the thread's
  worktree; `base` and `draft` of `create_pr`), which lands first.
- **Deploy**: server first, then runners. A runner without the new routes is refused with a message
  that asks to update it.
