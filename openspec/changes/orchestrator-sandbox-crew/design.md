# Design

## Context

- `funny_spawn_thread` (`runtime/services/agent-watch-tool.ts`) goes to the server
  only with `project` or `mode: 'sandbox'`. Any other spawn is created by the
  runner, so the server cannot bound it.
- `server/services/agent-spawn-thread.ts` starts sandbox children through the
  sandbox launcher, 10 per hour and owner. `spawnThreadAccess` refuses a parent
  that is a sandbox, read-only, steer-shared or itself spawned.
- `notifyTerminalStatusPersisted` (`data-message-handlers.ts`) is the durable
  signal that a thread ended.
- `factory_run_wakes` already solves claiming a wake once across processes.
- `funny_thread_changes` runs git in a checkout on the runner that asks, which
  does not have a sandbox child's checkout.
- `services/sandbox-checkout.ts` clones with `--branch <base>` and stays on it. No
  step creates a branch, and a base missing on the remote falls back to the
  default branch. The sandbox launcher accepts `baseBranch`; the spawn omits it.
- `data:factory_report_finding` is a precedent for a sandbox sending data the
  server stores and shows as another agent's report.
- An idle sandbox stops after 10 minutes; its next use wakes it.

## Goals / Non-Goals

**Goals:** keep the crew's work off the laptop; react to children without
polling; bound a crew before it is woken automatically.

**Non-Goals:** nested crews; opening the sandbox trust boundary; a hard cut of a
running child at an exact cost.

## Decisions

### D1. The crew is read from the stored rows

A child is a thread with `source = 'agent-spawn'` whose `parent_thread_id` is the
orchestrator. Archived children are left out of the wakes. No membership table.

### D2. Every spawn of an orchestrator is decided on the server

The runner sends all of them through `data:spawn_thread`. The server reads the
parent's stored policy, applies `sandbox` when no mode was named, then checks the
limits. The agent does not say it is an orchestrator.

The runner path refuses an orchestrator parent, so an older path cannot skip the
limits. A sandbox failure is returned as an error: a fallback to the laptop would
bring back the problem this change solves.

### D3. Limits are counted by thread, in two pools

| Limit                    | Default | Counts                                                              |
| ------------------------ | ------- | ------------------------------------------------------------------- |
| Sandbox children at once | 5       | sandbox children in `setting_up`, `pending`, `running` or `waiting` |
| Laptop children at once  | 1       | `local` and `worktree` children in the same statuses                |
| Sandbox starts per hour  | 10      | sandbox children the orchestrator started in the last hour          |
| Budget (USD)             | none    | `threads.cost` of the orchestrator and all its children             |

Counting threads, not machines, frees a slot when a child ends, although its
machine may stay up until the idle sweeper stops it. A message that would start a
turn in an idle child needs a slot too, or a finished crew could be restarted
past the limit. Check and reservation are one step, so parallel calls see each
other.

The budget is checked before a spawn, a message to a child and a wake. A running
turn is not cut, so the crew may end over it. It holds the agents' reported cost
only, not the machines' price, and the screen says so.

Limits live in `thread_crews`, one row per orchestrator. Only the owner's browser
session changes them; no agent tool does.

### D4. The wake is the server's and names states, not text

Events: ended, failed, stopped, waiting for a person, sandbox failed or lost. The
text is a template with thread ids, links and states. Titles, questions and the
child's words are left out: a sandbox's content is not trusted to instruct an
agent that acts as the owner. For the same reason `funny_read_thread` returns a
sandbox child's messages between nonce markers, as another agent's report.

_Alternative:_ let a sandbox child's message through directly. Rejected: it gives
a prompt injection in a sandbox a turn in a thread with the owner's tools.

### D5. A durable sweep, with the status write as a nudge

`thread_crews` keeps the last state seen of each child and the wakes left. A
status write asks for an early pass; a periodic pass finds what a restart or a
lost signal missed. A wake is claimed with compare-and-set and put back if its
delivery fails, as `factory_run_wakes` does. The shared part is extracted, not
copied.

Routine ends wait 10 seconds for siblings. A failure or a wait for a person does
not. Nothing interrupts a turn: events wait until the orchestrator is idle.

A child that ends again after a message is a new event, so the state key includes
the turn, not only the status.

### D6. Wakes are bounded between the owner's messages

