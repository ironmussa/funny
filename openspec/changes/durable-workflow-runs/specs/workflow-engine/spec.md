# Spec Delta

## ADDED Requirements

### Requirement: A called workflow is part of its caller's run

When a node calls another workflow and the run has a journal, the called workflow's executions SHALL
be recorded as part of the calling execution, and a resumed run SHALL NOT repeat the ones that
finished. Cancelling the calling run SHALL cancel the called workflow. Concurrency groups SHALL apply
to its nodes as to any other. Without a journal, a called workflow SHALL run as before.

#### Scenario: Restart inside a called workflow

- **WHEN** a run is interrupted after the first of two nodes of a called workflow finished, and it
  resumes
- **THEN** the first node is not executed again and the second one is

#### Scenario: Called twice

- **WHEN** a workflow calls the same workflow from two nodes, or from a loop visited twice
- **THEN** each call keeps its own recorded executions

#### Scenario: Cancel inside a called workflow

- **WHEN** a run is cancelled while a node of a called workflow works
- **THEN** that node is cancelled and no later node of the called workflow starts
