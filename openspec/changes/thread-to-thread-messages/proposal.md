# Proposal

## Why

An agent can read another of its owner's threads (`funny_read_thread`, `funny_thread_changes`),
search them, and start a new one (`funny_spawn_thread`), but it cannot write to a thread that
already exists. When one thread's work runs into another thread's (a push blocked by findings
in commits another thread made), the agent can only describe the problem to the user, who then
copies it into the other thread by hand. A way for one thread to ask another for something,
with the owner in control, removes that relay.

## What Changes

- A new `funny_send_to_thread` tool in the agent's `funny` MCP server: given a thread (id or
  funny link) and a message, it sends that message to another thread of the same owner.
- The receiving thread shows the message as sent by another thread, with a link to the
  sender, never as if the owner had typed it. Its agent is told so in the same terms.
- By default the message is **held**: it waits in the receiving thread until the owner sends
  it or discards it. The owner can let a thread's messages from other threads go straight
  through (a per-thread setting, off by default). A sent message is delivered as an ordinary
  follow-up of the receiving thread: it starts a turn, or waits in its queue while one is
  running, and runs under the receiving thread's own model and permission mode.
- Only threads of the sender thread's owner can be reached; a shared thread, another user's
  thread, the sender itself, an archived thread and a read-only (factory role) thread cannot.
  The server decides, from the stored threads, never from the model.
- Limits against loops and floods: a cap on held messages per receiving thread, on messages
  per sender per hour, and on how many thread-to-thread hops a chain may take.
- Every message sent, held, delivered or discarded is recorded as a background activity of the
  owner.
- Out of scope: waiting for or reading back the receiver's answer (the sender can already read
  the thread), messages to other users' threads, and broadcasting to several threads.

## Capabilities

### New Capabilities

- `thread-to-thread-messages`: an agent sends a message to another of its owner's threads:
  who may send to which thread, how the message is shown and attributed, holding for the
  owner's confirmation, delivery as a follow-up, and the limits against loops.

### Modified Capabilities

- `background-activities`: a message one thread sends to another becomes a tracked operation.

## Impact

- **Runtime:** a tool definition next to `agent-thread-tools.ts` (`funny_read_thread`), reached
  through the existing `funny` MCP server; it calls the server over the data channel.
- **Server:** a new data-channel type with its rule in `DATA_SCOPE_RULES`; a service that
  authorizes, stores and delivers the message; delivery to the receiving thread's runner
  through `withRunnerFor` and the certified sink, as the owner, with the existing follow-up
  route; a table for held messages (migration) and a column on threads for the per-thread
  setting; tRPC procedures for the owner to send, discard and change the setting.
- **Shared:** the message's sender (`messages.author` / a new source field) so the UI and the
  receiving agent can tell an inter-thread message from the owner's.
- **Client:** a held-message card in the receiving thread (send / discard), the sender chip on
  delivered messages, the per-thread setting, and the activity rows.
- **Security:** a new path by which one agent's output becomes another agent's prompt; holding
  by default and the owner-only rule are what keep it inside the existing trust boundary.
