# factory-spec Specification

## Purpose

Lets the team settle an issue's open product decisions with an agent before the factory
implements it, and holds the implementer and the reviewer to the spec the team approved.

## Requirements

### Requirement: A spec writer holds the conversation

When the `spec` node parks a run, the system SHALL put it in `needs_spec`, holding no
concurrency slot, and SHALL start a spec writer: a read-only agent on a new thread of the
enabler, given the issue's text and triage's open decisions as inputs, never inlined in its
prompt. The spec writer SHALL NOT write to the repository or the issue, and SHALL NOT be given
another agent's thread. Nothing SHALL be posted on the issue. The enabler SHALL be notified that
the run waits on the spec.

#### Scenario: Open product decisions

- **WHEN** triage answers `needs_spec` with three open decisions
- **THEN** the run is `needs_spec`, the factory's free slots do not count it, a spec writer
  thread exists for the run, and the issue gets no comment

#### Scenario: The spec writer cannot write

- **WHEN** a spec writer tries to edit a file in its checkout
- **THEN** the edit is denied

### Requirement: Every spec writer turn ends with a validated result

Each turn of the spec writer SHALL end with a structured result that the system validates: either
questions (at least one, each with optional proposed answers) or a spec draft as described in "A
spec draft follows the to-spec template". An invalid result SHALL get one request on the same
thread to emit it again; a result still invalid SHALL leave the run in `needs_spec` with the
reason shown, and a member can follow up on the thread or retry the spec. The system SHALL store
the latest valid result on the run and notify the enabler of each new one.

#### Scenario: The writer asks

- **WHEN** a spec writer turn ends with two questions
- **THEN** the run shows two open questions and the enabler is notified

#### Scenario: A member answers

- **WHEN** a member answers the questions as a follow-up on the spec writer's thread and its next
  turn ends with a draft
- **THEN** the run stores the draft, replacing the questions, and shows it as waiting for approval

#### Scenario: An invalid draft twice

- **WHEN** a draft without a validation checklist is emitted, asked again, and emitted again
  without one
- **THEN** the run stays in `needs_spec` and shows that the spec writer gave no valid spec

### Requirement: Only a member approves a spec

A member with `steer` on the factory's project SHALL be able to approve the stored draft from
their browser session, naming the draft they saw. The system SHALL refuse the approval when the
stored draft has changed since, when the run is not `needs_spec`, or when the draft is not the
latest result. On approval the system SHALL store the spec with who approved it and when, store
the draft's contract as the run's triage contract, and send the run back to the queue at its
earlier position, by compare-and-set from `needs_spec`. No agent SHALL approve a spec; an agent
MAY ask a member to approve one, which shows the draft on a card the member answers.

#### Scenario: Approving the draft shown

- **WHEN** a member approves the draft the run shows
- **THEN** the run is back in the queue ahead of runs sent after it, and its stored triage is
  `ready` with the draft's contract

#### Scenario: The draft changed meanwhile

- **WHEN** a member approves a draft and the spec writer stored a newer one before the approval
  arrived
- **THEN** the approval is refused and the member sees the newer draft

#### Scenario: An agent cannot approve

- **WHEN** an agent asks to approve a spec through the factory tools
- **THEN** no spec is approved, and a card asking the member to approve it appears

### Requirement: An approved spec binds the implementer

The implementer's first prompt for a run with an approved spec SHALL contain the spec. The
prompt SHALL tell the implementer that the spec's decisions are not its to change, and that a
choice the spec leaves open is decided and stated in the pull request. When the factory's Commit
spec setting names a path, the implementer SHALL be told to commit the spec there, with the
issue number in the name. An approved spec SHALL NOT be discarded when the issue changes; a
member can reopen it.

#### Scenario: Implementing from a spec

- **WHEN** a run with an approved spec is admitted
- **THEN** triage does not run again and the implementer's first prompt contains the spec's
  decisions and validation checklist

#### Scenario: The issue is edited after approval

- **WHEN** the issue of a run with an approved spec is edited before the run is admitted
- **THEN** the run keeps its spec and is not triaged again

### Requirement: A member can reopen a spec

A member with `steer` SHALL be able to reopen the spec of a run that is `needs_spec`, or of a run
with an approved spec that has not started implementing or has parked. Reopening SHALL keep the
earlier conversation's thread, drop the approval, and put the run in `needs_spec` with the spec
writer asked to revise it.

#### Scenario: Revising after a failed run

- **WHEN** a member reopens the approved spec of a `waiting_human` run
- **THEN** the run is `needs_spec`, its spec is no longer approved, and the spec writer's thread
  gets a follow-up asking for a revision

### Requirement: The spec is visible to members and agents

The run's detail panel SHALL show the stored spec result: its open questions with a link to the
spec writer's thread, or its draft with an Approve action for members with `steer`, or the
approved spec with who approved it. The factory tool that reads one run in detail SHALL return
the spec and its approval state.

#### Scenario: Reading a run with an approved spec

- **WHEN** an agent reads a run with an approved spec through the factory tools
- **THEN** the result contains the spec's decisions and who approved it

### Requirement: The spec stage is a node of the run's flow

A factory flow SHALL be able to declare a `spec` node, which accepts only `provider`, `model` and
`effort`. Triage SHALL be offered the `needs_spec` answer only when the run's flow has a `spec`
node; otherwise a `needs_spec` answer SHALL be treated as an invalid triage result. A run already
in `needs_spec` SHALL stay there, and can still be answered and approved, when its flow loses the
node.

#### Scenario: A flow without a spec node

