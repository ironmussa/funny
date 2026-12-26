## Purpose

Turns the findings of an automation into issues of the project's repository, without duplicates and without flooding it.

## ADDED Requirements

### Requirement: Findings become issues when the automation asks for it

An automation with a check MAY open issues, grouped or separate. The agent SHALL only propose them; the system SHALL open them as the automation's owner, within that owner's access to the repository, and record each one in the owner's activities. A proposal that is not valid SHALL open nothing: the system SHALL ask the agent for it once more on the same thread, and a second one that is not valid SHALL fail the run. The run's thread SHALL say why it failed.

#### Scenario: Answer that cannot be read

- **WHEN** the agent's last message is not valid JSON
- **THEN** the agent is asked once to give it again, and a valid second answer opens its issues

#### Scenario: Second answer that cannot be read

- **WHEN** the agent's second answer is not valid either
- **THEN** the run fails, no issue is opened, and its thread shows the reason

#### Scenario: Several findings, one fix

- **WHEN** the agent proposes one issue for four findings
- **THEN** one issue is opened and the four findings are linked to it

#### Scenario: False positive

- **WHEN** the agent dismisses a finding with a reason
- **THEN** no issue is opened for it, the reason shows in the run, and later runs do not give it again

#### Scenario: Issues are off

- **WHEN** an automation with a check and without issues completes a run with new findings
- **THEN** the result waits in the owner's inbox and no issue is opened

### Requirement: Grouped issues hang from one permanent issue

In grouped mode the system SHALL keep one permanent issue per automation and open each new issue as its sub-issue. It SHALL reopen the permanent issue if it was closed. Every hour it SHALL close, as completed and as the automation's owner, each open permanent issue that has at least one sub-issue and whose sub-issues are all closed for any reason, also when the automation is off or the project has no issue factory, and record it once in the owner's activities. It SHALL NOT close one whose sub-issues could not all be read, and a close SHALL NOT leave the permanent issue closed while a run hangs a new issue from it. The permanent issue SHALL NOT be accepted by the issue factory.

#### Scenario: Second night

- **WHEN** a grouped automation opens an issue on a later run
- **THEN** it is a sub-issue of the same permanent issue

#### Scenario: Everything under it is closed

- **WHEN** the last open sub-issue of a permanent issue is closed
- **THEN** the next hourly sweep closes the permanent issue, and the next finding opens the same one again

#### Scenario: Sub-issues that cannot all be read

- **WHEN** a page of the sub-issues cannot be read
- **THEN** the permanent issue stays open and is looked at again in the next sweep

#### Scenario: Closed while a run opens an issue

- **WHEN** the sweep closes the permanent issue between a run's check that it is open and the hanging of its new issue
- **THEN** the permanent issue ends open

#### Scenario: Sending the permanent issue to the factory

- **WHEN** a member or an agent sends the permanent issue to the factory
- **THEN** it is refused with a reason that names its sub-issues

### Requirement: The number of open issues is bounded

An automation SHALL NOT have more open issues than its limit, nor open more than 10 in one run. When there is no room, the run SHALL end without starting an agent, say so, and keep its findings for a later run.

#### Scenario: No room

- **WHEN** a grouped automation with a limit of 5 has 5 open issues and new findings
- **THEN** no agent starts, the run says the limit is reached, and the findings are given to a later run

### Requirement: A finding opens at most one issue

The system SHALL NOT open a second issue for a finding that is still present, also when a run is interrupted while opening issues or when the issue was closed.

#### Scenario: Interrupted while opening

- **WHEN** the server stops after an issue was opened and before it was recorded
- **THEN** the next run finds that issue and does not open another

#### Scenario: Closed as not planned

- **WHEN** a member closes the issue of a finding that is still present
- **THEN** no new issue is opened for it
