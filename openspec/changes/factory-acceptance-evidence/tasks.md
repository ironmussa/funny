# Tasks

## 1. The scorer (needs no code)

- [x] 1.1 Add `.funny/scorers/issue-resolved/scorer.md` with the labels and rubric of D11; verify that `parseScorerMarkdown` accepts the file in a test that reads it from the repository
- [x] 1.2 Add it to `docs/guides/factory-scorers.md` as the first example, and verify that the guide's copy parses too

## 2. The reviewer sees the issue and answers the criteria

- [x] 2.1 Give the reviewer `issue.md` with a contract too, in `request` and `whatItMustDo`; verify with a test that fails today: a run with a contract starts its review with the issue as a role input, and the issue's text is not in the prompt
- [x] 2.2 Add `criteria` to `factoryReviewResultSchema` (id, status, evidence, note) with the rules of D3; verify `met` without evidence is refused and a stored verdict without `criteria` parses
- [x] 2.3 Number the criteria in the prompt and add `C0` (D2); verify the prompts for runs with a contract, without one, without an issue and with an approved spec
- [x] 2.4 Refuse a result that leaves a criterion out, and turn `not_met` into a `high` finding on the `spec` axis (D4); verify a `pass` with an unmet criterion does not allow a merge and its feedback names the criterion
- [x] 2.5 Copy the criteria when a verdict is carried and after an integration review (D8); verify both, and that new work is answered again
- [x] 2.6 Show the criteria in the pull request comment, and document the review in `openwiki/architecture/issue-factory.md`; verify the comment neutralizes mentions

## 3. Triage writes criteria that can be checked

- [ ] 3.1 Add the optional `cause` to the contract schema and to `contractText` (D9); verify a contract from before parses and an assumed cause is marked for the implementer and the reviewer
- [ ] 3.2 Ask for the symptom criterion and the cause in the triage prompt; verify with the prompt's test

## 4. The gate for unverified criteria

- [ ] 4.1 Migration in both dialects: `factory_settings.criteria_gate` and `factory_runs.criteria_acceptance`; verify with the migrated test database on SQLite and PostgreSQL
- [ ] 4.2 Add the setting to the factory settings contract, `.funny/factory.yaml` and its precedence; verify the file's value applies and a member's wins
- [ ] 4.3 Add the evidence check of D3 (files and checks of the commit) through the `CodeHost` port; verify an invented file, a red check and a check that turned green
- [ ] 4.4 Add `criteriaCheck` to `mergeGate` and the `unverified-criteria` hold reason to the run vocabulary (D5); verify report, hold, accepted and a verdict without criteria, for one merge and for a batch
- [ ] 4.5 Add `criteria` to the gate outcomes, with mode `shadow` under `report`, and to `scripts/factory-gate-audit.ts`; verify the audit prints how many runs `hold` would have held, and that person waits do not count shadow outcomes
- [ ] 4.6 Add `factory.acceptCriteria` with a compare-and-set on the commit and the list (D7), audited; verify 403 without `steer`, 409 for another commit or list, and that a high-risk run still waits for its approval
- [ ] 4.7 Client: criteria with their evidence in the run detail, the accept action, the wait's text on the card, and the setting with its `settings-index.ts` entry in en, es and pt; verify with stories and component tests for each status
- [ ] 4.8 Document the setting in `openwiki/architecture/issue-factory.md` and `CLAUDE.md`; verify `bun run lint` and `bun run typecheck` pass

## 5. Mentions, and what the figures say

- [ ] 5.1 Migration for `factory_merge_mentions`, moving rows `regressed` by `follow_up` (D10); verify with rows inside and past their 14 days
- [ ] 5.2 Record mentions in the durability check, add the mutation that decides one, and show them in the run detail and the breakdown; verify the scenarios of `factory-merge-durability`, with the texts of funny #610 and #618 as the case that is not a regression
- [ ] 5.3 After 20 scored runs, have a member read 10 of them and record in `results.md` how often the scorer and `C0` agree with the member, and the share of runs with unverified criteria; decide there whether to turn on `hold`

## 6. End to end

- [ ] 6.1 On test-funny, send an issue whose contract is met by a change that does not solve it, and confirm `C0` sends it back; then one with a criterion only production can show, and confirm it waits under `hold` and merges once accepted
- [ ] 6.2 Confirm on test-funny that a merged run gets an `issue-resolved` score