- **WHEN** a factory runs a flow that has `triage` and no `spec` node
- **THEN** triage can answer `ready`, `needs_info`, `too_big` or `already_done`, and never
  `needs_spec`

#### Scenario: A flow with a spec node

- **WHEN** a factory runs a flow with a `spec` node after `triage`
- **THEN** triage can answer `needs_spec`

#### Scenario: The node is removed while a spec is open

- **WHEN** a run is `needs_spec` and the flow on the default branch no longer has a `spec` node
- **THEN** the run stays in `needs_spec` and can still be answered and approved

#### Scenario: An option the node does not take

- **WHEN** a flow's `spec` node sets `prompt` or `permission_mode`
- **THEN** the flow is refused, naming the field and the fields the node accepts

### Requirement: The spec node passes or parks

The `spec` node SHALL pass without starting an agent when the run's triage is `ready` without a
spec, and SHALL pass with the approved spec available to later steps as `{{spec}}` when the run
has an approved spec. When the run's triage is `needs_spec` and no spec is approved, the node
SHALL park the run in `needs_spec` and the flow SHALL stop there.

#### Scenario: A ready issue

- **WHEN** triage answers `ready` and the flow reaches the `spec` node
- **THEN** the node passes, no spec writer thread is created, and the next step starts

#### Scenario: Back with an approved spec

- **WHEN** a run whose spec was approved is admitted again
- **THEN** triage does not run again, the `spec` node passes, and the implementer's first prompt
  contains the approved spec

### Requirement: Validate flow checks the spec node

Validate flow SHALL refuse a flow whose `spec` node does not depend, directly or through other
nodes, on its `triage` node, or that does not come before the flow's first agent step. It SHALL
refuse a flow with a `spec` node whose first agent prompt never uses `{{spec}}`. A factory SHALL
NOT be enabled with a flow refused for these reasons.

#### Scenario: Spec before triage

- **WHEN** a flow declares `spec` with no dependency on `triage`
- **THEN** Validate flow refuses it, saying the spec node needs triage's open decisions

#### Scenario: The implementer ignores the spec

- **WHEN** a flow has a `spec` node and its `implement` prompt never uses `{{spec}}`
- **THEN** Validate flow refuses it, naming the prompt, and the factory cannot be enabled with it

### Requirement: A step is not named like a factory input

Validate flow SHALL refuse a flow with a step whose id is the name of an input the factory gives
every flow (`spec`, `spec_commit_path`, `repo`, `branch`, `base_branch`, `factory_id`,
`stack_branch`, `start_branch`), because a prompt would read the step's output where it means the
input.

#### Scenario: A spec step named spec

- **WHEN** a flow names its spec step `spec`
- **THEN** Validate flow refuses it, naming the step and its id, and the implementer never gets
  the step's output in place of the approved spec

### Requirement: The spec writer runs with the spec node's agent options

The spec writer SHALL run with the `spec` node's provider, model and effort, resolved like any
other factory step's (the factory's step override, then the node, then the flow's defaults, then
the project's), including when it is started again outside the flow.

#### Scenario: The node chooses the model

- **WHEN** a flow's `spec` node sets `model: opus` and `effort: high`
- **THEN** the spec writer's thread runs on that model and effort

#### Scenario: Started again after the runner was offline

- **WHEN** the spec writer of a run could not start because the runner was offline, and starts
  when it comes back
- **THEN** it runs on the model and effort the `spec` node resolved when the run parked

### Requirement: A spec draft follows the to-spec template

A draft SHALL hold, from the user's perspective, a problem statement and a solution; a numbered
list of user stories, each with an actor, a feature and a benefit; the product decisions taken
with their answers; implementation decisions; testing decisions; what is out of scope; optional
further notes; a validation checklist of at least one item; and the run's contract.

#### Scenario: A complete draft

- **WHEN** a spec writer emits a draft with a problem statement, a solution, three user stories,
  testing decisions, a checklist item and a contract
- **THEN** the run stores the draft and shows each section in that order

#### Scenario: A story without a benefit

- **WHEN** a draft has a user story with an actor and a feature and no benefit
- **THEN** the result is invalid and the spec writer is asked to emit it again

### Requirement: Implementation decisions name no file paths or code

A draft's implementation decisions SHALL describe the modules and interfaces built or changed,
schema and API contracts, and architectural choices, without file paths or code snippets. File
paths SHALL appear only in the contract's likely paths.

#### Scenario: Paths in a decision

- **WHEN** the spec writer is asked for a draft
- **THEN** its instructions say that implementation decisions name modules and interfaces, never
  file paths or code, and that paths go in the contract's likely paths

### Requirement: Testing decisions name the test seams

A draft's testing decisions SHALL state what a good test checks (external behavior, not
implementation details), the seams at which the change is tested, preferring existing seams and
the highest and fewest possible, the modules tested, and the prior art in the repository. When it
proposes a new seam, the spec writer SHALL ask the team to confirm it before drafting.

#### Scenario: A new seam

- **WHEN** the spec writer finds no existing seam to test the change and proposes a new one
- **THEN** its turn ends with a question asking the team to confirm the seam, not with a draft

#### Scenario: An existing seam

- **WHEN** the change can be tested at a seam the repository already tests through
- **THEN** the draft names that seam and the existing tests it follows

### Requirement: The spec uses the repository's vocabulary

The spec writer SHALL read the repository's domain glossary and the decision records about the
area it specifies, when they exist, use the glossary's terms in the draft, and not contradict a
recorded decision without saying so in the draft.

#### Scenario: A glossary term

- **WHEN** the repository's glossary defines a term for the concept the issue describes in other
  words
- **THEN** the draft uses the glossary's term
