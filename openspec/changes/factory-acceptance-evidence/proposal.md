# Proposal

## Why

The factory can merge a change that is green, proven and reviewed and still leaves the issue unsolved. Triage writes the contract, and from then on the reviewer judges the change against that contract and is no longer given the issue. A wrong diagnosis in triage is therefore never compared with what was reported. The reviewer also answers for the change as a whole, so a criterion it could not check leaves no trace.

We cannot tell how often this happens. On the local server, 170 runs merged and none was scored, because no repository has a scorer file. The other measure, merge durability, is too noisy: any new issue that mentions the run's issue or pull request counts as a regression. Of the 6 merges marked `regressed`, all by that rule:

| Run                   | Follow-up | What it is                                                                                                                                                  |
| --------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| funny #591            | #610      | Names the pull request as an example of a merge queue problem. Not a regression.                                                                            |
| funny #593            | #618      | Quotes a list of cards from another issue. Not a regression.                                                                                                |
| goliiive #2402        | #2422     | Names it as related background. No sign of a regression.                                                                                                    |
| goliiive #2397, #2398 | #2459     | The same error was seen again and the author asks whether the retry works. Both runs merged into a lane, so production may not have had the fix. Not known. |
| braindog #61          | #102      | A real defect. The reviewer saw it, rated it `medium`, and let it merge.                                                                                    |

## What Changes

- **The reviewer always gets the issue**, also when the run has a contract, and judges first whether the change solves the problem the issue reports.
- **Every acceptance criterion gets an answer with evidence**: `met`, `not_met` or `unverified`. A result that leaves one out is invalid.
- **A criterion that is not met goes back to the implementer**, like a `high` finding does today.
- **A criterion nobody could verify is shown, and can hold the merge.** A new factory setting, "Unverified criteria", is `report` (default) or `hold`. With `hold`, the run waits for a member, who accepts the listed criteria for that commit or sends the run back.
- **Triage writes criteria that can be checked.** For a bug, one criterion states the reported symptom, and the contract says what shows the cause.
- **A mention is no longer a regression.** It is listed on the run, and a member marks it as a regression or as unrelated. Reverts and reopened issues count as today.
- **A scorer, `issue-resolved`**, for this repository, and as an example in the scorers guide. It grades merged runs and says which step went wrong.

Not included: benchmarks from failed runs, automatic prompt changes, and running the change in a deployed environment.

## Capabilities

### New Capabilities

- `factory-acceptance-evidence`: the answer and evidence for each acceptance criterion of a run, what an unmet or unverified one does to the merge, and how a member accepts it.

### Modified Capabilities

- `issue-factory`: the reviewer is given the issue as well as the contract, and triage's criteria for a bug include the reported symptom.
- `factory-gate-outcomes`: a check that only reports records what it would have decided, marked apart from the decisions that held a run.
- `factory-merge-durability`: a reference from a new issue is a mention until a member marks it as a regression. This capability is defined by the change `factory-outcomes-over-time`, which must be archived first.

## Impact

- **Shared contracts:** the review result gains `criteria`; the triage contract gains `cause`; the run vocabulary gains a hold reason; the factory settings and `.funny/factory.yaml` gain the new setting.
- **Server:** the triage and review roles, the merge gate (one merge and batches), run control, gate outcomes and the durability check. One migration in both dialects: a settings column, a run column, and a table of mentions.
- **API and client:** a tRPC mutation to accept criteria and one to decide a mention; the run detail, the board's wait text and the factory settings with its `settings-index.ts` entry.
- **Prompts:** triage and review only. A repository's own flow needs no change.
- **Cost:** no new agent before the merge. The scorer adds one read-only thread per graded run, at most 20 a day per factory.
- **Runner:** no change.
