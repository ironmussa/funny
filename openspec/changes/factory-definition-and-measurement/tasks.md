# Tasks

Each group ships on its own, in this order. Work in a worktree and push from it.

## 1. Outcome breakdown

- [x] 1.1 Record the resolved provider, model and effort of each role thread (triage, review) on the run beside `roleThreads`, and the server build version on a run that uses a built-in flow (migration in both dialects, `runs` module); verify with a store test that a started review writes them and that an old row reads as "not recorded"
- [x] 1.2 Add the `factory-outcomes` contract in `@funny/shared/contracts` (window, group key, figures per group); verify it type-checks from the client and the server
- [x] 1.3 Create the `outcomes` module with a pure `summarizeOutcomes(runs, timings, window)` that groups by step, provider, model and flow version and attributes run-level figures to the implementing step (design D1); verify with unit tests for two models, two flow commits, an empty window and unrecorded role agents
- [x] 1.4 Add the module's reader over `factory_runs` and the step journal for one factory and window, add `outcomes` to `MODULES`; verify `bun run lint` passes `fitness:factory-modules`
- [x] 1.5 Add the `factory.outcomes` tRPC procedure with `projectProcedure('view')`, answering only the caller's own factory; verify with port tests for a member, a user without a role (404) and a filtered run list giving the same figures
- [x] 1.6 Add `data/factory/` query and hook, and a breakdown table in the factory view's analytics layout with a window selector (shadcn components, `data-testid`s, theme and font-size rules); verify with a component test and a story for two models and for the empty window
- [x] 1.7 Document the breakdown in `openwiki/architecture/issue-factory.md`; verify the section names the procedure, the group key and the attribution rule

## 2. Factory definition file

