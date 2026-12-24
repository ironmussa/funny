# Design

## Context

See proposal.md for the motivation. What shapes the approach:

- `reviewPrompt` in `roles/factory-review.ts` uses `whatItMustDo`: with a contract it inlines the contract, and `request` reads the issue only when there is none. The issue reaches a role as the input file `issue.md`, never inline.
- A run with an approved spec already has a `checklist`: every validation item is answered, `schemaFor` refuses a result that leaves one out, and `withChecklistFindings` turns an unmet item into a `high` finding. Triage's `acceptanceCriteria` have no such answer.
- The reviewer is read-only and has no network. It cannot run a deployed app, and it can start while the checks still run.
- `mergeGate` in `landing/factory-merge-gate.ts` is the one decision for a single merge and for a batch. It reads stored records of one commit.
- A verdict is carried to a new head when that head only merges the base. An integration merge that settled conflicts is reviewed again, but only the settled paths.
- Contracts often hold criteria such as "typecheck passes" (goliiive #2402, funny #591). The checks answer those, not a reader.

## Goals / Non-Goals

**Goals:**

- One stored answer per criterion and commit, usable by the gate, the board and the scorer.
- No new agent, step or flow node before the merge.
- Figures on how often criteria go unverified before anyone turns on `hold`.

**Non-Goals:**

- Proving a fix in production. A criterion that needs it is `unverified`.
- Editing `Closes #N` in the pull request, or merging while the issue stays open.
- Changing severities. The braindog #61 defect was a judgement of severity, which `factory-review-defects-axis` addresses.

## Decisions

### D1. The reviewer answers the criteria, in the same result

The review result gains `criteria: [{ id, status, evidence, note }]`. The server numbers the criteria (`C1`, `C2`, …) in the prompt and matches answers by id. The spec checklist matches by text, which breaks when a model rewords an item, so criteria do not copy it. The checklist stays as it is.

_Alternatives:_ a separate verifier role gives a second opinion but adds a thread and a wait to every run. Asking the implementer is cheaper, but it would grade itself.

### D2. Criterion `C0` is the issue's own problem

The server adds `C0` to every review: "The change solves the problem the issue reports, at its cause and not only its symptom." It is judged against `issue.md`, not the contract, so a contract built on a wrong diagnosis can fail it. When the contract and the issue disagree, the reviewer says so in the note and answers `not_met`.

If the issue cannot be read, `C0` is `unverified`. A run without an issue has no `C0`. A run without a contract has only `C0`.

For a run with an approved spec, the team's decisions win over the issue's text. The prompt says that a difference the spec decided is not a failure of `C0`.

The reviewer got only the spec's validation items before this change, so it could not know those decisions. It now gets the whole approved spec as the input `spec.md`.

A run without an issue never reaches a review (`validateFlowForIssuelessRun` refuses such a flow), so the code has no case for it. When the issue could not be read, the server stores `C0` as `unverified` whatever the reviewer answered.

### D3. Three statuses, and evidence of a fixed kind

`evidence` is one of:

| Kind    | Reference            | Example                            |
| ------- | -------------------- | ---------------------------------- |
| `test`  | file and test name   | the regression test of the symptom |
| `code`  | file and line        | the condition that changed         |
| `check` | name of the CI check | typecheck, lint                    |

`met` needs evidence; the schema refuses it without. `not_met` and `unverified` need a note. The server confirms that a named file exists in the commit, and that a named check belongs to the commit and is green when the gate asks. If either fails, the gate treats the criterion as `unverified`. This catches an invented reference, not a wrong reading.

### D4. `not_met` blocks through the existing finding path

An unmet criterion becomes a `high` finding on the `spec` axis, as an unmet checklist item does. The implementer gets it, the review runs again, and the three-round limit applies. This holds in both modes, because the reviewer is already told that an unmet requirement is `high`.

### D5. `unverified` never goes to the implementer

The agent usually cannot produce the missing evidence, so a round would be wasted. A new `criteriaCheck` in `mergeGate`, after the review check and before risk, answers:

- `report`: let it through, and record a gate outcome with mode `shadow` (reserved for this in `factory-gate-outcomes.ts`).
- `hold`: hold with the reason `unverified-criteria`, unless a member accepted them.

The gate list gains `criteria`. Because the check is in `mergeGate`, a batch asks it too.

A verdict stored before this change has no `criteria`. The gate lets it through, so a deploy holds no run in flight.

### D6. The setting starts as `report`

`criteria_gate` is a column of `factory_settings` and a key of `.funny/factory.yaml`, with the usual precedence. We do not know how many criteria go unverified, and holding every such run could stop the factory. Turn on `hold` for a project once the audit shows a share its members can handle.

### D7. Accepting criteria is for one commit and by a member

`factory.acceptCriteria({ runId, expectedSha, criteria })` stores `{ sha, criteria, userId, at }` on the run with a compare-and-set, and the run continues at `merge`. It is refused when the commit or the unverified list is not the one shown.

It is its own action and not part of the merge approval, because the questions differ: "is this risky?" and "is this solved?". A run held for both shows both, and accepting one leaves the other. No agent tool accepts criteria. Sending the run back uses the controls that exist.

### D8. Answers follow the verdict

A verdict carried across a base merge carries its criteria and their acceptance. An integration review judges only the settled paths, so it is not asked for criteria: the server copies them from the reviewed commit it started from. A new commit by the implementer gets a full review and new answers.

### D9. Triage: a symptom and what shows the cause

The prompt asks that, for a bug, one criterion states the reported symptom as something that can be observed. The contract gains an optional `cause: { statement, evidence, confidence: "shown" | "assumed" }`. The implementer and the reviewer read it, and an `assumed` cause is marked as something to confirm. It is optional, so stored contracts still parse.

_Alternative:_ refuse an `assumed` cause with `needs_info`. Many good fixes start from an assumption that the implementer confirms.

### D10. Mentions are a table, decided by a member

`factory_merge_mentions (run_id, issue_number, created_at, state, decided_by, decided_at)`, with states `open`, `regression` and `unrelated`. Each leaves `open` once, by compare-and-set. The hourly check inserts mentions and never moves the watch because of one. Marking a mention as a regression moves the watch to `regressed` with signal `follow_up`, from `watching` or `held`, since a member may answer after the 14 days.

_Alternatives:_ matching words such as "regression of" would have missed braindog #102, which says "Seguimiento". Letting a model classify them adds a cost and an error rate to a figure meant to check models.

The migration moves rows that are `regressed` by `follow_up` back to `watching`, with their issue as an open mention. The next check sets those past 14 days to `held`.

### D11. The scorer is a file, with four labels

`.funny/scorers/issue-resolved/scorer.md` targets `run`, samples 100 % and grades merged runs: `solved` (3), `partly` (2), `cannot-tell` (1), `not-solved` (0), passing at 3. The rationale starts with the step that went wrong (`triage`, `spec`, `implement`, `proof` or `review`). The rubric tells the grader to form its own view from the issue and the diff before it reads the review verdicts.

It is a second opinion after the merge, so it also shows whether the reviewer's `C0` answers are right.

## Risks / Trade-offs

- [The reviewer answers `met` too easily] → Evidence is required and its reference checked. Compare `C0` with the scorer's label.
- [`C0` sends good changes back] → It uses the existing three rounds, then a person decides. Watch the first-review-passed figure.
- [`hold` stops too many runs] → It is off by default, and the shadow outcomes give the share first.
- [The issue text tries to steer the reviewer] → It stays an input file with the existing warning, and is not inlined.
- [Open mentions are never decided] → The breakdown shows their number apart, so the share that held is not read as certain.
- [Both the scorer and the reviewer are models] → A member's reading of a sample is the reference (task 5.3).
- [A rollback meets `criteria` in stored verdicts] → The older schema drops unknown fields. A run held with the new reason must be released before a rollback.

## Migration Plan

1. Archive `factory-outcomes-over-time`, which defines `factory-merge-durability`.
2. Deploy the server. The migration adds columns and a table and moves the `follow_up` rows. No runner deploy.
3. Merge the scorer file. It grades merges of the last 14 days first, up to 20 a day.
4. After about 20 scored runs, read the figures and decide on `hold` per project.

To roll back, set the mode to `report`, release the held runs and deploy the previous server.
