# Tasks

## 1. Awaiting merge on the board (contracts and client)

- [x] 1.1 Add a `delivery` flag to each fixed reason in `@funny/shared/contracts/factory-run-vocabulary` and a pure `isFactoryRunInDelivery(run)` (D1); verify with unit tests for: parked ready with an open pull request, "pull request comments", waiting for GitHub, high-risk approval (false), failed proof (false), no pull request (false)
- [x] 1.2 Send `delivery` with every run view on the server (where the reason and offered controls are decoded) and in `funny_factory_runs` / `funny_factory_run`; verify with a server test of the run view and that `fitness:factory-run-vocabulary` passes
- [x] 1.3 Add the pure lane delivery stage (D2) to `contracts/factory-lanes` and send it with the lane views, with one aggregate query for "has a merged run" per factory; verify with unit tests for each stage and a repository test that a lane with a merged run and no finish pull request is `collecting`
- [x] 1.4 Add the `delivery` column to `board-columns.ts` and make `placeFactoryRuns` take the lanes and return the runs grouped per lane card, in the rule order of D8; verify with `factory-board.test.ts` cases for each scenario of the modified "Stage columns" and "Done shows every finished run" requirements, including a run whose lane is not listed
- [x] 1.5 Build `LaneDeliveryCard` (shadcn `Collapsible`, `BranchBadge`, `LabelBadge`, `data-testid="factory-lane-delivery-{lane}"`) and render the Awaiting merge column in the board and the `delivery` section in the list layout; verify with a component test that the #2183 case shows one card with 11 merged runs and that the header counts cards, not inner runs
- [x] 1.6 Add the "delivered" marker to `factoryRunSteps` and stop drawing a run in delivery as finished (state dot); verify with `factory-run-labels` tests for the two new "Flow progress strip" scenarios and that existing strip tests still pass
- [x] 1.6a Offer "Finish lane" on `LaneDeliveryCard` through the lanes dock's existing action and capability check, worded "Update pull request" when the finish pull request is open (`data-testid="factory-lane-delivery-finish-{lane}"`); verify with component tests: shown and calls the action for a member with `steer`, absent without it, and the refusal for a lane with a run in flight is shown as in the dock
- [x] 1.7 Add the column, stage and marker strings to the `en`, `es` and `pt` locales and a story for the Awaiting merge column; verify `bun run lint` and `bun run typecheck` pass
- [x] 1.8 Update the factory board section of `openwiki/architecture/issue-factory.md` with the Awaiting merge column and the "Done means delivered" rule; verify the page names the server as the one that decides delivery

## 2. Every open pull request is watched, and its review state recorded

- [ ] 2.1 Add `factory_runs.pr_state` and `pr_review` (migration, both schemas, repository mapping), written with the pull request's URL; verify with a `createTestDb` test that recording a pull request sets `pr_state = 'open'`
- [ ] 2.2 Add `stopped → merged`, `done → merged` and `on_hold → merged` to the run transition table and replace the pull-request half of `awaitsPullRequest` with the `pr_state` predicate (D3); verify with repository tests that a stopped run with an open pull request is listed and one with `pr_state = 'closed'` is not
- [ ] 2.3 Extend the parked reconcile to the outcomes table of D3 with compare-and-set writes; verify with watcher tests: a stopped run whose pull request merged becomes `merged`, one whose pull request closed stays `stopped` and is not read on the next tick, and a `failed` run still ends as before
- [ ] 2.4 Add "list reviews" to `@funny/core/github-app` and the pure `reviewStateOf` in the factory `github` module (D4); verify with unit tests for: latest review wins per reviewer, a later comment review keeps the earlier decision, a dismissed review is dropped, a non-writer and the factory's own review do not count
- [ ] 2.5 Read and store `pr_review` for runs in delivery in the same pass, writing only on change, and send it with the run view; show it on the run card as a `LabelBadge`; verify with a watcher test and a card test for "changes requested"
- [ ] 2.6 Count the watcher's GitHub requests per tick on the local factory before and after, and record the numbers in the change's design under Risks; verify the count for a factory with no open pull request is unchanged
- [ ] 2.7 Add the three transitions and the `pr_state` column to `docs/architecture/state-machines.md`; verify the run machine's table there matches the code's transition table

## 3. A lane's finish pull request: review state and comments

