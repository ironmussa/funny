# Spec Delta

## MODIFIED Requirements

### Requirement: A result never changes a run

The system SHALL NOT use a durability result in admission, review or risk classification, nor to
decide the merge of the run it is about. Its one use in later merges SHALL be to suspend a risk tier
whose merges were reverted (`factory-risk-tiers`). The system SHALL NOT reopen, retry or relabel a run, its
issue or its pull request because of one. A failure to read the repository SHALL leave the run `watching` and SHALL be tried again at the next check.

#### Scenario: A merged run regressed

- **WHEN** a merged run's result becomes `regressed`
- **THEN** the run stays merged, with the same controls it offered before

#### Scenario: The repository cannot be read

- **WHEN** a check fails because the repository's host did not answer
- **THEN** no result is recorded, and the run is checked again at the next check

#### Scenario: A reverted merge counts against its tier

- **WHEN** a `medium` merge made without a member is found reverted
- **THEN** that run stays merged as it was, and the merge counts toward suspending the `medium` tier
