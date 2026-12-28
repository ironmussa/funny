# Tasks

Each group ships on its own, in this order. Nothing removes a person before group 6.

## 1. Tiers, without effect

- [ ] 1.1 Archive `factory-flaky-base-recheck` before this change is archived (tiers can be built before that); verify that the MODIFIED blocks of this change still match the main specs with `openspec validate factory-risk-tiers --strict`
- [ ] 1.2 Add the optional `tier` to the risk class in the shared contract (D1); verify that a stored class without it parses and reads as `critical` when `high`
- [ ] 1.3 Add a pure check for additive migrations in `test-guard` (D2); verify with a table test over this repository's own migrations in both dialects, plus an update, a drop, a removed line and a missing patch
- [ ] 1.4 Decide the tier in `classifyRisk`; verify one test per row of D1's table and that one critical reason wins
- [ ] 1.5 Add `critical_paths` to the definition file and the settings, joined with the built-in list (D3); verify that neither can remove a path and that the file is read from the default branch
- [ ] 1.6 List this repository's boundaries in `.funny/factory.yaml`, and add a script that prints the tier of past runs from stored data; verify by reading the December 2026 runs against the reading in proposal.md, and record the counts in `baseline.md`
- [ ] 1.7 Show the tier and its reasons in the run detail, and describe the tiers in `openwiki/architecture/issue-factory.md` and `GLOSSARY.md`; verify with component tests and a story per tier

## 2. The risk reviewer, observing

- [ ] 2.1 Add the read-only stage `risk_review` to the stage agents, with the proposal of another provider and the notice (D6); verify that an unavailable or unsupported provider refuses the stage and tries no other
- [ ] 2.2 Add the answer's schema and the pure decision over it (D5); verify a table test of every row, a risk left out and evidence that does not exist
- [ ] 2.2b Build the evidence check of `factory-acceptance-evidence` D3 (files and checks of the commit, through the `CodeHost` port) and the writing of `shadow` gate records, unless that change did; verify an invented file, a check of another commit, and that person waits do not count shadow records. Tick its 4.3 when done
- [ ] 2.3 Add the role on `role-runner`, with its prompt; verify that the prompt has the risks and no part of the first review, and that issue text arrives only as a role input
- [ ] 2.4 Store risk reviews per commit in both dialects and carry them across a clean base merge; verify that new code needs a new one
- [ ] 2.5 Add the member-only mode with `off` and `observe`, run the role after the review step (D4, D7) and record `risk_review` as `shadow`; verify that `off` starts no thread and that `observe` still holds for the member
- [ ] 2.6 Show each risk's answer and evidence on the run and beside the approval, add the setting to `settings-index.ts` and document it; verify with component tests and `fitness:settings-index`

## 3. The backtest

- [ ] 3.1 Add the format of `.funny/risk-cases/*.yaml` with its validation and a guide; verify that an unknown pull request, an unknown risk and a patch that does not apply are each reported
- [ ] 3.2 Add the runner job that applies a case in a throwaway checkout and commits it locally; verify that nothing is pushed, the checkout is removed when the case ends or fails, and a path outside the checkout is refused
- [ ] 3.3 Add the `backtest` module with its state machine in `MODULES` and `docs/architecture/state-machines.md`; verify that it resumes after a restart, can be cancelled, and never writes to a run or to GitHub
- [ ] 3.4 Compute the result and the key it belongs to (D8); verify 29 cases, 9 critical ones, one miss, one case that could not run, and a changed prompt
- [ ] 3.5 Add the start with its confirmation and the result screen; verify that it states the uncertainty for the number of cases and that no agent tool starts it
- [ ] 3.6 Write at least 30 cases for this repository, at least 10 of them critical (user isolation, permissions, lost data, a weakened gate); verify that each patch applies and that the tests of its pull request do not all fail, so CI alone would not explain a catch

## 4. Suspension

- [ ] 4.1 Record on a merged run its tier and whether a member approved it; verify for a single merge, a batch and GitHub's queue
- [ ] 4.2 Add `factory_tier_states` with its compare-and-set moves (D9); verify two writers, a merge a member approved, and merges counted before a restore
- [ ] 4.3 Evaluate it in the durability sweep, and tell the member with a push that opens the factory; verify each scenario of "Reverted merges suspend a tier"
- [ ] 4.4 Show a suspended tier on the board and in the settings, with the action to restore it, audited and only from a member's session; verify with a tRPC test for a viewer and for an agent

## 5. Reverts that merge

- [ ] 5.1 Store the commit of the revert the server opened on its incident; verify that a later push is seen as another head
- [ ] 5.2 Add the member-only setting and the pure decision of D10; verify one test per condition that does not hold
- [ ] 5.3 Merge through the merge lane or GitHub's queue, reopen the issue and tell the enabler; verify that the issue gets no run in automatic mode and that a second revert never merges for an incident
- [ ] 5.4 On test-funny, merge a change that breaks the base branch; verify that the revert merges once its checks pass and the branch is green

## 6. Enforce

- [ ] 6.1 Let the merge gate accept a risk review for `medium`, for one merge and for a batch; verify that `critical` is held with every answer a model can give, and that `off` gives the same results as before this change on the existing gate tests
- [ ] 6.2 Send a risk not covered to the implementer once, then to the member (D5); verify a fix, a disagreement and a spent round limit
- [ ] 6.3 Refuse `enforce` without a passed backtest of the current key, and return to `observe` when the key changes; verify both on the server, not only in the settings screen
- [ ] 6.4 Word the new waits in the run vocabulary and the board; verify `fitness:factory-run-vocabulary`
- [ ] 6.5 Run lint, type checks and the shared, server, runtime and client suites; then run a `medium` and a `critical` issue on test-funny with `enforce` and verify that only the second waits for a person

## 7. Decide on this repository

- [ ] 7.1 Observe here, run the backtest and record in `baseline.md` the tier counts, the seeds caught, the cost per review and where the risk reviewer and the member disagreed; verify that it ends with a decision to enforce, adjust or stop, made by the member

## 8. Later phase: hidden scenarios

- [ ] 8.1 Spike D11 on five past runs: where a scenario can run, its cost and how many were wrong; verify that the result is written down and ends in a new change or in a decision not to do it
