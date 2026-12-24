# Spec Delta

## MODIFIED Requirements

### Requirement: Records are enforced decisions

A record SHALL carry mode `enforce` when the gate's decision held or let the run through, and mode `shadow` when the check only reports: what it would have decided, while the run went on. A `shadow` record SHALL NOT count as a hold or as a wait for a person in any figure, and the audit SHALL show it apart. Recording SHALL NOT change any gate's decision, and a failure to write a record SHALL NOT fail or hold the run.

#### Scenario: The database refuses the write

- **WHEN** writing a gate outcome fails
- **THEN** the run goes on as if it had been written, and the failure is logged

#### Scenario: A check that only reports

- **WHEN** a factory reports unverified criteria and a run merges with one
- **THEN** one `criteria` record exists with outcome `hold` and mode `shadow`, and the run counts no wait for a person
