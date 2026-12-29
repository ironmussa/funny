# Design

## Context

Two hosts run the same YAML today (`@funny/workflows` compiler over the `@funny/pipelines` engine):

- **The factory**, on the server (`factory-flow-runs.ts`): journal in `workflow_node_executions`,
  leases for concurrency groups, threads waited on through their stored status.
- **The runner** (`PipelineDispatcher`, `RuntimeActionProvider`): no journal, approvals in a `Map`,
  runs known only while the process lives.

What shapes the approach:

- `workflow_node_executions.run_id` is a foreign key to `factory_runs`, so other runs cannot use it.
- ADR 0002's amendment names the runner's workflow runs as "a second, smaller executor". The
  factory's executor cannot take them as it is: it needs a factory, a GitHub repository and a flow
  from the default branch.
- The runner has no database, and the server reaches files only through it.
- The compiler runs a called workflow with a nested `runPipeline(sub, ctx)`: no journal, no abort
  signal, no gate. With a journal on the outer run only, a restart inside `code-quality` would repeat
  the whole called workflow, commit included, and a cancel does not stop it.
- `output_format` is parsed best effort (`tryParseJson`) and never checked.
- `RuntimeActionProvider` is also used by the post-commit pipeline (`pipeline-manager.ts`).

## Goals / Non-Goals

**Goals:**

- One engine, two server hosts (factory, workflow runs) that share the journal code, the leases and
  the thread waiter, and nothing of each other's rules.
- Every side effect has an identity stored before it is started.

**Non-Goals:**

- Running ordinary workflows inside the factory, or moving the post-commit pipeline.
- Triggers. The start use case takes an actor and a source, so a trigger can call it later.
- Exactly-once commands. A command whose result is lost is reported, not guessed.

## Decisions

### D1. A server module of its own: `services/workflow-runs/`

It holds the start use case, the driver, the action provider, approvals and the sweep. It imports
`services/workflow-engine` and never `services/factory`.

_Alternative: extract a generic host from the factory's executor._ Rejected: most of
`factory-flow-runs.ts` is the factory's (admission, merge order, early integration, settlement). The
shared part is already the engine and the journal.

_Alternative: give the runner a journal over the data channel._ Rejected: a run could not move on
while the runner is offline, could not be cancelled, and approvals would still need the server.

### D2. Three tables; the factory's journal table is untouched

- `workflow_runs`: `id`, `user_id`, `project_id`, `thread_id`, `workflow_name`, `definition` (D3),
  `digest`, `inputs`, `status`, `current_step`, `wait_reason`, `error`, `source` (`manual`), `lease_owner`,
  `lease_expires_at`, `created_at` (a run starts when it is stored), `ended_at`.
- `workflow_run_executions`: the columns of `workflow_node_executions`, with its foreign key to
  `workflow_runs`.
- `workflow_run_approvals`: `id`, `run_id`, `node_id`, `visit`, `attempt`, `message`,
  `capture_response`, `status`, `response`, `deadline`, `created_at`, `answered_at`; unique on
  (`run_id`, `node_id`, `visit`, `attempt`). The attempt is the one that first asked, checkpointed
  by the step: a restart finds the same question, and resuming a run whose gate was rejected or
  expired asks again.

`createWorkflowJournalRepository` takes the table it works on. A partial unique index on
`thread_id WHERE status = 'running'` is what keeps one working run per thread, not a read before the
insert.

_Alternative: drop the foreign key of the existing table and share it._ Rejected: SQLite rebuilds the
table for that, on live factory data, to gain one table less.

### D3. A run stores its whole definition

Starting asks the owner's runner for a **bundle** of the thread's checkout: the workflow's YAML, the
YAML of every workflow it reaches, and the built-in agents they name. The server computes
`workflowDigest` itself (the function moves to `@funny/workflows`), compares it with the one the user
was shown, parses and compiles the bundle, checks the inputs, and stores it. Compiling happens on the
server from the stored bundle at every resume.

A worktree thread that never started has no worktree yet: the runner makes it, as the thread's first
message would, and answers that it is being prepared. Its setup can take minutes, so the server
holds no request open: the browser asks again until the bundle is there, and no run is stored before.

The server parses YAML an agent may have written. It only validates and compiles it: expressions stay
JSONata and Mustache as in the factory, and commands run on the owner's runner. The bundle is limited
to 1 MiB and 50 workflows. An agent travels with its options only: a step never used a named
agent's `systemPrompt`.

### D4. Run states, and one driver at a time

`running → completed | failed | cancelled`, and `failed → running` (resume). The table lives in
`packages/shared/src/workflow-run-machine.ts`; every write is a compare-and-set.

Waiting is not a state: with parallel branches a run can wait for a person and work at once. "Waits
for you" is read from open approvals, and "waits for the runner" from `wait_reason`.

A driver takes a run by compare-and-set on its lease (30 s renewal, 2 min expiry, as the engine's
slot leases). A sweep at startup and every minute takes `running` runs whose lease expired. A driver
that fails to renew aborts its engine run and writes nothing more; every write names the lease owner.

Each take-over calls `mayStartWork(owner, project)`. Refused: the run becomes `failed` with the
reason.

### D5. Side effects have a stored identity

- **Agent step.** The driver picks the thread id, checkpoints it, then creates the thread with that
  id through `startThreadOnRunner` (creation already accepts a chosen id). On resume it looks the id
  up: found, it waits for it; not found, it creates it. The child gets the parent's worktree, branch
  and `parentThreadId`.
