# Design

## Context

See proposal.md for the motivation. What shapes the approach:

- `roles/factory-sentinel.ts` decides on each factory's tick from the stored incident
  (`factory-incidents.ts`: `open → investigating → reported → closed`, compare-and-set, at most one
  not-closed incident per repository and base branch by a partial unique index). Several servers and
  several factories of one repository run it.
- The factory can already re-run jobs: `rerunBlockedChecks` posts `rerun-failed-jobs` with a token
  that can do nothing else (`issueActionsRerunner`). It takes a pull request and is used only for
  checks a GitHub limit blocked.
- GitHub lists a commit's check runs from every workflow run. #809's commit has `test (client)`
  twice: `success` (`merge_group`) and `failure` (`push`). `rerun-failed-jobs` gives the job a new
  check run id, and the list then holds the newest one of that workflow run.
- `ci.yml` cancels superseded runs of the same ref, so a merge during a re-run cancels it.
- `factory-lanes` is not archived and modifies the same requirement; the delta here starts from its
  text. Archive `factory-lanes` first.

## Goals / Non-Goals

**Goals:** decide flaky or real with a CI result, not an agent's opinion; no second lifecycle beside
the incident; every doubt ends in today's behavior.

**Non-Goals:** a flake rate or quarantine; a setting to turn this off or to change the number of
re-runs; the pull request's own CI.

## Decisions

### D1. A `confirming` state on the incident

```
(insert) ─▶ confirming ──▶ open ─▶ investigating ─▶ reported ─▶ closed
                 └── flaky / green / member ─────────────────────▶ closed
```

Opening an incident inserts it as `confirming` (or as `open` when it cannot be re-checked). The
unique index makes that insert the claim, so only its winner asks for the re-run. New transition
`confirm: confirming → open`; `close` also accepts `confirming`. `release` and `claim` do not: any
factory with write access may settle a re-check, and the one that wins the compare-and-set becomes
the incident's opener.
`closedBy = 'flaky'` marks a passed re-check. A new column `recheck` (JSON) holds what the decision
needs after a restart: when it was asked, whether it `holds` admissions, and per failed check its
name, URL, failed step, failed tests and whether it passed before.

_Alternative:_ a separate table for re-checks. Rejected: two records would have to agree on whether
the branch is paused.

### D2. One pure function decides each tick

`nextRecheckStep({ recheck, commitCi, headCi, now })` answers `wait | flaky | recovered | confirmed`,
with the order of the spec. It reads the **red commit**, not the branch's head, because the head may
have moved while the factory kept working.

- _Old result or new one:_ a failing check counts as failed again only when its URL (which carries
  the job id) is not one of the stored ones. GitHub can answer the old failure for a while after it
  accepts a re-run.
- _Cancelled:_ `cancelled` is a failed conclusion for `CiState`. Here it is no answer, and the head
  decides. A new red head is then confirmed with no second re-run, so a string of merges cannot
  postpone an incident forever.
- _Limit:_ 60 minutes from `askedAt`, which also covers a server that stopped between the insert and
  the re-run request.

- _Head green at another commit:_ `recovered`, at once while the re-check holds admissions; one that
  does not hold waits for its answer, since a flaky test is worth an issue. A head with no check yet
  counts as still running.
- _Confirmed on the head:_ the incident's red commit and its candidate merges become the head's.

A commit whose earlier incident has a `recheck` is not re-checked again.

### D3. Keep working only on proof from the same commit and workflow

`holds = false` needs a passing result for every failed check on the same commit. Check names are not
unique across workflows, so the adapter lists the commit's workflow runs
(`/actions/runs?head_sha=`) and compares workflow ids. `CiState` lists at most five failures: with
five, there may be more, so it holds. While `holds` is false, `superviseBases`, the settings and the
run's wait reason must not treat the incident as a pause; `incidentReason` answers `null` for it, and
that is the one place that decides.

_Alternative:_ never pause during a re-check. Rejected: without an earlier pass, a failure is most
likely real. _Alternative:_ skip the re-run when the commit already passed. Rejected: the base branch
would stay red, and nothing would show whether the failure is stable.

### D4. Host port

Two optional `CodeHost` members, absent on a host that cannot do it (the incident then opens as
today):

- `passedElsewhere(reader, sha, checks)`: the checks with a pass per D3 (the checks, since a name is
  not unique);
- `rerunFailedChecks(reader, checks)`: refuses, before asking anything, when a check is not an
  Actions job. It shares `rerunFailedJobs` and the re-run-only token with `rerunBlockedChecks`.

The red commit is read with the existing `branchState`, whose adapter already takes any ref; the port
documents it.

### D5. Test names come from the log, by pattern

`failedTestsOf(log)` in core, beside `excerptOfJobLog`, reads the full log for the runners that file
already knows (bun, vitest / jest, pytest, go) and fills an optional `FailingCheck.failedTests`. The
names are read before the re-run and stored in `recheck`. No model is asked. A job with more than
three failed tests gets one issue for the check: many failures at once are usually one cause.

Log text is written by whoever wrote the code under test, so it goes through the same neutralizing as
automation issues (no mentions, no markup), with a length limit.

### D6. One issue per test, remembered

Table `factory_flaky_tests`: repository, key (hash of check and test name, unique per repository),
title, issue number and URL, times seen, last seen, the factory that settled the re-check, the
pending write, and when it was first and last asked. Rows are written when the incident closes as
flaky, in the same transaction (SQLite has none here: the close comes first, so a crash in between
loses an issue and never repeats one); each tick then sends pending writes, claimed with
a compare-and-set. A write whose answer was lost is found by its hidden marker
(`IssueTracker.markedIssues`), as automations do. An open issue gets a comment; a closed one is
reopened and gets a comment; a deleted one is opened again.

The issue is opened as the enabler whose factory settled the re-check, recorded with
`server-activities`. It carries no label, so the watcher never picks it up.

### D7. A member's close holds for its commit

`mergesToWatch` skips earlier merges only after `unrelated`. A member's close is therefore undone on
the next tick while the branch is red. `watch` now opens nothing when the last closed incident was
closed by a member at the branch's current commit. The branch may have moved to another red commit
while the incident was open, so the incident keeps the last red commit seen (`seen_sha`), and the
close holds for that one.

## Risks / Trade-offs

- [New work starts for up to 60 minutes on a branch that is really broken] → only when that commit
  already passed the same checks, and runs still integrate the base branch before they merge.
- [A test that fails often but not always is called flaky] → it is, and its issue collects every
  occurrence.
- [A re-run costs Actions minutes] → one per red commit, failed jobs only.
- [Re-running an old commit could cancel a newer run of the same ref] → it is asked only while the
  red commit is the branch's head.
- [`actions: write` not accepted] → today's behavior, logged once per incident with the reason.

## Migration Plan

One additive migration (`YYYYMMDDHHMM_factory_flaky_recheck`): the columns `recheck` and
`seen_sha` on `factory_incidents`, and the new table, in both dialects. Only the server is deployed. An older server reads the unknown state
`confirming` as `open` and would start a sentinel, so do not run both versions together for long.
Rollback: close `confirming` incidents, then deploy the earlier version.
