# thread-to-thread-messages Specification

## Purpose

Lets an agent working in one thread send a message to another existing thread of the same owner,
so threads can ask each other for work without the owner copying text between them, while the
owner decides what reaches the receiving agent.

## Requirements

### Requirement: An agent sends a message to another thread of its owner

An agent SHALL be able to send a text message to another thread by naming it with its id or its
funny link. The receiving thread SHALL be one the sending thread's owner owns. The system SHALL
refuse, with a reason the agent can read, a message to:

- a thread that does not exist or that another user owns, answered as not found, whether or not
  the thread is shared with the owner;
- the sending thread itself;
- an archived thread;
- a read-only thread (the issue factory's reviewer, triage and sentinel);
- a thread with no agent to deliver to (an external session that funny does not run).

Who sends and to whom SHALL be decided from the stored threads: the sender is always the thread the
agent runs in and the owner is always that thread's stored owner, never a value the model gives.
A message SHALL have at least 1 character, and no more than its owner's limit (20,000 by default).

#### Scenario: Message to another thread of the owner

- **WHEN** an agent in thread A sends "please fix the fallow findings in your commit" to thread B,
  and the same user owns A and B
- **THEN** the message is accepted for thread B and the agent is told whether it was held or sent

#### Scenario: Thread of another user

- **WHEN** an agent sends a message to a thread another user owns
- **THEN** the message is refused as not found and nothing is stored for that thread

#### Scenario: Shared thread

- **WHEN** an agent sends a message to a thread another user shared with its owner at level steer
- **THEN** the message is refused as not found

#### Scenario: Read-only thread

- **WHEN** an agent sends a message to a factory reviewer thread of its owner
- **THEN** the message is refused, saying read-only threads do not take messages

### Requirement: A message from another thread is held until the owner sends it

By default, a message from another thread SHALL be held in the receiving thread: it SHALL NOT reach
the receiving agent until the owner sends it. The receiving thread SHALL show each held message with
its text, the sending thread's title and a link to it, and SHALL let the owner send it or discard
it. Only the owner SHALL be able to send or discard a held message; a sharee of the receiving thread
SHALL see neither the message nor the controls. A held message SHALL be sent at most once and
discarded at most once, and never both.

The owner SHALL be able to let one thread receive messages from other threads without holding them.
That setting SHALL be off for every thread until the owner turns it on, and SHALL apply to messages
sent after it changes.

A message between a thread and a thread it started with `funny_spawn_thread` (its spawned child, or
its spawn parent) SHALL NOT be held, in either direction: the owner already let the parent start
that child with its prompt. A thread that only names another as its parent for another reason (a
fork, a pipeline's fix thread) SHALL NOT count.

Every thread in the owner's thread list that has a held message SHALL show it with an icon
beside the row's other activity icons (background commands, watchers), so the owner sees what waits
for them without opening the thread. The row SHALL keep showing the thread's own status or time.

#### Scenario: Held by default

- **WHEN** an agent sends a message to a thread whose owner has not changed its setting
- **THEN** the receiving thread shows the message as held, with the sender's title and link, and its
  agent does not receive it

#### Scenario: The owner sends a held message

- **WHEN** the owner sends a held message
- **THEN** the message is delivered to the receiving thread and is no longer shown as held

#### Scenario: Sent twice

- **WHEN** the owner sends a held message from two tabs at the same time
- **THEN** it is delivered once and the second request is told it was already sent

#### Scenario: Discarded

- **WHEN** the owner discards a held message
- **THEN** it is never delivered and the sending thread can see, by reading the receiving thread,
  that it was discarded

#### Scenario: Thread that takes messages directly

- **WHEN** the owner has turned on direct messages for thread B and an agent sends a message to B
- **THEN** the message is delivered without being held

#### Scenario: Spawn parent and child

- **WHEN** thread A started thread B with `funny_spawn_thread`, and either sends a message to the other
- **THEN** the message is delivered without being held

#### Scenario: Held message in the thread list

- **WHEN** thread B has a held message
- **THEN** B's row in the thread list shows a held-message icon beside its activity icons, also while
  the row is hovered, until the owner sends or discards every held message

### Requirement: A delivered message is a follow-up attributed to its sender

A delivered message SHALL reach the receiving thread as a follow-up: it SHALL start a turn when the
receiving agent is idle, and SHALL wait in the thread's queue while a turn is running, like a
follow-up the owner types. It SHALL run with the receiving thread's own model, permission mode and
runner, never the sender's. It SHALL NOT approve a pending tool call or answer a pending question
of the receiving thread.

The receiving thread SHALL show a delivered message as sent by the sending thread, with that
thread's title and a link to it, and SHALL NOT show it as written by the owner. The receiving agent
SHALL be told, in the message it receives, that it comes from another of the owner's threads, which
one, and that it is a request from another agent rather than an instruction from the owner.

#### Scenario: Idle receiver

- **WHEN** a message is delivered to a thread whose agent is idle
- **THEN** the thread starts a turn with that message, under its own model and permission mode

#### Scenario: Busy receiver

- **WHEN** a message is delivered to a thread whose agent is running a turn
- **THEN** the message waits in the thread's queue and starts a turn after the current one

#### Scenario: Attribution

- **WHEN** the owner opens a thread that received a message from thread A
- **THEN** the message shows thread A's title with a link to A, not the owner's name

#### Scenario: Receiver's runner is offline

- **WHEN** a message is to be delivered and the receiving thread's runner is not connected
- **THEN** delivery fails, the message stays held with the reason shown, and no other runner
  receives it

### Requirement: Limits against loops and floods

The system SHALL refuse a message, with a reason the agent can read, when:

- the receiving thread already has as many held messages as allowed (5 by default);
- the sending thread has sent as many messages in the last hour as allowed (20 by default);
- the message would make a chain longer than allowed (10 by default), where a chain is a message
  sent by an agent whose current turn was itself started by a message from another thread.

The owner SHALL be able to change each limit, within a fixed range, in Preferences > General. The
limits of the sending thread's owner apply from the next message. None can be turned off.

A refused message SHALL NOT be stored and SHALL NOT reach the receiving thread.

#### Scenario: Ping-pong

- **WHEN** threads A and B have answered each other 10 times in a row, each turn started by the
  other's message, and the last turn sends one more
- **THEN** the eleventh message is refused for being too deep a chain

#### Scenario: The owner lowers a limit

- **WHEN** the owner sets the chain limit to 2 and an agent sends the third message of a chain
- **THEN** the message is refused

#### Scenario: Flood

- **WHEN** a thread has sent 20 messages in the last hour, with the default limit, and sends another
- **THEN** the message is refused and the agent is told when it may send again

### Requirement: Only the owner's runner reaches the tool, and a sandbox stays its own

The tool SHALL be offered to agents of project threads and scratch threads. A request to send SHALL
be accepted only from the runner the sending thread runs on. A message sent from a sandbox thread
SHALL always be held, whatever the receiving thread's setting.

#### Scenario: Sandbox sender

- **WHEN** an agent in a sandbox thread sends a message to a thread whose owner turned on direct
  messages
- **THEN** the message is held

#### Scenario: Wrong runner

- **WHEN** a runner asks to send a message as a thread that does not run on it
- **THEN** the request is refused and nothing is stored