- **Command, commit, push, pull request.** A new runner route,
  `POST /api/threads/:id/workflow-steps`, takes `{ key, action }` where `key` is
  run / node / visit / attempt, plus the retry number. Starting a key twice returns the same step. The
  server polls it. A key the restarted runner does not know is an unknown outcome: the step fails and
  is not started again (spec). When the user resumes, a commit or pull request step says it was
  started before (`again`): the runner then takes the commit or open pull request it finds as the
  result, or the run could never go on ("nothing to commit", "already exists").
- **Notify, `set_status`, `set_stage`.** Server writes that are harmless to repeat; stage goes
  through `ThreadsPort.setStage`.

The runner route is not `factory-steps`: that one stops a running step when another starts, and
parallel nodes are allowed here. Both use the same process helper.

`before_retry` and `on_reject` agents are checkpointed under the step they belong to, each with its
own thread id, so a resume does not start a second fixer.

### D6. Waiting for a thread is shared code

`createThreadWaits` (stored status, wake jobs, queued messages, interruptions) moves from
`factory/engine` to `services/thread-waits/`, with the factory's account-limit hooks still passed in.
`MODULES` in the fitness check gets the new service for `engine`. Workflow runs pass resume and stop
hooks and no account-limit hook: a usage limit fails the step, and the user resumes the run.

### D7. Approvals are rows

The step inserts the row (the unique key makes a resume find it), then waits by a signal in the
process and a slow poll, so an answer given on another server process is seen. Answering is
`open → approved | rejected` by compare-and-set; the deadline is `open → expired` by the same path; a
run that ends moves its open ones to `closed`.

The YAML schema already accepts `on_reject`, but the compiler ignores it. The compiler runs that
agent, with the reason in its prompt, before the rejection takes its usual course (a later step whose
`when` reads the gate handles it, or the run ends). The factory refuses `on_reject` in its flows.

Answers go through tRPC (`workflowRuns.answer`), as an owner's browser session. The runner's
in-memory store and its REST routes stay only for the post-commit pipeline. The client shows both
with the same card.

### D8. Structured output is checked by the host

`@funny/workflows` gets a pure `checkOutput(format, text)`: it takes the last JSON block, or the whole
text, and checks it against a declared subset of JSON Schema (`type`, `properties`, `required`,
`items`, `enum`, and `description`, which it does not check). A feature outside the subset is an error diagnostic of the workflow. The provider
appends the format to the step's prompt, and on a mismatch sends the problem to the same thread, two
times at most, checkpointing the count.

Only the workflow-runs provider enforces it. The post-commit pipeline keeps its behavior, and the
factory goes on refusing `output_format`.

_Alternative: a tool the agent calls to submit its answer, as T3 Code does._ Not now: it needs a tool
on every provider, while a text answer works with all of them.

### D9. Called workflows share the run's journal

The compile context carries the run's journal and gate (`nested`); a node's own execution gives it the
run's id and signal. A called workflow runs with id
`<runId>/<node>/<visit>`, under the same journal, and its rows keep the root run's id with that prefix
in `node_id`, so the foreign key and the cascade hold. A retry of the calling node is a new call
(`~2`, `~3`), and the call number is checkpointed so that a resume continues the call it was in. The step list shows them indented. Hosts
without a journal behave as today, except that cancelling now reaches the called workflow.

### D10. Browser API and events

A `workflowRuns` tRPC group: `list`, `get`, `start`, `cancel`, `resume`, `answer`. Access is decided
from the stored run (`resourceProcedure`; `threadProcedure('owner')` for `start`). Listing, reading,
validating and saving definitions stay REST on the runner, which owns the files.

`POST /api/workflows/:name/run` and `/api/workflows/runs/*` answer 404 on the server
(`routes/retired-rest.ts`), never the runner proxy. `workflow:node_state` is sent by the server after
its journal write; the client uses it to refresh the stored run (`data/workflow-runs/`), and
`workflow-run-store.ts` goes.

### D11. The view without a picked project

The button opens `/workflows`, which shows a project picker unless one project is in scope. Picking
navigates to `/projects/:id/workflows` and leaves the filter alone. The dot reads open approvals of
the user, in every project.

### D12. Limits on isolation

Concurrency group keys of workflow runs are prefixed with the project and the owner: a YAML of one
user must not hold a slot that another user's run, or a factory's merge lane, waits for.

## Risks / Trade-offs

- [A command ran but its result was lost] → The step fails saying the outcome is unknown; the user
  looks and resumes. Repeating it could push or deploy twice.
- [A run holds its thread for days while it waits] → Starting another names the run and offers to
  cancel it.
- [Someone edits the checkout during a long approval] → The run continues on the checkout as it is,
  as a person would. The approval card says how long it has waited.
- [Workflows on sandbox threads stop working] → Refused with a reason. Agent steps would need a second
  thread on a machine made for one.
- [Runs in progress on a runner during the update are lost] → As in any runner restart today; the
  release note says so.
- [Moving the thread waiter breaks the factory] → It moves without edits, with its tests, in its own
  commit.
- [Prompts and outputs in the database] → They can hold what an agent printed. Only the owner reads
  them, they pass the same redaction as messages, and ended runs go after 90 days.

## Migration Plan

1. Land `fix-workflow-thread-actions`. Its task 2.2 names a dispatch route that no longer exists;
   apply it to the bundle and step routes here instead.
2. Deploy the server: it creates the tables. A runner without the new routes answers 404 to the
   bundle request, and the user is told to update it.
3. Deploy the runners.

Rollback: the previous server ignores the new tables, and the previous runner still has its own
executor. Runs stored meanwhile stay unread.
