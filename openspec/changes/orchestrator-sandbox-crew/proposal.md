# Proposal

## Why

> Builds on `orchestrator-crew-wake`, which goes first: it adds the `thread_crews`
> table, the crew wake, a worktree per child, the orchestrator's notes folder and
> the project's rules for its threads.

With more than five agents at once the owner's laptop stalls, yet
`funny_spawn_thread` starts children there and tells the agent to use a sandbox
only when the user asks. Nothing bounds what a crew costs, and for sandboxes only
how many are started per hour.

funny already has the parts: the Orchestrator policy, sandbox threads and the
factory's run wake. This change joins them so an orchestrator on the laptop
coordinates a crew that works on sandboxes. Capy's Captains prompted it.

A sandbox child also has no way to coordinate through git today. Its checkout
stays on the base branch itself, `funny_spawn_thread` cannot say which branch to
start from, and a base missing on GitHub is silently replaced by the default
branch. Its messages to the orchestrator are held.

## What Changes

- **Sandbox by default.** A child an orchestrator starts runs in a sandbox
  unless the call names another mode. When a sandbox cannot start, the call
  fails with the reason; it never falls back to the laptop.
  This replaces the worktree default of `orchestrator-crew-wake`; `local` and
  `worktree` stay available by name, within the places below.
- **Sandbox events in the wake.** The orchestrator is also woken when a child's
  machine cannot start or is lost, and with the outcome of a report.
- **Crew limits.** Each orchestrator has a maximum of children working at once,
  counted apart for the owner's computer (3) and for sandboxes (5), a maximum of
  sandbox starts per hour and an optional budget. Only the owner changes them. The defaults are small; they are not the product's ceiling. The
  fixed 10 starts per hour no longer applies to an orchestrator.
- **One branch per child.** funny creates and names the child's branch. A child
  can start from a named branch or from another child's work.
- **Crew report.** A sandbox child ends its task with a structured report
  (outcome, summary, checks, commit). It is data the orchestrator reads, not a
  message that starts a turn.
- **Crew status.** One call gives the orchestrator every child's state, branch,
  report, pull request and checks, with the places and budget left.
- **Changes of a sandbox child.** `funny_thread_changes` reads a sandbox child's
  checkout on that child's own machine.

Unchanged on purpose:

- A message written inside a sandbox is still held for the owner. The wake is
  the server's own text, built from stored state.
- A sandbox thread still cannot start threads, so a crew has one level.
- Threads with the Default policy keep today's spawn default.

- Work that is already an issue goes to the factory, which has its own review,
  dependencies and merge lane and can run its agents in sandboxes.

Hundreds of agents at once are the goal of the factory in sandboxes, not of one
orchestrator following each child. Raising the factory's ceiling is its own
change.

Out of scope: a merge by an agent, a crew view, goals and metrics, wakes from CI and reviews on ordinary threads, and providers other than Claude
in a sandbox.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `orchestrator-crew` (added by `orchestrator-crew-wake`): children run in
  sandboxes, what bounds them there, and how work moves between them through
  branches and reports.

## Impact

- **`@funny/shared`**: new columns of `thread_crews` (SQLite and PostgreSQL), the
  crew limits contract, a `crew_reports` table, data operations for spawning, reporting,
  status and reading changes.
- **`packages/server`**: `agent-spawn-thread.ts` (default mode and limits), the
  crew wake's new events, the limits in the owner's procedure.
- **`packages/runtime`**: the sandbox checkout, the new `funny_crew_report` and
  `funny_crew_status` tools, `funny_spawn_thread`, `funny_thread_changes`, the
  `[ORCHESTRATOR]` block.
- **`packages/client`**: the crew limits in an orchestrator thread.
- **Cost**: sandboxes are paid machines, so this moves work from the laptop to
  the owner's sandbox provider.
- **Docs**: `CLAUDE.md`, `openwiki/architecture/agent-execution.md`.