- [x] 2.1 Add the `factory-definition` contract: a strict zod schema of the allowed keys, `x-` keys ignored, member-only keys refused; verify with schema tests for a valid file, an unknown key, an `x-` key and `enabled: true`
- [x] 2.2 Add `factory_settings.overridden_fields` with a migration that fills it from values differing from the column defaults (both dialects); verify with a migration test that a row with a non-default `max_concurrent` lists it and a default row lists nothing
- [x] 2.3 Create the `definition` module with the pure `resolveFactorySettings(row, definition)` returning each effective value and its source; verify with a table test of member, repository and default for every key
- [x] 2.4 Read `.funny/factory.yaml` with the flow at the same default-branch commit (the `flow` module's repository reads) and record the commit on the run; verify with a test that a file on a non-default branch is not read and that a run stores the commit
- [x] 2.5 Route every effective-settings read in `settings` and `engine` through `resolveFactorySettings`; verify with a test that `max_concurrent` from the file admits that many runs and that a member's value wins
- [x] 2.6 Block admission while the file is invalid (`blocked_reason` with the errors) and keep started runs on their recorded settings; verify with watcher tests for an unknown key and for a run in flight when the file breaks
- [x] 2.7 Record the member's field in `overridden_fields` on save, and add a "use the repository's value" action that removes it; verify with port tests for save, drop and the next admitted run
- [x] 2.8 Show the source of each value and the drop action in the factory settings screen, with the file's errors; add the entries to `settings-index.ts`; verify with a component test and `fitness:settings-index`
- [x] 2.9 Write `docs/guides/factory-definition.md` (keys, precedence, what the file may never hold) and update `CLAUDE.md` and the openwiki page; verify the guide's example file passes the schema test

## 3. Stage environment

- [x] 3.1 Spike: run the implement prompt on a writable Claude start under the SDK sandbox with a host allow-list, in both sandbox modes of `detectReadOnlySandboxMode`, through install, test, commit, push and opening the pull request; deliver a short written result in the change folder, and stop the network tasks (3.5 to 3.8) if it fails
- [x] 3.2 Add `stages.<step>.secrets` and `stages.<step>.network.allow` to the definition schema, refusing them on read-only stages; verify with schema tests including `stages.review.secrets`
- [x] 3.3 Apply the secret allow-list in `resolveThreadSecrets` from the run's current step, after the personal override and the sandbox rule; verify with tests for a list, an empty list, no key, and a fix step on the same thread with a different list
- [x] 3.4 Warn in the settings screen about a listed name no secret has; verify with a component test
- [x] 3.5 Add a network policy to the agent start options in `@funny/core/agents` for a writable Claude thread (allowed domains, strict allow-list, checkout writable) and map an empty list to `network_access: false` for Codex; verify with unit tests of the generated sandbox settings
- [x] 3.6 Carry the policy from the run's step through the launch plan (`agent-startup/launch-plan.ts`) and have the runner report the capability; verify with the launch plan's table test and a test that the server sends no policy to a runner without the capability
- [x] 3.7 Refuse the step when the provider or runner cannot enforce the policy, with a reason in the run vocabulary; verify with tests for Codex with a non-empty list, another provider, and an old runner, each ending as waiting for a person and none starting an agent
- [ ] 3.8 Show a refused connection on the run with the host's name; verify with a test of the sandbox denial path
- [x] 3.9 Document stage environment in the definition guide and the openwiki page, including which providers enforce what; verify the guide's examples pass the schema test

## 4. Declared gates

- [ ] 4.1 Add `factory_gate_answers` (both dialects) and the `gates` module with its state machine (`open → approved | rejected | timed_out`) written by compare-and-set; add it to `MODULES` and to `docs/architecture/state-machines.md`; verify with store tests including two concurrent answers
- [ ] 4.2 Extend flow validation: an `approval` step's `when` must be a known condition and the step must come before `merge`; verify with validation tests for a free-text condition and a gate after merge
- [ ] 4.3 Implement the `approval` action in the factory action provider through a step capability: open the gate, park the run, resume on an answer, skip when the condition is false; verify with flow-run tests for open, skip and resume after a server restart
- [ ] 4.4 Add the `gate` reason and its controls to `@funny/shared/contracts/factory-run-vocabulary`; verify `fitness:factory-run-vocabulary` and the vocabulary's table tests
- [ ] 4.5 Add `factory.answerGate` (tRPC, `steer`, browser session only) taking the expected head commit; verify with port tests for approve, reject, a moved head, and a second answer
- [ ] 4.6 Expose the answer and comment as the step's output for later conditions, pass a rejection's comment to the next agent step as the member's restated request, and end the run as needing a person when nothing is conditioned on a rejection; verify with flow-run tests for both routes
- [ ] 4.7 Close a gate at its `timeout_ms` and list the run as needing a person; verify with a test using a fake clock
- [ ] 4.8 Show open gates through `funny_factory_run` with no answering control; verify with the agent tools' tests
- [ ] 4.9 Add the gate card to the board and the run detail (message, commit, approve, reject with comment), counted in "needs a person"; verify with a component test and a story
- [ ] 4.10 Document gates in the openwiki page and the flow authoring notes, with an example step; verify the example passes flow validation in a test

## 5. Scorers

- [ ] 5.1 Add the `factory-scorers` contract (frontmatter schema, label rules, stored score) and a parser for `scorer.md`; verify with tests for a valid file, labels that cannot fail, an empty rubric and duplicate names
- [ ] 5.2 Add `factory_scores` (both dialects) and the `scorers` module store with a compare-and-set claim per (run, scorer); add the module to `MODULES` with no import from `landing`, `admission` or `engine` to its store; verify with a test that two claims start one
- [ ] 5.3 Read scorers from the default branch and list them, valid or not, in the factory's settings; verify with a test over a fake repository read
- [ ] 5.4 Add the `scorer` stage to `resolveStageAgent` and a read-only role through `role-runner` with the rubric, issue text, diff and verdicts as `roleInputs`, accepting only a declared label; verify with `role-runner` tests for a valid answer and an undeclared label
- [ ] 5.5 Add the sweep after a run merges: target match, deterministic sampling from run id and scorer name, the daily cap setting; verify with tests for rate 0, rate 100, the same decision across a restart, and the cap
- [ ] 5.6 Add scorer columns to the outcome breakdown (scored runs and share passing per group); verify with `summarizeOutcomes` tests and a component test
- [ ] 5.7 Add a test that a failing score changes nothing on the run, and confirm `fitness:factory-modules` rejects an import of the scorers store from `landing`
- [ ] 5.8 Write `docs/guides/factory-scorers.md` with a sample rubric, and update the openwiki page and `CLAUDE.md`; verify the sample passes the parser test

## 6. Webhook intake and declared labels

- [ ] 6.1 Add a webhook secret to the GitHub App: generated in the manifest flow with `hook_attributes` and the four events, stored encrypted, `GITHUB_APP_WEBHOOK_SECRET` winning; show "webhooks off" for an App without one; verify with the App settings tests
- [ ] 6.2 Create the `intake` module: constant-time signature check over the raw body, `factory_webhook_deliveries` with a unique delivery id and weekly cleanup; add it to `MODULES`; verify with tests for a valid signature, a wrong one, a missing one and a repeated id
- [ ] 6.3 Mount `POST /api/webhooks/github` before the session middleware with a per-address rate limit and an audit record for refusals; verify with route tests for 200, 401 and the no-secret case
- [ ] 6.4 Mark the named repository's factories as due and run their tick at once, coalesced per repository per second, taking no other fact from the body; verify with watcher tests for a burst of twenty deliveries and for a body naming an unlabelled issue
- [ ] 6.5 Poll every five minutes a repository that delivered in the last ten minutes and every minute otherwise; verify with a fake-clock test of both intervals
- [ ] 6.6 Add `intake` entries (label and flow) to the definition schema and to admission: first matching entry in file order, duplicate labels invalid, each entry's flow validated before enabling; verify with admission tests for two labels, an issue with both, and an entry whose flow is not ready
- [ ] 6.7 Document webhook setup (events, secret, rotation) in the GitHub App guide and intake entries in the definition guide; verify the documented manifest fields match the code in a test

## 7. Benchmarks

- [ ] 7.1 Add the `factory-benchmarks` contract (suite schema, trial states, results) and parser; verify with tests for a valid suite, a short SHA and a duplicate configuration name
- [ ] 7.2 Add `factory_benchmark_runs` and `factory_benchmark_trials` (both dialects) and the `benchmarks` module with the trial state machine (`queued → running → proved | failed | cancelled`) by compare-and-set; add it to `MODULES` and to the state machines doc; verify with store tests
- [ ] 7.3 Add `factory.benchmarks` procedures: list suites, start (`manage`, trial count shown, limit enforced), cancel, results; verify with port tests for the limit, a steer-only member and a cancel
- [ ] 7.4 Build a trial's workspace as a fresh clone limited to the base commit and its ancestors, and its issue text as the body plus comments from before the original run started; verify with a git test that no later commit is reachable and a test that a later comment is dropped
- [ ] 7.5 Run a trial: reuse the original run's triage contract when it exists, run the implementing steps with the configuration's agents, push the trial branch, run the regression proof, delete the branch on every ending; verify with a flow test that no pull request call is made and the branch delete runs on success, failure and cancel
- [ ] 7.6 Count trials toward the factory's concurrency limit and admit queued issues first (`admission` module); verify with admission tests
- [ ] 7.7 Score every finished trial with the active scorers, ignoring sampling, and mark a trial that ran without an enforced network policy; verify with a test over a suite with and without scorers
- [ ] 7.8 Add the suites list, start dialog, progress and results screens to the factory view (counts beside every share, a note under five trials), and confirm the board and run list show no trial; verify with component tests and stories
- [ ] 7.9 Write `docs/guides/factory-benchmarks.md` with a sample suite and update the openwiki page; verify the sample passes the parser test

## 8. Integration checks

- [ ] 8.1 Run `bun run lint` and `bun run typecheck` on the finished branch; verify both pass
- [ ] 8.2 On the test repository, add a `factory.yaml`, a gate and a scorer, send one issue through the factory, and confirm the breakdown shows the run with its score and the gate's answer in the run history
- [ ] 8.3 Deliver a signed test webhook to a deployed server and confirm the factory's read happens within seconds and a replay is ignored
- [ ] 8.4 Run a two-task, two-configuration suite on the test repository and confirm no pull request was opened and no trial branch remains
