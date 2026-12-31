# agent-secret-requests Specification

## Purpose

Lets an agent ask its thread's owner for a credential through a private card in the thread, so the value reaches the agent's commands without ever being pasted into the chat, stored in the thread's history or sent to the model.

## Requirements

### Requirement: An agent can ask for a secret

An agent SHALL be able to ask the thread's owner for a secret. The request SHALL carry a variable name, a reason shown to the owner, and the delivery wanted (`secret` or `file`). The tool SHALL return at once with the request's id, without the value. A read-only thread SHALL NOT be offered the tool.

#### Scenario: Agent asks for an API key

- **WHEN** an agent in a project thread asks for `STRIPE_KEY` with delivery `secret` and the reason "run the billing integration tests"
- **THEN** a secret request card appears in the thread, and the tool answers with the request id and that the owner has been asked

#### Scenario: Read-only thread

- **WHEN** an agent starts for a read-only thread
- **THEN** it is not offered the secret request tool

#### Scenario: Name that may not be a secret

- **WHEN** an agent asks for a reserved or invalid name such as `PATH` or `GH_TOKEN`
- **THEN** the request is refused with the reason and no card appears

### Requirement: Only the thread owner answers

Only the thread's owner SHALL be able to answer or decline a secret request, and only from a browser session. A `steer` sharee, another member, an agent, a message from another thread and the public API SHALL NOT answer one.

#### Scenario: Steer sharee opens the thread

- **WHEN** a `steer` sharee views a thread with a pending secret request
- **THEN** the card shows that the owner has been asked for a secret, offers no input, and an answer sent on the sharee's behalf is refused with 404

#### Scenario: Owner declines

- **WHEN** the owner declines the request
- **THEN** no value is stored, and the agent receives a follow-up saying the owner declined and that it must not ask for the value in the chat

### Requirement: The value never enters the conversation

The value typed in a card SHALL NOT appear in any message, tool call input or output, realtime event, thread export, log or audit entry. The model SHALL learn only the outcome: the variable name or file path, or that the request was declined or expired.

#### Scenario: Answer is saved

- **WHEN** the owner answers a request
- **THEN** the thread's stored messages, the events sent to browsers and the follow-up the agent receives contain the variable name or file path and not the value

#### Scenario: The agent prints the value later

- **WHEN** the agent later runs a command whose output contains the delivered value (8 characters or more)
- **THEN** the stored and displayed output contains `[secret:NAME]` in its place

### Requirement: Delivery as a project secret

With delivery `secret`, the answer SHALL be saved as one of the owner's personal secrets in the thread's project, or as a shared secret when the owner has `manage` and chooses it. The reason SHALL become its description. The agent SHALL receive it as an environment variable from its next start, which the answer's follow-up starts. A project thread is required.

#### Scenario: Saved as a personal secret

- **WHEN** the owner answers a `secret` request for `STRIPE_KEY` without choosing shared
- **THEN** a personal secret `STRIPE_KEY` of the owner is stored, and the agent's next start has `STRIPE_KEY` in its environment and lists it in its system prompt

#### Scenario: Existing secret of the same name

- **WHEN** the owner already has a personal secret with the requested name
- **THEN** the card says so and saving replaces its value, as saving in settings does

#### Scenario: Sandbox thread

- **WHEN** the thread runs in a sandbox
- **THEN** the card offers the secret's sandbox availability, and the sandbox agent receives the value only if it is on

#### Scenario: Scratch thread

- **WHEN** an agent in a scratch thread asks with delivery `secret`
- **THEN** the request is refused with a message to use delivery `file`

### Requirement: Delivery as a file

With delivery `file`, the value SHALL be written on the thread's runner to a file outside the thread's checkout, readable only by the runner's user, in a directory the agent finds through `FUNNY_SECRET_FILES_DIR`. The file SHALL be removed after 24 hours, and when the runner removes the thread's workspace. The server SHALL keep the value only until the runner has written it, and at most 24 hours.

#### Scenario: One-off command

