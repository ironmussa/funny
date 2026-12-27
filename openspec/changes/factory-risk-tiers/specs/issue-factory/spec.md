# Spec Delta

## MODIFIED Requirements

### Requirement: `merge` integrates a green pull request

A `merge` workflow step SHALL merge the run's pull request only when all of these hold, checked
when the step starts and whatever path of the flow led to it: the pull request's head commit has
a passing review (unless the step sets `require_review: false`), the change's risk class is
allowed by the factory's auto-merge setting (`low_risk` by default, or `all`) or, in a factory
that enforces risk tiers, by the rule of its tier (`factory-risk-tiers`), and the pull
request's checks are green on a commit that is up to date with the current base branch, reached
through the repository's merge lane. Only a verdict of the flow's own `review` step SHALL count
as that review: a check, status, comment or approval that an external reviewer (a review bot
such as CodeRabbit, or any other app) leaves on the pull request is a check like any other and
SHALL NOT stand in for it. It MAY delete the working branch, and SHALL mark the run merged on
success. A `merge` step SHALL NOT merge a pull request whose required checks are not green. A
run whose review is missing or not passing, or whose risk class is not allowed, SHALL park in
`waiting_human` with that reason.

Unless the step sets `require_regression_proof: false`, `merge` SHALL also require, checked when
the step starts, a regression proof with verdict `pass` (or `skipped` when no test is required)
for the commit it merges, whether or not the flow declares a `regression_proof` step. A commit
the merge lane made by merging only the base branch into a proved commit, whose checks then
passed, SHALL hold that commit's proof, as it holds its review: the proof's tests ran in the
implementer's checkout, which does not have that merge commit, and a commit made elsewhere is
not run there. When the stored proof is for another commit or there is none, `merge` SHALL run
the proof on that commit with the flow's `regression_proof` configuration before deciding; a flow with no such configuration SHALL get
the verdict `fail` with the finding that no regression proof is configured. Without an allowed
verdict it SHALL NOT merge and the run SHALL park in `waiting_human` with the reason. With the
proof required, `merge` SHALL merge exactly the commit that was proved. When GitHub will not
merge the pull request directly, `merge` SHALL enable GitHub's auto-merge only if the
`funny/regression-proof` check is required on the base branch from the deployment's GitHub App;
otherwise it SHALL NOT enable auto-merge and the run SHALL park with GitHub's reason and how to
require the check.

With `require_regression_proof: false`, `merge` SHALL need no proof, and flow validation SHALL
report the setting as a warning. With `require_review: false` as well, `merge` SHALL behave as
before both gates (directly, or by enabling auto-merge when the repository requires it); with
the review required, it SHALL merge exactly the reviewed commit.

#### Scenario: A green PR is merged and the run completes

- **WHEN** a `merge` step runs on a PR whose head commit passed review and has a passing proof,
  whose risk class is `low`, and whose checks are green on the current base
