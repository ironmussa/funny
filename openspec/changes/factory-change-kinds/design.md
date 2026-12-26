# Design

## Context

See proposal.md for the motivation. What exists today:

- `proofAllowsMerge` (`proof/factory-proof-runner.ts`) accepts `pass`, or `skipped` when no test is required. `regressionTestRequired` reads the issue's labels.
- The runner's proof (`runtime/services/regression-proof.ts`) runs the changed tests twice on the head, then on the base with the changed tests and support files copied in.
- `checkTestWeakening` (`test-guard`) reads removed tests, skips, lower coverage and CI edits from the diff. Any finding makes the change high risk, and a person must approve it.
- `lintCleanup` is the precedent: triage proposes, the server checks the diff (`lintCleanupRefusals`) and a member can say otherwise.

## Goals / Non-Goals

**Goals:**

- A correct change to tests only, or a correct cleanup, reaches the review without a person and without a filler test.
- A change to behavior cannot avoid today's proof because an agent, or the text of an issue, calls it something else.

**Non-Goals:**

- Proving that a cleanup keeps behavior. CI and the review judge that, as they do for everything the proof does not see.
- Changing the risk class. A kind lowers no risk.

## Decisions

### D1. Triage names the kind, the server checks it

`factoryContractSchema` gains `changeKind: 'behavior' | 'tests' | 'cleanup'`, optional. Absent means `behavior`, so contracts already stored keep their meaning. Triage runs before there is a change to justify, which is why it names the kind and the implementer does not. A contract from an approved spec has no kind: a change that needed product decisions is `behavior`.

Alternative: infer the kind from the pull request alone. Rejected for `tests`: an implementer that answers a real bug with only a new test would be let through.

Alternative: use issue labels. Rejected: they are the author's words, and nothing compares them with the change. `docs` and `chore` keep working as they do.

### D2. The check is a pure function over the pull request's files

`proofPlanOf(claimed, globs, change)` in `test-guard` answers `{ kind, refusal, impossible }`. It runs for each head commit, on the same file list the risk class reads.

| Claimed   | It holds when all are true                                                                                                                                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tests`   | the file list is whole; every file matches a proof rule or a support glob; at least one matches a rule; `checkTestWeakening` found nothing                                                                               |
| `cleanup` | the file list is whole; every code file that adds lines has a readable diff; `checkTestWeakening` found nothing; no suppression is added and no lint or type configuration changes (the checks of `lintCleanupRefusals`) |

`tests` uses the flow's own globs and not `isTestFile`, which also accepts any file under a folder named `test` or `specs`.

A refused kind becomes `behavior`. The proof's finding then says why, for example: `This was taken as a change to tests only, but it changes src/a.ts.`. The implementer can take that file out or write a regression test.

A cleanup that deletes the tests of the code it deletes is refused by this rule, since a removed test is a weakening. It then waits for a person, as it does today.

### D3. The proof takes a mode

The runner's request gains `mode: 'regression' | 'head-only'` and `headRuns`.

- `tests`: `head-only`, five runs. Two runs show little about a change whose purpose is usually stability. All five must fit in the step's time budget; if they do not, the verdict is an environment failure, as today.
- `cleanup` with changed test files: `head-only`, two runs. Without any: the server records `skipped`, allowed.

The runner answers the mode it ran. A server that asked for `head-only` and gets no mode back is talking to an older runner, and reads the result as today's proof.

The stored proof gains `kind`, and `allowsMerge` is decided when it is recorded, so the merge gate, batches and carried proofs need no change. `reusedProof` reuses a record only when its `kind` is the run's kind now: a five-run pass must not stand as a regression proof after a member corrects the kind.

The check on GitHub says what was shown and no more: `Only tests changed: they pass 5 times`, `Cleanup: no regression test needed`.

### D4. An impossible proof stops at once

When the kind is `behavior` and the change only adds or edits test and support files (a removed or renamed file is not copied, so then the proof runs), the base with those files copied in is the head. The proof cannot pass, so the step does not run it. It fails with an error the flow's `should_retry` does not match, and the run waits for a person with the reason `proof-impossible`.

The files that are copied decide this, so it is exact: one changed file outside those globs and the proof runs as today.

### D5. A member corrects the kind

`factory.setChangeKind` (needs `steer`, audited) stores the member's kind on the run. It takes the place of triage's, and D2 checks it all the same: a member cannot declare "tests only" a change that touches code. A run waiting with `proof-impossible` or a failed proof goes on from its proof step.

It is refused while the run merges: its proof was already read there. Agents get no tool for it, like merge approvals.

### D6. What the agents are told

- **Triage** gets the three definitions and one rule: when in doubt, `behavior`. A cleanup removes, moves or merges code and changes nothing a user or a caller can see. An issue that asks for both a fix and a cleanup is `behavior`.
- **The implementer** gets the kind with the contract. For `tests`: change only test files; if the fix needs code, change it and add a regression test. For `cleanup`: add no test that only asserts that something is gone. The line about the regression test in `implement.md` applies to `behavior`.
- **The reviewer** gets the kind and what the proof did not show. For `tests` it compares each changed assertion with the old one, and a weaker one is a `high` finding. For `cleanup` it looks for any change a caller could notice.

### D7. Opt-in per flow

`change_kinds: [tests, cleanup]` on the `regression_proof` step, read from the default branch like the rest of the flow. Absent: none. A repository without it keeps the strict proof, and a pull request cannot turn it on for itself.

## Risks / Trade-offs

- [An issue's text persuades triage to answer `cleanup` for a change of behavior] → The proof is lost for that change; CI, the review and the risk class still apply. The kind is shown on the run, and only a repository that opted in is exposed.
- [Five passes do not prove a flaky test is fixed] → True, and the check does not claim it. #744 shows why: its old test only failed on a loaded machine. The reviewer has to be shown the cause, which triage's contract will state (openspec `factory-acceptance-evidence`, D9).
- [An assertion made weaker is not seen by `checkTestWeakening`] → The reviewer is told to compare them. Counting assertions was considered and left out: #744 removes more lines than it adds and is correct.
- [Five runs take longer] → Only the changed test files run, inside the same budget.

## Migration Plan

1. Deploy the server and the runner. No flow opts in yet, so nothing changes.
2. Turn on `change_kinds` in this repository's flow, by pull request (`.funny/**` is a sensitive path).
3. Send one issue of each kind and read their runs.
4. Delete the two filler tests, in a pull request a person merges.

Rollback: remove `change_kinds` from the flow. Stored kinds are then ignored.

`factory-proof-new-module` changes the text of the main proof requirement and is not archived yet. This change adds its own requirements instead of editing that one, so either can be archived first.
