# Spec Delta

## Purpose

Lets a factory flow declare points where a run waits for a member's answer, under a condition the server computes, without a code change per kind of gate.

## ADDED Requirements

### Requirement: A flow may declare an approval step

The factory SHALL run a flow that contains `approval` steps. When the run reaches one whose condition holds, or that has no condition, the run SHALL wait for a person, with a reason that names the step and shows its message. When the condition does not hold, the step SHALL be skipped.

#### Scenario: The condition holds

- **WHEN** a run reaches an approval step whose `when` is true for the run
- **THEN** the run is listed as waiting for a person, and the board shows the step's message with approve and reject actions

#### Scenario: The condition does not hold

- **WHEN** the step's `when` is false for the run
- **THEN** the run continues to the next step without waiting

### Requirement: Gate conditions are deterministic

The system SHALL refuse to enable a factory whose flow has an approval step with a condition that is not one of the flow's computed conditions, or an approval step placed after the merge step.

#### Scenario: A free-text condition

- **WHEN** a flow declares an approval step with `when: "the change looks risky"`
- **THEN** flow validation fails with a message naming the step

### Requirement: Only a member answers a gate, for the commit they saw

The system SHALL accept a gate's answer only from the browser session of a member who can steer the project. When the run has a pull request, the answer SHALL name the head commit shown to the member and SHALL be refused when the head has changed. An agent SHALL have no way to answer a gate.

#### Scenario: A member approves

- **WHEN** a member with steer access approves an open gate for the commit shown
- **THEN** the gate is approved once, the run continues, and the run's history names the member

#### Scenario: The head moved

- **WHEN** a member approves a gate and the pull request's head is no longer the commit shown
- **THEN** the answer is refused, the gate stays open, and the member is shown the new commit

#### Scenario: Two members answer at once

- **WHEN** two members answer the same open gate at the same time
- **THEN** exactly one answer is stored and the other member is told the gate was already answered

#### Scenario: An agent asks for the run

- **WHEN** a thread's agent reads a run with an open gate through the factory tools
- **THEN** it sees that the gate is open and gets no control that answers it

### Requirement: Later steps can read a gate's answer

The system SHALL expose a gate's answer (`approved` or `rejected`) and the member's comment as the step's output, readable by later conditions. A rejected gate with no step conditioned on the rejection SHALL end the run as needing a person.

#### Scenario: A rejection routes to a fix step

- **WHEN** a gate is rejected with a comment and a later step's condition reads the gate's answer as rejected
- **THEN** that step runs and receives the comment as the member's restated request

#### Scenario: A rejection with no route

- **WHEN** a gate is rejected and no step is conditioned on it
- **THEN** the run stops and is listed as needing a person, with the member's comment as the reason

### Requirement: An unanswered gate with a timeout ends the wait

When an approval step declares a timeout and nobody answers within it, the system SHALL close the gate and list the run as needing a person with the reason that the gate timed out.

#### Scenario: Timeout passes

- **WHEN** a gate with a one-day timeout stays open for more than a day
- **THEN** the gate is closed, and the run shows that the gate timed out and offers retry