- **THEN** that commit is merged (or GitHub's merge queue merges it) and the run is marked merged

#### Scenario: Merge is refused when checks are not green

- **WHEN** a `merge` step runs on a PR whose required checks are not green
- **THEN** the step does not merge and the run does not reach the merged state

#### Scenario: A CI fix after the proof

- **WHEN** the proof passed on commit A, a CI fix pushed commit B, and `merge` starts with green
  checks on B
- **THEN** `merge` runs the proof on B, and merges B only if it passes

#### Scenario: The merge lane brings the base into a proved commit

- **WHEN** the proof passed on commit A, the merge lane merged the moved base branch into A as
  commit M, and the checks are green on M
- **THEN** `merge` merges M on A's proof, without running the proof again, and the
  `funny/regression-proof` check on M says the tests ran on A

#### Scenario: A stale proof that no longer passes

- **WHEN** `merge` runs the proof on the current head commit and its verdict is `fail`
- **THEN** the step does not merge and the run parks in `waiting_human` with the finding

#### Scenario: A flow without the step does not skip the gate

- **WHEN** a repository flow has a `merge` step, no `regression_proof` step, and does not set
  `require_regression_proof: false`
- **THEN** the run does not merge and parks in `waiting_human` saying no regression proof is
  configured

#### Scenario: An explicit opt-out

- **WHEN** a flow's `merge` step sets `require_regression_proof: false`
- **THEN** `merge` needs no proof (the review and the risk class still apply), and validating
  the flow reports a warning about the setting

#### Scenario: No auto-merge where GitHub does not hold the gate

- **WHEN** the proof is required, GitHub will not merge the pull request directly, and the
  `funny/regression-proof` check is not required on the base branch from the deployment's App
- **THEN** auto-merge is not enabled, and the run parks in `waiting_human` with GitHub's reason and
  how to require the check

#### Scenario: Auto-merge where GitHub holds the gate

- **WHEN** the proof is required, GitHub will not merge directly, and the check is required on the
  base branch from the deployment's App
- **THEN** auto-merge is enabled for the pull request and the run waits for GitHub to merge

#### Scenario: The head moves between the check and the merge

- **WHEN** a commit is pushed after `merge` verified the proof and before GitHub merges
- **THEN** the merge of the proved commit is refused by GitHub and the run parks, unmerged

#### Scenario: A high-risk change waits for a person

- **WHEN** a `merge` step runs on a reviewed PR whose risk class is `high` and the factory
  allows only `low_risk` and does not enforce risk tiers
- **THEN** the run parks in `waiting_human` with the reason "high risk" and the PR is not merged

#### Scenario: An external reviewer's check is not a review

- **WHEN** a `merge` step runs on a PR whose head commit has a successful check and an approval
  from an external review bot, all checks green, and no passing verdict from the flow's `review`
  step for that commit
- **THEN** the run parks in `waiting_human` with the reason "no review" and the PR is not
  merged

#### Scenario: An unreviewed PR in a flow without a review step

- **WHEN** a repository flow has no `review` step and its `merge` step does not set
  `require_review: false`
- **THEN** the run parks in `waiting_human` with the reason "no review" and the PR is not
  merged

### Requirement: Changes are checked for weakened tests and classified by risk

For each head commit of a run's pull request, the system SHALL report, without an agent: removed
test files or test cases, added skip or focus markers, lowered coverage thresholds, and edits to CI
workflow files. The system SHALL classify the change `high` risk when it has any such finding,
exceeds the factory's line limit (400 unless the factory sets another) in changed lines (not
counting tests, Markdown files, lockfiles, translation catalogs, stories, snapshots and the
factory's own globs left out of size), touches a default or factory-configured sensitive path, or
the contract lists a risk hint, and `low` otherwise. The factory's own configuration (any file under
`.funny/`, and `.funny.json`) SHALL be a default sensitive path, and no factory setting SHALL remove
a default sensitive path. No agent result SHALL lower the risk class. A `high` change SHALL also have a tier, `medium` or
`critical` (`factory-risk-tiers`), decided without an agent from the same classification.

#### Scenario: The factory's own size settings

- **WHEN** a factory sets its line limit to 800 and leaves `**/generated/**` out of size, and a
  change adds 3000 lines under `src/generated/` and 500 elsewhere
- **THEN** the change is not high risk for its size, and a sensitive path under
  `src/generated/` would still make it high risk

#### Scenario: A skipped test

- **WHEN** a CI fix adds `.skip` to a test and the checks turn green
- **THEN** the run's risk class is `high`, the reviewer receives the finding, and the run row
  shows it

#### Scenario: A small change in ordinary code

- **WHEN** a 60-line change touches no sensitive path and weakens no test
- **THEN** its risk class is `low`

#### Scenario: A run edits its own flow

- **WHEN** a 5-line change edits `.funny/workflows/issue-to-merge.yaml`
- **THEN** its risk class is `high` because it touches a sensitive path, and it does not merge
  without a member's approval

### Requirement: A batch member merges only on its own run's records