- **WHEN** the owner answers a `file` request
- **THEN** the agent receives a follow-up naming the file, and a command `cat "$FUNNY_SECRET_FILES_DIR/<id>"` run by the agent prints the value

#### Scenario: Expiry

- **WHEN** 24 hours have passed since the file was written
- **THEN** the file no longer exists, and the server holds no copy of the value

#### Scenario: Thread workspace removed

- **WHEN** the runner removes the thread's worktree or scratch directory (the thread was archived or deleted)
- **THEN** its secret files are removed from the runner

#### Scenario: Thread archived before the runner took the value

- **WHEN** the thread is archived or deleted while an answered value waits for its runner
- **THEN** the server wipes the value and no runner receives it

### Requirement: Requests end

A pending request SHALL expire 30 minutes after it was made, and SHALL be cancelled when the thread is archived or deleted. An expired or cancelled request SHALL NOT accept an answer. Each request SHALL be answered at most once. When an agent asks for a name its thread has a pending request for with the other delivery, the new request SHALL replace it: the old one is cancelled without a follow-up, so only one card per name is open and none expires later telling the agent that a secret is missing.

#### Scenario: Owner answers too late

- **WHEN** the owner answers a request that expired
- **THEN** the answer is refused, no value is stored, and the agent received a follow-up saying the request expired

#### Scenario: Two answers at once

- **WHEN** two browser tabs answer the same request at the same time
- **THEN** exactly one answer is stored and the other is refused as already answered

#### Scenario: The same secret asked for with both deliveries

- **WHEN** an agent asked for a secret as a project secret, then asks for it again as a file
- **THEN** the project secret request is cancelled and refuses an answer, only the file request's card can be answered, and the agent never receives a follow-up saying the first one expired

### Requirement: Requests are limited

A thread SHALL have at most 10 pending secret requests, and a user's threads SHALL make at most 20 secret requests per hour. A value SHALL be non-empty and at most 32 KiB. An agent that asks again for a name its thread already has a pending request for, with the same delivery, SHALL get that same request back, with the new reason and a fresh expiry, and it SHALL NOT count toward either limit.

#### Scenario: Too many pending requests

- **WHEN** an agent asks for an eleventh secret while ten of its thread's requests are pending
- **THEN** the request is refused with the reason and no card appears

#### Scenario: Asking again for a pending secret

- **WHEN** an agent asks again for a secret whose request in its thread is still pending
- **THEN** it gets the same request, renewed, and its card shows again in the new message, even when the thread is at the limit

### Requirement: Secret requests are audited

The system SHALL record an audit entry when a secret request is made, answered, declined, expired, replaced by a newer request for its name, or delivered, identifying the thread, the owner, the variable name and the delivery, and never the value.

#### Scenario: Answer audited

- **WHEN** the owner answers a request with delivery `file`
- **THEN** audit entries record the answer and the delivery to the runner, with the name and no value

### Requirement: An agent can ask to delete a project secret

An agent SHALL be able to ask its thread's owner to delete a project secret, by name and scope, with a reason. Nothing SHALL be deleted until the owner approves it from a browser session, with the access the settings screen asks for at that time (`steer` for their personal secret, `manage` for a shared one). The scope SHALL default to the personal one, and the card SHALL say when the secret is shared. The request SHALL expire like a request for a secret, and the agent SHALL learn the outcome from a follow-up. A sandbox, read-only, scratch, factory or automation thread, and one shared for steering, SHALL be refused.

#### Scenario: Owner approves

- **WHEN** an agent asks to delete `STRIPE_KEY`, the owner has a personal and a shared secret of that name, and the owner approves
- **THEN** only the personal one is deleted, and the agent is told it was deleted

#### Scenario: Owner declines or does not answer

- **WHEN** the owner declines the request, or it expires
- **THEN** the secret stays, and the agent is told it was not deleted

#### Scenario: Only a shared secret exists

- **WHEN** an agent asks to delete `STRIPE_KEY` without naming the shared scope and only a shared one exists
- **THEN** no card appears and the answer says a shared one exists