- [ ] 3.1 Add `factory_lanes.finish_review` (migration, schemas) and read it in `watchFinishedLanes` with `reviewStateOf`; verify with a test that a "request changes" review makes the lane's delivery stage `changes_requested` and a later approval makes it `open`, with comments turned off
- [ ] 3.2 Show the finish review state and the count of comments waiting in the lanes dock and on `LaneDeliveryCard`; verify with component tests
- [ ] 3.3 Make `factory_pr_comments` owned by a run or a lane (nullable `run_id`, new `lane_id`, check constraint, issue number on the record) and make the repository's reads take an owner (D5); verify the existing comment repository tests pass unchanged for a run owner and new ones pass for a lane owner, and that a row with both or neither owner is refused
- [ ] 3.4 Record comments on an active lane's open finish pull request in the comment sweep, under the same author rules and only with the setting on; verify with sweep tests: a writer's review is recorded once, a non-writer's and the factory's own are not, nothing is recorded with the setting off
- [ ] 3.5 Give the comment triage role a finish pull request target (checkout at the finish branch, source issue in its answer when the comment names one) through `role-runner`; verify with a role test of its validated answer and that `fitness:factory-modules` passes with no new exception
- [ ] 3.6 Add "create issue" to the factory `github` module and, for each requested change of a lane-owned comment, open the follow-up issue from a template with the factory's and the lane's labels, move the record to `addressing` with the issue number, reply on the pull request from a template, and record a `factory.*` activity; verify with engine tests: two changes open two issues, a question opens none, a retried tick finds the existing issue instead of opening a second, and the issue body never contains the comment's text
- [ ] 3.7 Enforce the limit of 10 follow-up issues per finish pull request per day from the stored records; verify with a test that the 11th change opens no issue and the lane shows a comment waiting
- [ ] 3.8 Verify on test-funny that an issue the App opens with the factory's and a lane's label is admitted to that lane like one a person opened; if the watcher skips App-authored issues, allow the factory's own follow-up marker and add a test for it
- [ ] 3.9 Rebuild the finish pull request from the watcher when the follow-up issues' runs have merged or the issues were closed and no lane run is in flight (D6), once per set, with one templated comment; verify with watcher tests: rebuilt once when the last run merges, not rebuilt while another lane run is in flight, two server processes rebuild once, a rebuild that needs a person shows `needs_person`
- [ ] 3.10 Document comments on a finish pull request in `openwiki/architecture/issue-factory.md` and the `factory-pr-comments` paragraph of `CLAUDE.md`, and add the lane-owned comment states to `docs/architecture/state-machines.md`; verify the docs say a merged run is never reopened by a finish comment

## 4. A comment that holds the merge turns auto-merge off

- [ ] 4.1 Add `disableAutoMerge` to `@funny/core/github-app` returning a `ResultAsync`; verify with a unit test of the GraphQL call and of "auto-merge was not enabled" answered as success
- [ ] 4.2 In the comment sweep, after recording a new comment for a run whose merge step armed auto-merge, turn it off and clear the mark; on failure keep the mark and set a warning on the run view (D7); verify with sweep tests: turned off once, retried on the next tick after a failure, not called when the factory did not arm it
- [ ] 4.3 Record a `factory.merged_with_comments` activity when the reconcile finds a pull request merged while the run has a comment not acted on; verify with a watcher test and that the comments are still dropped
- [ ] 4.4 Show the warning on the run card and in the run panel, with locale strings; verify with a component test

## 5. Comments on by default for a new factory

- [ ] 5.1 Set `pr_comments_since` to now when a factory row is first inserted and the request does not say otherwise (D9); verify with settings tests: a new factory has comments on from that moment, an existing factory saved again keeps its value, an explicit off is kept
- [ ] 5.2 Say in the enable dialog and the settings row that pull request comments are on and what they do, and update the row's entry in `settings-index.ts`; verify `fitness:settings-index` passes and a component test shows the switch on for a new factory

## 6. Integration checks

- [ ] 6.1 Run `bun run lint`, `bun run typecheck` and the affected server, shared and client test suites; verify all pass
- [ ] 6.2 On test-funny, run the no-lane path end to end: a flow without `merge` ends with its run in Awaiting merge, a "request changes" review shows on its card, a comment reopens the run, and a merge on GitHub moves it to Done
- [ ] 6.3 On test-funny, run the lane path end to end: two runs merge into a lane, "Finish lane" opens the pull request and the lane card shows it, a review with one requested change opens one follow-up issue, its run merges into the lane, the same pull request is updated, and merging it moves the card's runs to Done
- [ ] 6.4 On test-funny, arm auto-merge on a run's pull request, comment as a writer, and verify on GitHub that auto-merge is off before the checks finish
