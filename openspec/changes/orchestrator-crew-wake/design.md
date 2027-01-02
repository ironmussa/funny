# Design

## Context

- `funny_spawn_thread` (`runtime/services/agent-watch-tool.ts`) goes to the server
  only with `project` or `mode: 'sandbox'`. Any other spawn is created by the
  runner (`spawnThreadForAgent`), which reads the parent's stored policy.
- Every thread status write on the server passes through the thread repository's
  `updateThread`, which tells `onStatusWrite`.
- `factory_run_wakes` already claims a wake once across processes and delivers it
  as a thread message with a source of its own.
- A `funny_watch` wake is saved like an owner's message, so the conversation does
  not say what the owner typed. `POST /api/threads/:id/message` on the server does.
- A project has a System Prompt that reaches every thread of it.

## Goals / Non-Goals

**Goals:** react to children without polling; keep children out of each other's
files; keep the plan and the rules outside the conversation.

**Non-Goals:** nested crews, a task graph, limits of a crew's size or cost, any
change of the factory.

## Decisions

### D1. The crew is read from the stored rows

A child is a thread with `source = 'agent-spawn'` whose `parent_thread_id` is an
Orchestrator thread. Archived children cause no wake. There is no membership table.

### D2. The default mode follows the parent's stored policy

The runner sends no mode the agent did not name, and both places that create a
child read the parent's stored policy: `worktree` for an orchestrator, `local`
for any other thread. A scratch thread stays `local`, since it has no git.

A project without git cannot have a worktree: the child's setup fails and the
orchestrator is woken with the failure. It is not replaced silently by `local`,
since the children would share files.

_Alternative:_ send every spawn of an orchestrator through the server. Only a
limit of places needs that, and it moved to `orchestrator-sandbox-crew`.

### D3. The wake names states, not text

Events: ended, failed, stopped, interrupted, waits for a person. The text is a
template with thread links and states. A child's title, question and words are
left out, because a wake is read as funny's own. The orchestrator reads the child
with `funny_read_thread`.

A runner resumes by itself the threads its restart interrupted, so an interrupted
child is an event only after 2 minutes.

### D4. A durable sweep, with the status write as a nudge

`thread_crews` has one row per orchestrator: the last state seen of each child,
the wakes left and a version. The row is made when a child is recorded, with the
state of the earlier children, so old endings cause no wake.

A status write asks for an early pass; a pass every 30 seconds finds what a
restart or a lost signal missed. A wake is claimed with a compare-and-set on the
version and put back if its delivery fails. The steps shared with
`factory_run_wakes` (claim, deliver, put back) are extracted, not copied.

Ends wait 10 seconds for siblings. A failure or a wait for a person does not. The
state is read again when the wake is sent, so a child that works again by then
causes none. The state key includes the time the turn ended, so a child that ends
again after a message is a new event.

### D5. Only an idle orchestrator is woken, and Stop is respected

Events wait while the orchestrator works or waits for its owner. They also wait
after the owner stopped it: a wake would undo the stop. They arrive after the
next turn the owner starts. The account and its access to the project are checked
as for any work that starts with nobody asking (`mayStartWork`).

### D6. Wakes are bounded between the owner's messages

At most 50 in a row without a message from the owner. The last one says so, and
the owner's next follow-up from funny restores them. With no budget yet, this is
what stops a crew and its orchestrator from waking each other all night.

### D7. Notes are files in a folder of the orchestrator's own

The folder is `<data dir>/orchestrator-notes/<userId>/<threadId>/` on the runner,
outside every checkout. `Write` and `Edit` are allowed only when the path, with
symlinks resolved, is inside it. This is decided in the pre-tool hook before any
saved rule or permission mode, like every other refusal of the policy, so a prompt
cannot widen it. There is still no shell.

The `[ORCHESTRATOR]` block names the folder and tells the agent to keep its plan
there and to read it first after a wake. The owner opens and edits the files from
the thread. The folder is removed with the thread.

_Alternatives:_ write anywhere in the repository (it would end up developing), or
only in `openspec/` and `docs/` (it dirties the owner's branch, and a child in a
worktree does not see the files without a commit).

### D8. Rules are a project setting, not a model's file

`projects.crew_rules` (up to 4,000 characters) is edited beside the System Prompt
by who may edit that. At each start of a child of an orchestrator, its text goes
in a `[CREW RULES]` block, through the same path as the System Prompt, so every
provider gets it. A changed rule reaches a child at its next start.

`CLAUDE.md` would tie the rules to one model, and the System Prompt reaches every
thread, the orchestrator included. No agent tool writes the setting. Rules give a
child no permission.

### D9. The policy chosen at creation says who coordinates

There is no second setting for a coordinator. The descriptions of
`funny_spawn_thread` and `funny_send_to_thread` tell a Default thread to use them
only when its owner asks for it, and otherwise to do the work or propose the
split. An orchestrator gets the descriptions without that limit.

It is an instruction because the server cannot tell whether the owner asked. What
holds without the agent's cooperation is what exists today: a message to a thread
the sender did not start is held, and the limits on messages between threads.

An orchestrator's child has the Default policy, so the instruction also keeps a
child from starting a crew of its own. It may still write to its orchestrator.

_Alternative:_ take both tools from Default threads. The owner could then not ask
a working thread to start another one.

### D10. A held message names the receiver's orchestrator

When the receiver is an orchestrator's child (D1) and the sender is not that
orchestrator, the held message shows a link to the orchestrator. It is read from
the stored rows when the message is shown, never from what the sender wrote, and
it changes no delivery rule: a thread its owner set to take messages directly
still takes them.

## Risks / Trade-offs

- **A child that also writes to its orchestrator causes two turns** → the
  `[ORCHESTRATOR]` block says a brief need not ask for a message at the end.
- **The computer can be off** → the wake waits for the owner's runner and goes to
  no other.
- **Nothing limits how many children work at once yet** → D6 bounds the loop; the
  places come with `orchestrator-sandbox-crew`.
- **A Default thread can ignore D9** → its messages to threads it did not start are
  held anyway; a thread it starts is visible under it, and the owner can stop it.
- **A worktree starts from the parent's commit** → uncommitted changes of the
  checkout do not reach a child; the tool says so.

## Migration Plan

Add the table, deploy the server, then the runners. A runner from before the
change refuses a wake, which is put back and delivered once it is updated, and
keeps `local` as its default. An existing orchestrator gets its row when it next
starts a child, and only later events wake it.

## Open Questions

- Should a crew include factory runs? The owner decides after using this.
