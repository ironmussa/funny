# Proposal

## Why

A thread with the Orchestrator policy does not learn when a thread it started
ends: it polls with `funny_watch`, or hears of it only if the child decides to
write. Its children start in `local` mode by default, so several of them edit the
same branch of the same checkout. Its plan lives only in the conversation, and it
repeats the same rules in every brief.

The Orchestrator policy limits only one side: an orchestrator cannot do the work,
but a Default thread may still decide by itself to start threads and write to
others. Several threads can then direct the same work without knowing it.

This is the first usable part of an orchestrator that competes with Capy's
Captains. It needs no sandbox. `orchestrator-sandbox-crew` builds on it.

## What Changes

In this order, so that the first two can be used before the others exist:

1. **Crew wake.** The server wakes the orchestrator when a child ends, fails, is
   stopped or waits for a person. Nearby events arrive together, and at most 50
   wakes come in a row without a message from the owner.
2. **A worktree per child.** A child an orchestrator starts without naming a mode
   gets its own worktree and branch. `local` stays available by name.
3. **A notes folder.** The orchestrator may write in one folder of its own,
   outside the repository, for its plan, decisions and pending points. The owner
   can read and edit it. It still edits no code and has no shell.
4. **Rules for its threads.** A project setting beside the System Prompt, "Rules
   for the orchestrator's threads", reaches only the threads an orchestrator
   starts, on every provider. Only people change it.
5. **Only an orchestrator coordinates on its own initiative.** A Default thread
   starts a thread, or writes to one, only when its owner asks for it. This is an
   instruction, not a refusal.
6. **A held message names the orchestrator.** When another thread writes to an
   orchestrator's child, the held message tells the owner which orchestrator
   started that child.

Unchanged on purpose:

- A thread with the Default policy keeps the tools to start threads and write to
  them, with the defaults of today, and is not woken.
- Which messages are held. Point 6 only adds who coordinates the receiver.
- Sandbox children start only when the call names `sandbox`, and a message
  written inside one is still held for the owner.
- The issue factory. Its runs keep their own wake (`funny_factory_subscribe`).
- Permanent rules of a repository stay in its instruction files, and what one
  task needs stays in its brief.

Out of scope: limits of children working at once, a budget, sandbox by default,
reports and crew status (`orchestrator-sandbox-crew`); a crew view; wakes from CI
and reviews; showing factory runs as part of a crew, which the owner wants to
decide after using this.

## Capabilities

### New Capabilities

- `orchestrator-crew`: how an orchestrator's children start, wake it and share
  the project's rules, where it keeps its notes, and how other threads stay out of
  its work.

### Modified Capabilities

None.

## Impact

- **`@funny/shared`**: a `thread_crews` table (SQLite and PostgreSQL), the crew's
  message author, and a project column for the rules.
- **`packages/server`**: a crew wake service, and the default mode in
  `agent-spawn-thread.ts`.
- **`packages/runtime`**: `funny_spawn_thread`, the notes folder in the pre-tool
  hook, the `[ORCHESTRATOR]` block and a `[CREW RULES]` block for children.
- **`packages/client`**: the wake's sender in the conversation, the notes of an
  orchestrator thread, the project setting, the orchestrator's name in a held
  message.
- **Deploy**: server first, then the runners. There is a migration.
