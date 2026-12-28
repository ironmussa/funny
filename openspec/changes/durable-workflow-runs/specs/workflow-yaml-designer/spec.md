# Spec Delta

## MODIFIED Requirements

### Requirement: Workflow execution from designer

The client SHALL allow users to run a workflow by name from the designer. The run SHALL be started
and driven by the server.

#### Scenario: Run workflow with thread

- **WHEN** a user starts workflow `fusion` for an existing thread with required inputs
- **THEN** the server SHALL store a run of that workflow for the thread and return its run id

#### Scenario: Missing required inputs

- **WHEN** a workflow declares required inputs and the user attempts to run without them
- **THEN** the UI or API SHALL reject the run with validation diagnostics

#### Scenario: Cancel active run

- **WHEN** a workflow run is active
- **THEN** the user SHALL be able to request cancellation by run id

### Requirement: Live workflow node state

The designer SHALL show per-node state for a run, read from the stored run and kept current while it
works.

#### Scenario: Running node highlight

- **WHEN** a node of the shown run starts
- **THEN** the designer SHALL highlight the matching workflow node as running

#### Scenario: Terminal node states

- **WHEN** a node of the shown run is `completed`, `skipped`, or `failed`
- **THEN** the designer SHALL render the matching terminal state on that node

#### Scenario: Approval wait state

- **WHEN** a workflow node is waiting on an approval gate
- **THEN** the designer SHALL render the matching node with `waiting_approval` state

#### Scenario: Reload during a run

- **WHEN** the user reloads the page while a run works and opens that run
- **THEN** the designer SHALL show the state of every node, including those that ended before the
  reload

#### Scenario: Unknown node update

- **WHEN** the client receives a node state update for a node id not present in the
  currently displayed graph
- **THEN** the designer SHALL ignore the update without crashing
