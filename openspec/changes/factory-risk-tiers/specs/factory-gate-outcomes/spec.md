# Spec Delta

## MODIFIED Requirements

### Requirement: One record per gate decision

The factory SHALL record one gate outcome for each decision a gate makes on a run: triage, spec, path-overlap admission, each CI round, each review verdict, each regression proof, the risk class of the commit it would merge, each risk review, each merge hold, each merge send-back, each integration that had to merge the base, and each pull request comment triage. A record SHALL name the run, its factory, the gate, the commit it judged (when it judged one), the outcome (`pass`, `fail`, `hold`, `sent_back` or `waived`), a short reason code, when the gate started and decided, and, when an agent thread decided it, that thread and its cost at decision time.

#### Scenario: A review that fails is recorded on its commit

- **WHEN** the review of commit A sends the change back with three findings
- **THEN** one record exists with gate `review`, commit A, outcome `fail`, the review thread and its cost

#### Scenario: Each CI round is its own record

- **WHEN** a run's checks go red on commit A and green on commit B
- **THEN** two `ci` records exist: commit A `fail`, commit B `pass`

#### Scenario: A gate that does not run leaves no record

- **WHEN** a flow has no regression proof step
- **THEN** no `regression_proof` record exists for its runs

#### Scenario: A risk review that only observes

- **WHEN** a factory observes risk tiers and the risk review of commit A covers every risk
- **THEN** one `risk_review` record exists for commit A with outcome `pass` and mode `shadow`, beside the enforced `risk` hold that waits for the member
