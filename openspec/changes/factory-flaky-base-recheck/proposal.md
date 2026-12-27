# Proposal

## Why

One failed CI run on a base branch after a factory merge pauses the whole factory, even when the
failure is a flaky test. On 2026-12-26 `test (client)` passed for #809 in the merge queue and failed
on `master` minutes later on the same commit (`57d171d9a`). The factory opened an incident, and its
sentinel could only answer "probably a flaky test": it is read-only and cannot run CI again, and
that answer keeps the factory paused.

## What Changes

- Before a red base branch becomes an incident a person must look at, the factory re-runs the failed
  CI jobs of that commit **once**.
- **The factory keeps working during that re-run when each failed check already passed on the same
  commit** (typically in the merge queue). Without such a pass it admits nothing, but starts no
  sentinel and notifies nobody yet.
- If the re-run passes, nothing stays paused, and the factory **opens a GitHub issue for the flaky
  test**. A test that is flaky again gets a comment on its issue, not a second issue. The issue is
  never sent to the factory.
- If the re-run fails, gives no answer in time, or cannot be started, the incident goes on as today.
- The factory view says that the base branch is being checked again, and whether the factory is
  paused meanwhile.
- **Fix:** "Close incident and resume" holds for the commit it was closed on. Today the next tick
  opens the incident again while the branch is still red.

Out of scope: flaky failures in a pull request's own CI (`wait_ci` and its fix loop), quarantining
tests, and sending flaky-test issues to the factory.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `issue-factory`: a red base branch is re-checked before its incident is investigated; confirmed
  flaky failures become issues; a member's close holds for its commit.
- `factory-pipeline-board`: the incident banner shows a re-check in progress.

## Impact

- **Server:** `services/factory/roles` (incidents, sentinel), `host` and `github` (what else ran on a
  commit, re-running its failed jobs), `engine` (wiring), the factory tRPC port.
- **Core:** `github-app/pull-requests.ts` names the failed tests found in a job's log.
- **Database:** a column on `factory_incidents` and a new table `factory_flaky_tests` (SQLite and
  PostgreSQL).
- **Client:** the incident banner, in the factory view and the project settings.
- **GitHub App:** uses `actions: write`, which re-running blocked checks already needs. An
  installation that has not accepted it keeps today's behavior.
