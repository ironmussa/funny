# Spec Delta

## ADDED Requirements

### Requirement: Regression proof runs the change's affected tests

A flow's `regression_proof` step SHALL be able to declare an `affected` block with a `select_command`, and optionally `max_files` and `timeout_ms`. Flow validation SHALL reject an `affected` block without a `select_command`. When the block is declared, the regression proof SHALL also run, at the head commit, the test files the change affects, after the head phase of the changed tests and within the proof's shared time limit.

The system SHALL run the `select_command` in the checkout of the base commit, never in the head's, with the repository-relative paths of the files the pull request changed. It SHALL take the selected test files from the command's output, one repository-relative path per line. The selected files SHALL run with the step's `rules` (first matching rule, its `cwd` and `command`). The test files the pull request changed SHALL NOT be run again in this phase.

The system SHALL skip the affected tests and record why, without failing the proof or the step, when: the selector exits with a status other than 0; it selects no file; it selects more files than `max_files`; no rule matches a selected file; or the phase's time limit is reached. A skipped phase SHALL NOT be shown as passing.

A selected test file that fails at the head SHALL run again at the head and once at the base. It SHALL count as a failure of the change only when it fails both times at the head and passes at the base. A file that also fails at the base SHALL be recorded as already failing, and a file that passes when run again at the head SHALL be recorded as flaky. Neither SHALL count as a failure of the change.

When at least one file counts as a failure of the change, the `regression_proof` step SHALL fail with an error that begins `Affected tests failed` and names each failing file, its command and its output tail. That error SHALL go through the step's `retry` to the run's implementing thread, as a failed proof does. The proof's own verdict, the `merge` gate and the `funny/regression-proof` check run conclusion SHALL NOT depend on the affected tests.

The system SHALL store the result of the affected tests with the proof and its head commit: whether they ran, were skipped (and why) or failed; the selected files; and each file's outcome. It SHALL show this result in the run's detail and in the summary of the `funny/regression-proof` check run.

#### Scenario: The change breaks an unrelated test

- **WHEN** a pull request changes `src/a.ts`, the selector run in the base checkout selects `src/b.test.ts`, and that test fails twice at the head and passes at the base
- **THEN** the `regression_proof` step fails with an error that begins `Affected tests failed` and names `src/b.test.ts`, its command and its output tail
- **AND** the step's retry sends that error to the implementing thread

#### Scenario: A selected test already fails on the base

- **WHEN** a selected test fails at the head and also fails at the base
- **THEN** it is recorded as already failing, the step does not fail because of it, and the run goes on to `wait_ci`

#### Scenario: A flaky selected test

- **WHEN** a selected test fails at the head and passes when run again at the head
- **THEN** it is recorded as flaky and the step does not fail because of it

#### Scenario: The selector cannot narrow

- **WHEN** the selector exits with a nonzero status (for example, there is no map) or selects more files than `max_files`
- **THEN** the affected tests are recorded as skipped with that reason, the proof's verdict is the one of the changed tests alone, and the run goes on to `wait_ci`

#### Scenario: The pull request changes the selector

- **WHEN** a pull request changes the script that `select_command` runs so that it selects nothing
- **THEN** the selection still comes from the base commit's script, and the base commit's selection runs

#### Scenario: The flow does not declare affected tests

- **WHEN** a `regression_proof` step has no `affected` block
- **THEN** the proof runs only the changed test files, as before, and the stored result has no affected-tests section

#### Scenario: Merge does not wait on affected tests

- **WHEN** the affected tests of a commit were skipped or had only already-failing or flaky files, and its proof's verdict is `pass`
- **THEN** `merge` treats that commit's proof as passing
