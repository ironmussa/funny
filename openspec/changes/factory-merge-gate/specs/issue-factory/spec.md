# Spec Delta

## ADDED Requirements

### Requirement: A batch member merges only on its own run's records

The system SHALL decide whether a commit may merge by the same rule whether its run merges alone
or as a member of a batch. A member other than the batch's leader SHALL merge in a batch only
when its own run recorded, for the head commit the batch tests, all of these: a review verdict
that allows a merge, a risk class the factory merges by itself or a member's approval of that
commit, and a regression proof that allows a merge. These SHALL be required of such a member
whatever the leader's flow sets for `require_review` and `require_regression_proof`. The leader
SHALL be judged with its own flow's settings.

A member for which one of those records is missing or is of another commit SHALL leave the
batch and wait in the queue again, and SHALL NOT park: its own `merge` step decides when it
leads. A member whose review of that commit did not pass, or whose change is high risk with no
approval of that commit, SHALL park in `waiting_human` with the same reason a run merging alone
gets (`review failed`, `high risk`). The batch SHALL go on with its other members in both cases.

#### Scenario: A member whose head was never classified

- **WHEN** #13 waits in a batch and its run has no risk class for its pull request's head
- **THEN** #13 is not merged by that batch, waits again without parking, and the batch continues with the others

#### Scenario: A member reviewed before a base merge

- **WHEN** #13's review is of commit A, and its head is commit B, which only merges the base into A
- **THEN** #13 leaves the batch and waits again, and when it leads its own merge the review of A holds for B

#### Scenario: A leader whose flow waives the review

- **WHEN** #12 leads a batch with `require_review: false` and member #13 has no review of its head
- **THEN** #13 is not merged by that batch

#### Scenario: A leader with no proof of its head

- **WHEN** #12 leads a batch, its flow requires a regression proof, and its run has no proof of its head
- **THEN** #12 does not park: it leaves the batch, its `merge` step proves the head and merges it alone, and the other members wait again

#### Scenario: A member whose review failed

- **WHEN** #13's review of its head did not pass
- **THEN** #13 parks in `waiting_human` with the reason `review failed`, and the batch continues with the others

#### Scenario: A high-risk member a member approved

- **WHEN** #13's head is high risk and a member approved merging that commit
- **THEN** #13 may merge in the batch

#### Scenario: A member whose proof was skipped

- **WHEN** #13's issue needs no regression test and its proof of its head has verdict `skipped`
- **THEN** #13 may merge in the batch

### Requirement: A regression proof record says whether it allows a merge

The system SHALL store, with each regression proof, whether it allows a merge: verdict `pass`,
or `skipped` when the issue needs no regression test. A stored proof without that fact SHALL
allow a merge only with verdict `pass`.

#### Scenario: A skipped proof for an issue that needs no test

- **WHEN** a proof ends `skipped` for an issue that needs no regression test
- **THEN** its record says it allows a merge

#### Scenario: A proof stored before this change

- **WHEN** a stored proof with verdict `skipped` does not say whether it allows a merge
- **THEN** a batch does not merge on it, and the run's own `merge` step proves or reuses the proof as before
