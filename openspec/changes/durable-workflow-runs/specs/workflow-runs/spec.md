# Spec Delta

## Purpose

Defines how a workflow runs on a thread as durable work: how a run starts, survives restarts, waits
for people, ends, and is shown to the person who started it.

## ADDED Requirements

### Requirement: A run keeps the definition it started with

Starting a workflow on a thread SHALL store the run with its definition, the definitions of the
workflows it calls and its inputs. Every later step, including after a restart, SHALL use that stored
definition. The definition SHALL be the thread checkout's; when it differs from the one the user was
shown, the run SHALL NOT start until the user accepts the thread's version. Missing required inputs,
unknown inputs and inputs of the wrong type SHALL be refused before a run is stored.

#### Scenario: The file changes during a run

- **WHEN** a run is working and an agent edits the workflow's file in the checkout
- **THEN** the run continues with the definition it started with

#### Scenario: The thread has another version

- **WHEN** the thread's checkout holds another version of the workflow than the one shown
- **THEN** no run starts, and the user is offered the thread's version by its file

#### Scenario: A required input is missing

- **WHEN** a user starts a workflow without a required input
- **THEN** the start is refused naming that input, and no run is listed

### Requirement: A run survives restarts

A working run SHALL continue after the server or the thread's runner restarts. A step that finished
SHALL NOT run again. An agent step that was working SHALL continue on the thread it had started. A
run SHALL be driven by one server process at a time, and another process SHALL take it over when its
driver stops.

#### Scenario: The server restarts during an agent step

- **WHEN** the server restarts while the second step's agent works
- **THEN** the first step is not repeated, no second agent thread is created, and the run continues
  when that agent finishes

#### Scenario: The server restarts between choosing and creating an agent's thread

- **WHEN** the server stops after it recorded that a step starts an agent and before it knows
  whether the thread was created
- **THEN** after the restart the step has exactly one agent thread

#### Scenario: Two server processes

- **WHEN** two server processes share a database and one that drives a run stops
- **THEN** the other continues the run, and at no time do both start its next step

### Requirement: A step with effects is not repeated by itself

When a runner loses a command, commit, push or pull request step before it reported a result, the
step SHALL fail saying that its outcome is unknown, and SHALL NOT run again unless the user resumes
the run. A server restart alone SHALL NOT lose such a step while its runner keeps running it.

#### Scenario: The server restarts during a command

- **WHEN** the server restarts while a command step runs on the runner
- **THEN** the run reads that command's result, and the command ran once

#### Scenario: The runner restarts during a command

- **WHEN** the runner restarts while a command step runs
- **THEN** the step fails saying its outcome is unknown, and the command is not started again

#### Scenario: Resumed after the lost step had done its work

- **WHEN** the user resumes a run whose commit or pull request step was lost after it had made the
  commit or opened the pull request
- **THEN** the step takes that commit or pull request as its result, and makes no second one

### Requirement: A run waits for its runner

When the thread owner's runner is not reachable, a step that has not started SHALL wait for it and
the run SHALL say so, for at most 24 hours; then the step fails. The run SHALL NOT use another
runner.

#### Scenario: Runner offline between steps

- **WHEN** a step ends and the owner's runner is offline
- **THEN** the run shows that it waits for the runner, and continues when it connects

### Requirement: An approval waits for as long as it needs

An approval step SHALL be stored with its message and optional deadline, and SHALL stay open across
restarts until it is answered, its deadline passes or its run ends. An approval SHALL be answered
once. A second answer SHALL be refused showing how it was answered. A rejection SHALL carry its
reason to the step's `on_reject` agent when it declares one. When the deadline passes the step SHALL
fail.

#### Scenario: Answered after a restart

- **WHEN** a run waits for approval, the server and the runner restart, and the user approves two
  days later
- **THEN** the run continues with the steps after the approval

#### Scenario: Answered in two tabs

- **WHEN** the user approves in one tab and then rejects in another
- **THEN** the approval stands, and the second tab says it was already approved

#### Scenario: Cancelled while waiting

- **WHEN** a run that waits for approval is cancelled
- **THEN** the approval closes and can no longer be answered

### Requirement: An agent step's structured output is enforced

An agent step with `output_format` SHALL succeed only with an answer that matches it. An answer that
does not match SHALL be sent back to the same agent with what is wrong, at most twice; then the step
SHALL fail with the last problem. Later steps SHALL read the validated fields. An `output_format`
that uses a schema feature funny does not support SHALL be refused when the workflow is validated.

#### Scenario: Corrected answer

- **WHEN** an agent answers without a required field and gives it when asked
- **THEN** the step succeeds and later steps read that field

#### Scenario: Answer never matches

- **WHEN** the first answer and both corrections do not match
- **THEN** the step fails naming the last problem, and its thread stays open to read

### Requirement: A run can be cancelled and resumed

The owner SHALL be able to cancel a working run: its agents and commands stop, its approvals close,
and it ends `cancelled`, which is final. The owner SHALL be able to resume a `failed` run: finished
steps are kept and the failed step runs again. A cancel and a run's own end that happen together
SHALL leave one end state.

#### Scenario: Cancel

- **WHEN** the owner cancels a run with an agent working
- **THEN** the agent stops, no further step starts, and the run is listed as cancelled

#### Scenario: Resume after a failure

- **WHEN** the third step of a run failed and the owner resumes it
- **THEN** the first two steps are not repeated and the third runs again

### Requirement: Only the thread's owner runs its workflows

Starting, reading, answering, cancelling and resuming a run SHALL be the thread owner's alone; for
anyone else the run SHALL NOT be found. Every step SHALL run on the owner's own runner. Before it
continues a run with no request from the owner, the server SHALL check that the account is active
and may still start work in the project; otherwise the run SHALL fail saying so. Archived, read-only,
external, scratch and sandbox threads SHALL be refused with the reason.

#### Scenario: Another member

- **WHEN** a member the thread is shared with asks for one of its runs
- **THEN** the run is not found

#### Scenario: Access removed during an approval

- **WHEN** a run waits for approval, its owner loses access to the project and the server resumes it
- **THEN** no step starts, and the run fails saying the owner may no longer work in the project

#### Scenario: Sandbox thread

- **WHEN** a user starts a workflow on a sandbox thread
- **THEN** it is refused saying that workflows do not run on sandbox threads yet

### Requirement: One run at a time per thread

A thread SHALL have at most one working run. Starting another SHALL be refused naming the one that
works. Archiving or deleting the thread SHALL cancel its working run.

#### Scenario: Second start

- **WHEN** a user starts a workflow on a thread whose run waits for approval
- **THEN** the start is refused naming that run

### Requirement: Runs are listed

The Workflows view SHALL list the project's runs of the user, newest first, with those waiting for
an approval on top. Each SHALL show its workflow, thread, state, current step, start and end. Opening
one SHALL show its steps with their state, time, error and agent thread, drawn from the stored run
and its stored definition. Ended runs SHALL be kept for 90 days.

#### Scenario: Another device

- **WHEN** a user starts a run and opens the Workflows view in another browser
- **THEN** the run is listed with the state of each step

#### Scenario: Waiting for you

- **WHEN** a run waits for an approval
- **THEN** it is on top of the list, the Workflows button shows a dot, and its thread shows the
  approval
