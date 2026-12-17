# Tasks

## 1. Cost of a run

- [x] 1.1 Add `factory_runs.cost_usd` (nullable, migration in both dialects) and `costUsd` on the run view; verify with a store test that an old row reads as not recorded
- [x] 1.2 Add a pure `runCost(threadCosts)` in the `runs` module (sum of implementing and role threads, zero as not recorded) and write it in the settlement write when a run reaches an ended state; verify with tests for an implementing plus a review thread, an all-zero run, and a run that ends, is retried and ends again
- [x] 1.3 Add the start-up pass that fills `cost_usd` for ended runs where it is `NULL` and threads still exist, by compare-and-set; verify with a test that two passes write once and a run without threads stays not recorded
- [x] 1.4 Extend the `factory-outcomes` contract and `summarizeOutcomes` with total cost, mean cost per run, cost per merged run and runs with a cost, per implementing group, and total and mean cost per role group; read live thread costs for runs that have not ended; verify with the spec's 1, 1, 2, 4 USD example, a group with no merged run and a role group
- [x] 1.5 Show the cost columns in the breakdown table and the run's cost in its detail (shadcn components, `data-testid`s, counts beside figures); verify with a component test and a story for a group with and without recorded cost
- [x] 1.6 Document the cost figures and the cost-per-merged-run rule in `openwiki/architecture/issue-factory.md`; verify the section names the column and the rule

## 2. Waits for a person

- [x] 2.1 Add a pure `personWaitsOf(run, gateRecords)` (held records resolved by a person, plus held records open on a parked or ended run; wait time from the resolved ones); verify with tests for a member's approval, an agent that got past a failed review, a run stopped while held, and a run with no record
- [x] 2.2 Load the window's gate outcome records in the outcomes reader and add to each implementing group the mean waits per run, the median wait time and the merged runs nobody acted on; verify with `summarizeOutcomes` tests, including "not recorded" for a group without any record
- [x] 2.3 Show the three figures in the breakdown table; verify with a component test, and add the figures to the openwiki page

## 3. Figures per period

- [x] 3.1 Extend the `factory-outcomes` contract: the `outcomes` input takes either `windowDays` or `{ period, start }`, and add the `outcomeSeries` input (`period`, `count` up to 26 weeks or 12 months) and response (per period: figures, flow versions, models, `empty`, `open`); verify it type-checks from the client and the server and that an input with both a window and a period is refused
- [x] 3.2 Add pure period helpers (ISO week from Monday and calendar month, in UTC, from `startedAt`) in `@funny/shared`; verify with tests for a Sunday-to-Tuesday run, a year boundary and a week that spans two months
- [x] 3.3 Change the outcomes reader's cutoff to a `[from, to)` range and add `summarizeSeries`, reusing the per-run arithmetic of `summarizeOutcomes`; verify with tests for three months with an empty middle one, two flow versions in one period, and each cause of an open period
- [x] 3.4 Add the `factory.outcomeSeries` procedure and the period input of `factory.outcomes` with `projectProcedure('view')`, answering only the caller's own factory; verify with port tests for a member and for a user without a role (404)
- [x] 3.5 Add the `data/factory/` queries and hooks, the week and month options with a period picker on the breakdown, and the "Over time" table with the open badge; verify with component tests and stories for a series with an empty and an open period
- [x] 3.6 Document the series, the bucket rule and the open mark in the openwiki page; verify the section names both procedures

## 4. Merge durability