The system SHALL decide whether a commit may merge by the same rule whether its run merges alone
or as a member of a batch. A member other than the batch's leader SHALL merge in a batch only
when its own run recorded, for the head commit the batch tests, all of these: a review verdict
that allows a merge, a risk class the factory merges by itself, a risk
review that lets a `medium` change merge in a factory that enforces risk tiers, or a member's
approval of that commit, and a regression proof that allows a merge. These SHALL be required of such a member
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

#### Scenario: A medium member without a risk review of its head

- **WHEN** #13's head is `medium`, its factory enforces risk tiers, and its run has no risk review of that head
- **THEN** #13 leaves the batch and waits again, and its own `merge` step gets the risk review when it leads

### Requirement: Factory agents have separate roles and see only stored results

A factory run SHALL use agents in six roles: triage, spec writer, implementer, reviewer, risk
reviewer and sentinel. Only the implementer SHALL write to the run's branch. No agent SHALL merge a pull
request, approve it, approve a spec, or publish a status or comment on GitHub; the server SHALL
do those. Triage, spec writer, reviewer, risk reviewer and sentinel SHALL each run on a new thread in a
read-only permission mode with write tools denied, whatever the flow says. An agent SHALL receive
another role's result only as the validated result the server stored, and SHALL NOT be given
another agent's thread.

#### Scenario: The reviewer cannot write

- **WHEN** a repository flow sets `permission_mode: autoEdit` on its `review` step
- **THEN** the flow is refused when it loads, naming the step and the field

#### Scenario: The reviewer does not see the implementer's thread

- **WHEN** the review step of a run starts
- **THEN** its prompt contains the run's contract (or, for a run without one, the issue's URL),
  the commit to review and the pull request, and no message from the implementer's thread

#### Scenario: The implementer does not see the spec writer's thread

- **WHEN** the implementer of a run with an approved spec starts
- **THEN** its prompt contains the approved spec and no message from the spec writer's thread

### Requirement: A red base branch after a factory merge opens an incident

When a repository's base branch turns red within 24 hours of a factory merge, the system SHALL
open one incident for that repository and base branch. It SHALL first check the failure again when
"A red base branch is checked again before it is investigated" applies. Once the failure is
confirmed, or when it cannot be checked again, the system SHALL pause admissions of the runs whose
base branch is that branch (in every factory on the repository) with a reason naming the incident,
and run a sentinel over the factory merges since the last green base commit. Runs whose base branch
is another branch of the repository, such as another lane's (`factory-lanes`), SHALL still be
admitted. When the sentinel names a culprit merge, the system SHALL open a revert pull request for
it and notify that run's enabler; otherwise it SHALL notify every affected enabler. A revert pull request SHALL be merged
automatically only under "A sentinel's revert may merge by itself" (`factory-risk-tiers`). The incident SHALL close, and admissions resume, when
the base branch is green again or a member closes it. After a member closes an incident, the system
SHALL NOT open another for the same commit of that base branch.

#### Scenario: A merge breaks the base branch

- **WHEN** the base branch turns red an hour after #12 merged, its failed jobs fail again when re-run, and the sentinel names #12
- **THEN** a revert pull request for #12 is opened, #12's enabler is notified, and no factory on
  the repository admits issues for that base branch until it is green

#### Scenario: Red long after any factory merge

- **WHEN** the base branch turns red three days after the last factory merge
- **THEN** no incident is opened and nothing is re-run

#### Scenario: A red lane branch

- **WHEN** the lane branch `feature/a` turns red after a factory merge into it and the failure is confirmed
- **THEN** new `feature:a` issues wait on the incident, and `feature:b` issues and issues without a lane are still admitted

#### Scenario: A member closes the incident while the branch is still red

- **WHEN** a member closes the incident and the base branch is still red at the same commit on the next tick
- **THEN** no incident opens and the factory admits issues

#### Scenario: Another commit is red after a member's close

- **WHEN** a member closed the incident for one commit and a later factory merge leaves the base branch red at another commit
- **THEN** an incident opens for the new commit
