# Spec Delta

## MODIFIED Requirements

### Requirement: Stage columns

The board SHALL show these columns, in this order, and place each run in exactly one of them by its state:

| Column          | Run states                                                         |
| --------------- | ------------------------------------------------------------------ |
| Queue           | `requested`, `queued`                                              |
| Triage          | `triaging`                                                         |
| Implementing    | `working`, `fixing`                                                |
| PR · Proof · CI | `pr_open`, `waiting_ci`                                            |
| Review          | `reviewing`                                                        |
| Merge           | `merging`                                                          |
| Awaiting merge  | a run in delivery; a `merged` run of a lane in delivery            |
| Needs a person  | `needs_info`, `needs_spec`, `waiting_human`, `failed`, `no_change` |
| Done            | `merged`, `stopped`                                                |

A run the server marks as in delivery SHALL be shown in Awaiting merge, not in Needs a person. A `merged` run whose lane is in delivery SHALL be shown in Awaiting merge inside its lane's card, not in Done; when the lane is finished, or the run's lane is not among the listed lanes, the run SHALL be shown in Done. The Awaiting merge column SHALL show one card for each lane in delivery, with the lane's name, the branch it finishes into, its finish pull request when it has one, its delivery stage, the number of its merged runs and the number of its runs still open; the card SHALL list its merged runs, collapsed by default. The lane card SHALL offer "Finish lane" to a member who may finish the lane, under the same checks as the lanes panel; when the lane's finish pull request is open, the action SHALL be worded as updating that pull request. The board SHALL NOT decide by itself whether a run or a lane is in delivery: it places what the server sent.

A `stopped` run that carries a failure reason (it was stopped after failing, or its pull request was closed without a merge) SHALL be shown in Needs a person, not in Done: nothing has fixed it. A `failed`, `stopped` or `no_change` run whose issue has a newer run in the same factory SHALL be shown in Done: the newer run carries the issue. A run state added later and not in the table SHALL be shown in Needs a person, never dropped. Each column header SHALL show the number of runs in it; the Awaiting merge header SHALL count the runs in delivery and the lane cards, not the runs inside a lane card. Within a column, runs SHALL be ordered by queue position in Queue and by most recent activity (completed, admitted or sent time) elsewhere.

#### Scenario: A run in review

- **WHEN** a run's state is `reviewing`
- **THEN** its card is in the Review column and in no other column

#### Scenario: A run stopped after a failure

- **WHEN** a run's regression proof fails and a member stops the run
- **THEN** its card is in the Needs a person column, not in Done
- **AND** once the issue is sent again, the stopped run's card moves to Done

#### Scenario: An unknown state

- **WHEN** a run carries a state the client does not know
- **THEN** its card is in the Needs a person column

#### Scenario: A run waiting on its spec

- **WHEN** a run's state is `needs_spec`
- **THEN** its card is in the Needs a person column

#### Scenario: A run whose pull request waits for a merge

- **WHEN** a run without a lane is `waiting_human` and the server marks it as in delivery
- **THEN** its card is in the Awaiting merge column, not in Needs a person

#### Scenario: Runs merged into a lane whose finish pull request is open

- **WHEN** 11 runs merged into the lane `posthog`, whose finish pull request #2183 is open with changes requested
- **THEN** the Awaiting merge column shows one card for `posthog` with #2183, "changes requested" and 11 merged runs
- **AND** none of those runs is in Done

#### Scenario: Finishing a lane from its card

- **WHEN** a member with `steer` presses "Finish lane" on the card of a lane that is collecting runs and has none in flight
- **THEN** the lane's finish pull request is opened and the card shows it

#### Scenario: A member who cannot finish the lane

- **WHEN** a member without `steer` sees the lane's card
- **THEN** the card offers no "Finish lane" action

#### Scenario: The lane is finished

- **WHEN** the finish pull request of `posthog` is merged
- **THEN** the lane's card leaves Awaiting merge and its 11 runs are in Done

### Requirement: Done shows every finished run

The Done column SHALL show every finished run the view lists, most recent first, except a `merged` run whose lane is in delivery, which is shown in Awaiting merge. The Done column SHALL be collapsible.

#### Scenario: An old merged run

- **WHEN** a run merged three days ago
- **THEN** it is in the board's Done column, after the runs that finished since

#### Scenario: A run merged into an active lane

- **WHEN** a run merged into a lane that is not finished
- **THEN** it is not in the Done column

### Requirement: Flow progress strip

A run card SHALL show the run's flow steps in order, each marked done, current, failed or not reached, from the run's step list, current step and state. A run with no step list (queued, or from before runs recorded their steps) SHALL show no strip. When the run has review verdicts, the review step SHALL show the round number (verdict count). Hovering or focusing a step that an agent ran SHALL show the provider, model and effort it ran with.

The strip of a run that has a pull request SHALL end with a "delivered" marker after its steps. The marker SHALL be marked done only when the run is `merged` and its lane, when it has one, is not in delivery; it SHALL be marked current while the run is in delivery or its lane is; otherwise it SHALL be not reached. A run in delivery SHALL NOT be drawn with a finished state dot.

#### Scenario: Second review round

- **WHEN** a run with steps triage, implement, review, merge is `reviewing` and has one failed review verdict
- **THEN** triage and implement are marked done, review is marked current with round 2, and merge is not reached

#### Scenario: Failed run

- **WHEN** a run failed while its current step was `review`
- **THEN** the review step is marked failed

#### Scenario: A run waiting for its pull request to be merged

- **WHEN** a run's flow completed and the run is in delivery
- **THEN** every flow step is marked done and the "delivered" marker is marked current

#### Scenario: A merged run without a lane

- **WHEN** a run without a lane is `merged`
- **THEN** the "delivered" marker is marked done
