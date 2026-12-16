## ADDED Requirements

### Requirement: A path overlap stacks on the one run whose pull request is open

With `dependencies: stack` (the factory's setting, or the send's), a queued run whose contract's
likely paths overlap other runs of the same factory SHALL start on top of the overlapping run's
branch, with its pull request against it, when all of these hold: it overlaps exactly one issue;
that issue's latest run has an open pull request and is `pr_open`, `waiting_ci`, `fixing`,
`reviewing`, `merging` or `waiting_human`; that run's base branch is the queued run's base
branch; and that run is not itself stacked on a run that is stacked on another (a stack is at
most two deep). Otherwise the queued run SHALL wait with the reason `paths-overlap` naming the
runs it overlaps. A run stacked this way SHALL go on exactly as a run stacked on its blocker: it
waits for the run it is stacked on at the end of `ci`, its pull request is retargeted to the base
branch once that run merged, and it parks in `waiting_human` if that run ends without merging.

With `dependencies: stack`, a run with an open pull request parked in `waiting_human` SHALL hold
its likely paths, both for admission and for the triage check after a run's contract is written,
so that a run overlapping it stacks on it instead of starting from the base branch without its
changes. With `dependencies: wait`, path overlaps SHALL be decided as before.

#### Scenario: The overlapping run opened its pull request

- **WHEN** the factory uses `stack`, run #13 waits with `paths-overlap` on #12, and #12's run
  opens its pull request and waits for its checks
- **THEN** #13 starts on #12's branch with its pull request against it, instead of waiting

#### Scenario: The overlapping run is parked with its pull request open

- **WHEN** the factory uses `stack`, #12's run is parked in `waiting_human` with an open pull
  request because its checks were blocked by a GitHub limit, and #13's contract lists a path #12
  changes
- **THEN** #13 starts on #12's branch, not on the base branch without #12's changes

#### Scenario: The overlapping run is still changing files

- **WHEN** the factory uses `stack` and #13 overlaps #12, whose run is working without a pull
  request
- **THEN** #13 waits with `paths-overlap` on #12, as before

#### Scenario: Two overlapping runs have open pull requests

- **WHEN** the factory uses `stack` and #13 overlaps #11 and #12, both with open pull requests
- **THEN** #13 waits with `paths-overlap` on #11 and #12 until at most one of them is unmerged

#### Scenario: The stack would be three deep

- **WHEN** the factory uses `stack`, #13 overlaps only #12, and #12's run is stacked on #11's run,
  which is stacked on #10's run, none merged
- **THEN** #13 waits with `paths-overlap` on #12

#### Scenario: The factory waits for its dependencies

- **WHEN** the factory uses `wait`, and #12's run is parked in `waiting_human` with an open pull
  request whose paths #13 overlaps
- **THEN** #13 starts on the base branch, as before
