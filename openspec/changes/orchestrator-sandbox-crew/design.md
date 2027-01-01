# Design

`orchestrator-crew-wake` goes first. Its design decides how the crew is read, the
wake, its sweep and bounds, the notes folder and the rules. What sandboxes and
limits add is decided here.

## Context

- `server/services/agent-spawn-thread.ts` starts sandbox children through the
  sandbox launcher, 10 per hour and owner. `spawnThreadAccess` refuses a parent
  that is a sandbox, read-only, steer-shared or itself spawned.
- `funny_thread_changes` runs git in a checkout on the runner that asks, which
  does not have a sandbox child's checkout.
- `services/sandbox-checkout.ts` clones with `--branch <base>` and stays on it. No
  step creates a branch, and a base missing on the remote falls back to the
  default branch. The sandbox launcher accepts `baseBranch`; the spawn omits it.
- `data:factory_report_finding` is a precedent for a sandbox sending data the
  server stores and shows as another agent's report.
- An idle sandbox stops after 10 minutes; its next use wakes it.

## Goals / Non-Goals

**Goals:** keep the crew's work off the laptop; bound what it costs; move work
between children safely.

**Non-Goals:** nested crews; opening the sandbox trust boundary; a hard cut of a
running child at an exact cost.

## Decisions

### D2. Sandbox becomes the default

The server applies `sandbox` instead of `worktree` when no mode was named. A
sandbox failure is returned as an error: a fallback to the laptop would bring back
the problem this change solves.

Every spawn of an orchestrator now goes through `data:spawn_thread`, since only the
server can bound it. The runner path refuses an orchestrator parent, so an older
path cannot skip the limits.

### D3. Limits are counted by thread, in two pools

| Limit                    | Default | Counts                                                              |
| ------------------------ | ------- | ------------------------------------------------------------------- |
| Sandbox children at once | 5       | sandbox children in `setting_up`, `pending`, `running` or `waiting` |
| Laptop children at once  | 3       | `local` and `worktree` children in the same states                  |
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

Limits live in the crew's `thread_crews` row. Only the owner's browser
session changes them; no agent tool does.

### D4. Sandbox events join the wake, and a sandbox's words stay data

New events: sandbox failed or lost. The wake still names states only: a sandbox's
content is not trusted to instruct an agent that acts as the owner. For the same
reason `funny_read_thread` returns a
sandbox child's messages between nonce markers, as another agent's report.

_Alternative:_ let a sandbox child's message through directly. Rejected: it gives
a prompt injection in a sandbox a turn in a thread with the owner's tools.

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

Land `orchestrator-crew-wake` first. Add the columns, deploy the server, then the
runners. An orchestrator from before the change gets the default limits.

## Open Questions

- Should finishing free the machine at once instead of after the idle window?
- Is a budget worth requiring once the machine's price can be read from the provider?
