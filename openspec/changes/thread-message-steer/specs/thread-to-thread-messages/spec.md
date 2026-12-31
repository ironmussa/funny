# thread-to-thread-messages Specification Delta

## ADDED Requirements

### Requirement: The sender chooses how its message reaches a running turn

An agent SHALL be able to send its message in one of three modes:

- `queue`, the default: it waits for the running turn to end;
- `steer`: it redirects the running turn, in the same session, without ending the agent's process;
- `interrupt`: it stops the running turn and starts one with the message, in the same session, at
  the effort and permission mode the stopped turn had.

`steer` and `interrupt` SHALL be accepted only between a thread and a thread it started with
`funny_spawn_thread`, in either direction. For any other pair, and for an unknown mode, the message
SHALL be refused with a reason the agent can read, and nothing SHALL be stored.

A message SHALL wait in the queue, whatever its mode, when:

- the receiving agent is starting, or waits for its user to answer a question, a plan or a
  permission;
- the running turn is one a follow-up never cuts (Claude at effort `xhigh` or `max`);
- the running turn cannot take it.

When no turn is open, `steer` and `interrupt` SHALL start a turn, also while a background command of
the receiving thread runs, which SHALL go on. A message that was held SHALL be delivered as `queue`
when the owner sends it. A message SHALL NOT be lost because its mode could not be applied.

#### Scenario: Parent redirects its child

- **WHEN** a thread sends a message with mode `steer` to a thread it spawned whose turn is running
- **THEN** the running turn reads the message at once, and the agent's process and session go on

#### Scenario: Interrupt

- **WHEN** a thread sends a message with mode `interrupt` to a thread it spawned whose turn is running
- **THEN** that turn stops and a new one starts with the message in the same session

#### Scenario: Not a spawned pair

- **WHEN** a thread sends a message with mode `steer` to a thread that takes messages directly but
  that it did not spawn
- **THEN** the message is refused, saying why, and nothing is stored

#### Scenario: Receiver waits on a question

- **WHEN** a message with mode `interrupt` reaches a thread whose agent waits for the user's answer
- **THEN** the question stays open and the message waits in the queue

#### Scenario: Deep thinking

- **WHEN** a message with mode `steer` or `interrupt` reaches a Claude turn at effort `max`
- **THEN** the turn goes on, the message waits in the queue and the sender is told why

#### Scenario: Held message

- **WHEN** a message sent with mode `steer` from a sandbox thread is held and the owner sends it
  while a turn is running
- **THEN** it waits in the queue

### Requirement: The sender is told what its message did

The answer to a sent message SHALL say what really happened: it started a turn, redirected the
running one, interrupted it, waits in the queue and why, or is held and why. When that is not known
within a bounded wait, the answer SHALL say it is not confirmed, and the delivery SHALL go on. The
system SHALL NOT say or imply that a queued message was read.

#### Scenario: Queued

- **WHEN** a message waits in the receiving thread's queue
- **THEN** the sending agent is told it was not read yet, what it waits for, and the message's id in
  the queue, with which it can take the message out

#### Scenario: Slow delivery

- **WHEN** the receiving thread's runner does not answer within the bounded wait
- **THEN** the sending agent is told the outcome is not confirmed and how to check it, and the message
  is still delivered

## MODIFIED Requirements

### Requirement: A delivered message is a follow-up attributed to its sender

A delivered message SHALL reach the receiving thread as a follow-up: it SHALL start a turn when the
receiving agent is idle, and SHALL wait in the thread's queue while a turn is running, unless its
sender chose another delivery mode and may use it. It SHALL run with the receiving thread's own model, permission mode and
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

- the receiving thread already has 5 held messages;
- the sending thread has sent 20 messages in the last hour;
- the message would be the fourth in a chain, where a chain is a message sent by an agent whose
  current turn was itself started or redirected by a message from another thread.

A turn that a message redirects SHALL be as deep in the chain as the deeper of the turn and the
message.

A refused message SHALL NOT be stored and SHALL NOT reach the receiving thread.

#### Scenario: Ping-pong

- **WHEN** thread A messages B, B's turn started by that message messages A, and A's turn started by
  that message messages B, and that turn messages A again
- **THEN** the fourth message is refused for being too deep a chain

#### Scenario: Flood

- **WHEN** a thread has sent 20 messages in the last hour and sends another
- **THEN** the message is refused and the agent is told when it may send again

#### Scenario: Two threads redirect each other

- **WHEN** a thread and the thread it spawned keep redirecting each other's running turn
- **THEN** the fourth message of the chain is refused