- [x] 4.1 Add `IssueTracker.activitySince` and `CodeHost.commitsSince` to the `host` ports with their record types, and implement them in `github/` (issue timeline: `reopened` and `cross-referenced` from issues only; commits on a branch since a time); verify with adapter tests over recorded responses, including a cross-reference from a pull request that is dropped, and that `fitness:factory-modules` passes
- [x] 4.2 Add `factory_merge_checks` (both dialects) and the `durability` module with its transition table and store: insert-if-absent, the compare-and-set from `watching` to `regressed` or `held`, and the move of `next_check_at`; add the module to `MODULES` and the machine to `docs/architecture/state-machines.md`; verify with store tests that two writers record one result and that a final result is never rewritten
- [x] 4.3 Add the pure signal rule (`reverted`, then `reopened`, then `follow_up`; only signals dated after the merge and inside the 14 days; the two revert message forms; a run without an issue); verify with a test per spec scenario of "Three signals mark a merge that did not hold"
- [x] 4.4 Add `engine/factory-durability-sweep.ts` as a watcher tick phase: start watches for merged runs of the last 14 days without a row, check due rows hourly, one commit listing per watched branch, the final check after `watch_until`, and a host error that leaves the row `watching`; verify with sweep tests over a fake host for the backfill, a signal on day 3, a server down past the 14 days, and a failed read
- [x] 4.5 Add a test that a `regressed` result changes nothing on the run (state, controls, labels), and confirm `fitness:factory-modules` rejects an import of the durability store from `landing` and `admission`
- [x] 4.6 Add durability counts (watching, held, per signal, share held over ended watches) to `summarizeOutcomes` and `summarizeSeries`, and the result with its link to the run view and `funny_factory_run`; verify with the spec's 6-of-8 example, an all-watching group and a port test that a user without a role gets 404
- [x] 4.7 Show the durability columns in the breakdown and the series, and the result on the run's detail; verify with component tests and a story for each result
- [x] 4.8 Document merge durability (signals, which reverts are recognized, the GitHub requests it makes) in the openwiki page and `CLAUDE.md`; verify the section states that no gate reads the result

## 5. Scoring live runs

- [x] 5.1 Add `outcomes` to the scorer frontmatter schema and parser (default `merged`, an unknown value makes the scorer invalid); verify with parser tests and that the guide's sample still parses
- [x] 5.2 Add `factory_scores.graded_state` and the unique index on (run, scorer, graded state) in both dialects, and take the graded state in the store's claim and reads; verify with store tests that a run gets one score per graded state and that old rows read as `merged`
- [ ] 5.3 Store the scoring thread's id on the claimed row as soon as it starts, and add adoption of a claimed row's thread through `role-runner`; add `outcome` to the role inputs and the no-pull-request diff text; verify with `role-runner` tests for a restart between start and answer and for a run without a pull request
- [ ] 5.4 Add the pure selection of the next run to score (merged, or ended for 24 hours in a declared outcome, inside the last 14 days, no row for that scorer and graded state); verify with tests for a run retried after 2 hours, a failed run that later merges, and a scorer without declared outcomes
- [ ] 5.5 Add `engine/factory-scorer-sweep.ts` as a watcher tick phase: one scoring thread per factory, none during an account pause, sampling and the daily limit through `planScorerSweep`, a failed start recorded as a failed score; verify with sweep tests for two due runs, a paused enabler, a full concurrency limit and two server processes
- [ ] 5.6 Split each scorer's totals into merged and not merged in `summarizeOutcomes`, `summarizeSeries` and the breakdown table; verify with the spec's 8-of-10 and 1-of-4 example and a component test
- [ ] 5.7 Update `docs/guides/factory-scorers.md` (the `outcomes` field, a sample scorer for failed runs, when a run is graded) and the openwiki page; verify both samples pass the parser test

## 6. Integration checks

- [ ] 6.1 Run `bun run lint`, `bun run typecheck` and the server and client suites the change touches; verify all pass
- [ ] 6.2 On an isolated instance (`bun run dev:instance`) with the test repository: merge a run, reopen its issue, and confirm the run shows `regressed` with signal `reopened` within the hour and stays merged
- [ ] 6.3 On the same instance with a scorer file at sampling rate 100: confirm a merged run gets a score without any member action, and that a second due run is scored after the first
- [ ] 6.4 Confirm the "Over time" table shows the instance's runs in the right week with cost per merged run, and that last week is marked open while a merge of it is watched
