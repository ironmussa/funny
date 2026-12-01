# Spec Delta

## ADDED Requirements

### Requirement: The server decides what a run offers and why it waits

The system SHALL decide, from the stored run alone, which controls a factory run offers now
(retry, stop, mark as done, put on hold, release, close a replaced run's pull request, approve
its merge) and the reason it stopped or waits, and SHALL send both with the run to every reader:
the factory board, the run lists, the public procedures and the agent's factory tools. The board
SHALL offer exactly the controls the run offers (subject to the member's own permission), and
the system SHALL refuse a control the run does not offer, whoever asks, with the same message.
The agent's tools SHALL never receive the approval among the controls.

A run's reason SHALL be one of a fixed set of kinds, or the server's own text. A reason the
board has no wording for SHALL NOT be shown as an internal identifier.

The offered controls SHALL be:

- retry: a run that failed, waits for a person, ended with no change, or is parked on its issue
  or its spec, unless it awaits a merge approval;
- stop: a run that has not ended, including a run on hold;
- mark as done: a run that ended with no change or was stopped;
- put on hold: a run that waits for a person or ended without merging;
- release: a run on hold;
- close the replaced pull request: a run that ended without merging whose pull request is still
  open and is not the pull request of the issue's newest run;
- approve the merge: a run that waits for a person because its change is high risk, with a
  classified head commit.

A run that merged, finished without a pull request to follow, ended with no change or was
stopped SHALL count as settled: the board's Active filter hides it and an agent's list shows it
among the recently ended runs. A failed run SHALL NOT count as settled. A run on hold SHALL NOT
count as ended.

#### Scenario: Stopping a run on hold

- **WHEN** a member opens a run that is on hold
- **THEN** it offers Release and Stop, and stopping it ends the run as stopped

#### Scenario: A high-risk hold is approved, not retried

- **WHEN** a run waits for a person because its change is high risk, and a member or an agent
  asks to retry it
- **THEN** the retry is refused with a message saying the run waits for a merge approval, and
  the run offers the approval to a member instead

#### Scenario: The same refusal for every caller

- **WHEN** an agent's tool and a member's board both ask to mark a failed run as done
- **THEN** both are refused with the same message, and the run is unchanged

#### Scenario: A reason the server renamed

- **WHEN** the server records a reason of a kind the board words
- **THEN** the board shows that wording, whatever text the server stores for it

#### Scenario: The server's own text

- **WHEN** a run failed with the flow's own error message
- **THEN** the board shows that message as written

#### Scenario: Settled runs

- **WHEN** the board's Active filter is on, and runs are merged, done, ended with no change,
  stopped and failed
- **THEN** only the failed run is shown among them
