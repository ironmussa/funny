# factory-gate-outcomes Specification

## Purpose

Records each decision the issue factory's gates make on a run, and how the run got past it, so an audit can tell which gates earn their time and cost and which could be left to the agent or to a person.

## Requirements

### Requirement: One record per gate decision

The factory SHALL record one gate outcome for each decision a gate makes on a run: triage, spec, path-overlap admission, each CI round, each review verdict, each regression proof, the risk class of the commit it would merge, each merge hold, each merge send-back, each integration that had to merge the base, and each pull request comment triage. A record SHALL name the run, its factory, the gate, the commit it judged (when it judged one), the outcome (`pass`, `fail`, `hold`, `sent_back` or `waived`), a short reason code, when the gate started and decided, and, when an agent thread decided it, that thread and its cost at decision time.

#### Scenario: A review that fails is recorded on its commit

- **WHEN** the review of commit A sends the change back with three findings
- **THEN** one record exists with gate `review`, commit A, outcome `fail`, the review thread and its cost

#### Scenario: Each CI round is its own record

- **WHEN** a run's checks go red on commit A and green on commit B
- **THEN** two `ci` records exist: commit A `fail`, commit B `pass`

#### Scenario: A gate that does not run leaves no record

- **WHEN** a flow has no regression proof step
- **THEN** no `regression_proof` record exists for its runs

### Requirement: A held run records how it got past the gate

A record whose outcome holds or sends back the run (`fail`, `hold`, `sent_back`) SHALL start `open`, and SHALL become `resolved` exactly once when the run gets past that gate, with who resolved it (`agent`, `person` or `automatic`), when, and the commit the run carried on with. A resolution SHALL be written only on a record that is still `open`; a second resolution of the same record SHALL change nothing. A run that ends without getting past the gate SHALL leave the record `open`.

#### Scenario: A person approves a held commit unchanged

- **WHEN** commit A is held for its high risk class, and a member approves commit A, which then merges
- **THEN** the `risk` record of commit A is resolved by `person`, carried on with commit A

#### Scenario: The agent fixes what the review found

- **WHEN** the review of commit A fails, and the review of the agent's new commit B passes
- **THEN** the `review` record of commit A is resolved by `agent`, carried on with commit B

#### Scenario: A path-overlap wait ends by itself

- **WHEN** a queued run waits on another run's files and is admitted once that run opens its pull request
- **THEN** its `admission` record is resolved `automatic`, and the time between decision and resolution is how long it waited

#### Scenario: A stopped run keeps its record open

- **WHEN** a run held at merge is stopped
- **THEN** its `merge` record stays `open`

### Requirement: Records are enforced decisions

Every record written by this capability SHALL carry mode `enforce`: the gate's decision held or let the run through as it always does. Recording SHALL NOT change any gate's decision, and a failure to write a record SHALL NOT fail or hold the run.

#### Scenario: The database refuses the write

- **WHEN** writing a gate outcome fails
- **THEN** the run goes on as if it had been written, and the failure is logged

### Requirement: Records live with their run

Gate outcome records SHALL be stored in the server database, readable per run and per factory over a time window, and deleted with their run. Per-event streams (each CI status poll, each queue tick, agent logs) SHALL NOT be stored as gate outcomes.

#### Scenario: Deleting a run deletes its records

- **WHEN** a factory run is deleted
- **THEN** none of its gate outcome records remain

### Requirement: Per-gate audit summary

The factory SHALL provide a read-only summary of a factory's gate outcomes over a window, per gate: how many decisions, how many held or sent back, how many of those were resolved by the agent, by a person on an unchanged commit, by a person after a change, automatically, or not at all, and the time and cost the gate added.

#### Scenario: Approvals that changed nothing are counted

- **WHEN** a factory had ten risk holds in the window, eight approved on the held commit and two after a new commit
- **THEN** the summary for `risk` shows ten holds, eight resolved by a person unchanged and two after a change
