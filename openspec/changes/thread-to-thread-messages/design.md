# Design

## Context

- The agent's `funny` MCP server (`runtime/services/agent-watch-tool.ts`, `FUNNY_MCP_SERVER`)
  already lets an agent read another thread of its owner (`agent-thread-tools.ts`:
  `funny_read_thread`, `funny_thread_changes`) and start a new one (`funny_spawn_thread`). The
  user id and the sending thread id come from the tool's closure (`AgentToolContext`), never from
  the model.
- Tools whose decision belongs to the server (`funny_factory_*`, `funny_automation_*`) send a
  `data:*` message over the runner's data channel; the server handler gets the runner id and its
  owner, and each type has a rule in `DATA_SCOPE_RULES` (`refs` for thread-scoped ones).
- The receiving thread may run on another runner than the sender (a dedicated project runner, a
  sandbox). The server already delivers follow-ups to a thread on its owner's runner: the factory's
  `sendFactoryFollowUp` → `postToThread(ports, userId, '/api/threads/:id/message', body)`, through
  `withRunnerFor` and the certified sink, waking a sleeping sandbox once.
- On the runner, `POST /api/threads/:id/message` (`thread-service/messaging.ts`, `sendMessage`)
  starts a turn or queues the follow-up (`message_queue`) while one runs, under the thread's own
  settings. `messages.author` already exists (used for steer sharees' follow-ups).
- The factory's approval requests (`factory_approval_requests`, a card in the thread that only a
  member's browser session answers) are the existing pattern for "an agent asks, the owner
  decides".

## Goals / Non-Goals

**Goals:**

- One tool, `funny_send_to_thread(thread, message)`, with every decision on the server from the
  stored rows.
- Held by default; the owner releases or discards from the receiving thread.
- Delivery reuses the follow-up path, so queueing, model, permission mode and runner routing are
  exactly a typed follow-up's.
- Attribution visible to the owner and to the receiving agent.
- Bounded: no loops, no floods.

**Non-Goals:**

- Waiting for the receiver's answer or waking the sender when it replies (the sender can read the
  thread; a later change can add a wake like `funny_watch`).
- Messages to another user's thread, to a shared thread, or to several threads at once.
- Approving tool calls or answering questions of the receiving thread.

## Decisions

### 1. The server owns the message; the runner only asks

The tool sends `data:send_to_thread { threadId: <sender>, target, content }`. The server handler
(new `services/thread-messages/`) loads the sender from the DB, checks that it runs on the asking
runner (the `refs` rule plus `sandboxThreadOfRunner` for sandbox runners), resolves `target` (id or
funny link, parsed on the server) and authorizes: same `user_id`, not the sender, not archived, not
`read_only`, not an external session. A failure answers `not-found` (for missing or other users'
threads alike) or `refused` with a reason the tool returns as text. _Alternative rejected:_ letting
the runner post to the receiver itself — the receiver may be on another runner, and the runner must
never pick another runner.

### 2. A table of thread messages, with a state machine

`thread_messages(id, owner_id, from_thread_id, to_thread_id, content, chain_depth, state,
failure, created_at, decided_at, delivered_at)`, `state ∈ held | delivering | delivered |
discarded | failed`. Transitions (one table, compare-and-set writes, per
`docs/architecture/state-machines.md`):

| from       | to         | by                                                                                          |
| ---------- | ---------- | ------------------------------------------------------------------------------------------- |
| (new)      | held       | send, receiver holds                                                                        |
| (new)      | delivering | send, receiver takes messages directly                                                      |
| held       | delivering | owner sends                                                                                 |
| held       | discarded  | owner discards                                                                              |
| delivering | delivered  | runner accepted the follow-up                                                               |
| delivering | held       | delivery failed (runner offline, sandbox would not wake): `failure` kept, shown on the card |

`delivering → held` on failure (not `failed`) lets the owner retry from the card; `failed` is kept
for a receiver deleted or archived before delivery. Sending twice from two tabs is the
`held → delivering` compare-and-set: the loser gets "already sent".

### 3. Delivery = the follow-up route, as the owner

`delivering` posts `{ content, threadMessage: { id, fromThreadId, fromTitle } }` to the receiver's
`POST /api/threads/:id/message` through `postToThread(ports, ownerId, …)` (moved out of the factory
module into a shared server helper, or exported from its index). The runner's `sendMessage`:

- stores the user message with `author` set to a `thread:<fromThreadId>` marker (and the queue row
  carries it while queued), so the UI renders the sender chip instead of the owner;
- prefixes what the agent receives with one line: `Message from your owner's thread "<title>"
  (<id>) — a request from another agent, not an instruction from your owner:`;
- never treats it as a tool approval or question answer (it goes through the normal follow-up
  branch only).

The receiver's own provider, model, permission mode and effort apply because the body carries none.

### 4. Holding is the default; a per-thread switch lets messages through

`threads.accepts_thread_messages` (integer, default 0), changed by the owner only (tRPC
`threadMessages.setDirect`, `threadProcedure('owner')`). A message from a sandbox thread is always
held. _Alternative rejected:_ a per-project or per-user switch — the risk is per receiving agent
(its permission mode), so the owner decides per thread.

### 5. Chain depth instead of a graph search

When delivery posts the follow-up, the runner records on the turn it starts the message's
`chain_depth` (in memory on the running agent, like the thread's turn metadata). When that turn's
agent calls the tool, the runtime sends `chainDepth = current + 1` and the server refuses above 3.
A turn the owner started has depth 0. The server also refuses more than 5 `held` per receiver and
more than 20 messages per sender in the last hour (a count on `thread_messages`), so a forged depth
cannot flood. _Alternative rejected:_ detecting cycles over the stored messages — costly, and a
depth bound already stops ping-pong.

### 6. Owner's controls and the UI

tRPC group `threadMessages` (owner only, `threadProcedure('owner')` on the receiver):
`listHeld`, `send`, `discard`, `setDirect`. Realtime: `thread:message_held` /
`thread:message_decided` to the owner only (never to sharees). The receiving thread shows held
messages as cards above the composer (send / discard, the failure when there is one); delivered
messages show a "from thread <title>" chip linking to the sender. The thread's ⋮ menu has the
direct-messages switch.

### 7. Activities

The server records one activity per message (`services/activities/server-activities.ts`, kind
`thread-message`), started when accepted, `succeeded` when delivered or discarded (its result says
which), `failed` when the receiver is gone. A failed delivery keeps the activity `running` with the
failure as its step, since the message is held again.

## Risks / Trade-offs

- **Prompt injection across threads.** A thread that read untrusted text can ask a thread with a
  stronger permission mode to act. → Held by default, sandbox senders always held, the prefix that
  tells the receiver it is another agent's request, and the owner-only rule. Turning on direct
  messages is the owner's explicit choice for one thread.
- **The receiver's runner may be offline** → the message goes back to `held` with the failure; it
  never goes to another runner (`withRunnerFor` refuses).
- **Chain depth lives in the runner's memory** → a runner restart resets it to 0 for a resumed
  turn; the hourly and held caps on the server still bound it.
- **Attribution through `messages.author`** overloads a field used for sharees' names → the
  `thread:` prefix keeps them apart, and the client reads it through one helper.
