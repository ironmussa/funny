# Spec Delta

## MODIFIED Requirements

### Requirement: A regression proof shows a run's tests catch the bug

A flow SHALL be able to declare a `regression_proof` step, configured in the flow file with one
or more rules (the globs that identify test files, a test command containing a `{{files}}`
placeholder, and the directory the command runs in), the globs of test support files, and
whether a changed test is required (`always`, the default, for issues with a configured label,
or never), and labels whose issues need no test whatever that setting says (the built-in flows
require a test of every issue except those labelled `docs` or `chore`).
The step SHALL run on the run's runner, outside any agent thread, against the run's pull
request:

1. It SHALL collect the test files the pull request changes relative to its base (added or
   modified files matching a rule's globs), each assigned to the first rule that matches it.
2. It SHALL run each such rule's command on its files in a temporary checkout of the head
   commit, twice, and SHALL require every command to pass both times.
3. It SHALL then run the same commands on the same files in a temporary checkout of the pull
   request's base commit into which only those test files and the changed test support files
   were copied from the head commit, and SHALL require at least one command to fail by an
   assertion or by a missing new module. A command fails by a missing new module when its test
   files could not load, every module its output reports as missing is a file the pull request
   adds and the base commit does not have, and its output reports no other load error. A base
   run that times out, or whose test file cannot load for any other reason (a syntax error, a
   missing module the pull request does not add, a missing module that cannot be identified),
   SHALL NOT count as a failure of the test.

Both checkouts SHALL be prepared the same way before their tests: the step's setup command, or
else the head's project configuration setup (`postCreate`).

The verdict SHALL be `pass` only when both runs behave as required. It SHALL be `fail` with one
finding when a test is required and no test file changed, when the tests pass on the base
("the tests do not catch the bug"), when they fail on the head or pass there once and then fail
("the tests are flaky"), when they fail on the base only by a timeout or a load error that is
not a missing new module (inconclusive), when the checkout's setup fails, or when the proof
cannot be run or read. An inconclusive finding for a missing module SHALL name that module. A
`fail` SHALL say whether the implementing agent can fix it (its test) or not (the environment:
setup, git, time), and only the former SHALL be retried with the agent. When no test file changed and none is required, the
verdict SHALL be `skipped`, recorded with that reason. Every temporary checkout SHALL be removed
whatever the outcome, and the proof SHALL have a time limit; a proof that exceeds it SHALL have
the verdict `fail` with a timeout finding.

#### Scenario: A test that fails without the fix and passes with it

- **WHEN** a pull request adds a test file matching a rule, the rule's command fails on the base
  with that file copied in, and passes on the head commit
- **THEN** the step's verdict is `pass` and the run continues to its next step

#### Scenario: A test that passes without the fix proves nothing

- **WHEN** the changed test files pass on the base commit with the files copied in
- **THEN** the verdict is `fail` with the finding that the tests do not catch the bug, and the
  run does not merge on this proof

#### Scenario: A test of a module the pull request adds

- **WHEN** a pull request adds `src/player/monitor.ts` and `src/player/monitor.test.ts`, the
  test imports `./monitor`, passes twice on the head, and on the base fails to load because
  `./monitor` does not exist there
- **THEN** the verdict is `pass`, and the proof keeps the base's output as its evidence

#### Scenario: A test that only times out or cannot load on the base proves nothing

- **WHEN** the changed test passes twice on the head, and on the base it times out, or fails
  because a module it imports does not exist there and the pull request does not add it
- **THEN** the verdict is `fail` with an inconclusive finding, and the run does not merge on
  this proof

#### Scenario: A missing new module beside another load error proves nothing

- **WHEN** on the base one changed test fails to load for a module the pull request adds, and
  the same command's output also reports a syntax error or a missing module the pull request
  does not add
- **THEN** the verdict is `fail` with an inconclusive finding

#### Scenario: An inconclusive finding names the missing module

- **WHEN** the base run fails because the test imports `./helpers`, which the base does not have
  and the pull request does not add
- **THEN** the finding names `./helpers`

#### Scenario: A flaky test proves nothing

- **WHEN** the changed test passes on the head once and fails on the second run
- **THEN** the verdict is `fail` with the finding that the tests are flaky

#### Scenario: An unlabelled issue needs a test; a docs issue does not

- **WHEN** a run of a built-in flow is for an issue without labels and its pull request changes
  no test file
- **THEN** the verdict is `fail` with the finding that no regression test was added
- **WHEN** the issue is labelled `docs` or `chore` instead
- **THEN** the verdict is `skipped` and the run continues

#### Scenario: A changed fixture does not make the proof pass

- **WHEN** a pull request changes a test file and a fixture matching the support globs, and the
  test passes on the base once both are copied in
- **THEN** the verdict is `fail` with the finding that the tests do not catch the bug

#### Scenario: Packages with different test commands

- **WHEN** a pull request changes test files matched by two rules with different commands and
  directories
- **THEN** each rule's command runs in its directory on its own files, in both phases

#### Scenario: A required test is missing

- **WHEN** a test is required for the run's issue and the pull request changes no file matching
  a rule
- **THEN** the verdict is `fail` with the finding that no regression test was added

#### Scenario: No test is required and none changed

- **WHEN** no test is required for the issue and the pull request changes no test file
- **THEN** the verdict is `skipped` with that reason, and the run continues

#### Scenario: Temporary checkouts never stay behind

- **WHEN** a proof run ends by pass, fail, timeout, or an error of the runner
- **THEN** no temporary checkout or branch created for it remains on the runner