At most 50 wakes in a row without a message from the owner. The last one says so,
and the owner's next message restores them. This stops a crew and its
orchestrator from waking each other all night when no budget is set.

### D7. Changes are read on the child's machine

For a sandbox child the runner calls `data:thread_changes`. The server checks that
the asking thread and the child have the same owner, then asks the child's
sandbox runner through `withRunnerFor` and the certified sink. A stopped sandbox
is woken, as when the owner opens its changes. The result is marked like D4.

### D8. Git carries the work and the server carries the coordination

Sandboxes share no disk. Code moves only as pushed commits; state moves only
through the server. The loop is:

1. The orchestrator splits the task and starts the pieces that depend on nothing.
2. Each child works on its branch, runs its checks, pushes, opens a draft pull
   request and reports.
3. The server wakes the orchestrator, which reads the crew status.
4. It answers a blocked child, starts a reviewer, or starts what was waiting.
5. When all pieces are ready it tells the owner, who merges.

There is no server-side queue or task graph: the wake gives the orchestrator the
moment to start the next piece, and issues with real dependencies belong in the
factory. A graph can be added later without changing the report.

### D9. funny owns the child's branch

The branch is `crew/<child id, 8>-<slug of the title>`, created by the checkout
before the agent starts and stored on the thread. `funny_spawn_thread` gains
`base` (a branch name) or `baseThread` (another child, whose branch and last
reported commit are used); both together are refused.

For a crew child a base that is not on the remote fails the setup. The silent
fallback stays for other sandbox threads, but here it would make a child build on
the wrong code and report success.

Only the instructions keep the child off other branches: its GitHub token can
write to the repository. The owner needs a GitHub ruleset for a real guarantee,
and the docs say so.

### D10. A report is stored data, and names a commit

`funny_crew_report`: `outcome` (`done`, `blocked`, `failed`), `summary`, `checks`
(command and result) and `question` when blocked. The server finds the crew from
the child's row, reads the pushed head of the child's branch itself, and stores
that commit with the report. `done` with nothing pushed is refused unless the task
was marked `readOnly` in the spawn, for research and review.

The wake says only the outcome. The words are read through `funny_crew_status`
inside nonce markers. A child that ends without reporting shows as "ended without
a report", so silence is never read as success.

A blocked child ends its turn instead of asking on screen, which frees its place.
The orchestrator answers with `funny_send_to_thread`, which already reaches a
sandbox child directly.

### D11. Status is one bounded read

`funny_crew_status` returns, per child: state, branch, base, report, whether the
branch moved since the report, pull request, checks and conflict state. GitHub is
read through the gateway with the App token capped by the owner. Transcripts are
read only when a child needs investigation, which keeps the orchestrator's
context small.

### D12. Pieces declare their paths

A spawn may give `paths`. If they overlap with an unmerged sibling's, the call is
refused unless the new child is based on that sibling or `allowOverlap` is set.
It reuses the factory's path matching. Paths are a plan, not a lock, so the status
also lists files that two pull requests really share.

### D13. Another agent verifies, the owner merges

The reviewer is a new child, `readOnly`, based on the author's branch. Its brief
has the task and how to check it, not the author's summary. A finding goes back to
the author, who keeps its context. When pieces must be tested together, one
integrator child joins the branches in its own branch and pull request.

No tool merges. Work that needs an automatic merge goes to the factory.

## Risks / Trade-offs

- **Reviewers and integrators use places and hourly starts too** → a review is
  asked for a risky piece, not for each one.
- **A stacked child is stale when its base changes** → the status shows it, and the
  orchestrator asks the child to update.

- **Work not pushed is not visible to a sandbox** → the orchestrator block says
  it, and a brief must name a pushed branch.
- **Paid machines** → small defaults the owner raises, stopped when idle.
- **Reading changes wakes a machine** → acceptable; it stops again when idle.
- **The laptop can still be off** → children go on, but the orchestrator's wake
  waits for its runner to return.

## Migration Plan

Add the table, deploy the server, then the runners. An older runner keeps today's
behavior. An orchestrator from before the change gets the default limits when it
next starts a child, and only later events of its children wake it.

## Open Questions

- Should finishing free the machine at once instead of after the idle window?
- Is a budget worth requiring once the machine's price can be read from the provider?
