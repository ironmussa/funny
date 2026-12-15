# Tasks

## 1. Runner: classify the account limit

- [x] 1.1 Record the last `rejected` rate-limit notice per thread (`resetsAt`, `rateLimitType`) in the agent state from `handleRateLimit`, cleared at the start of each turn and on thread cleanup; verify with a unit test of the handler that a `rejected` notice is recorded and an `allowed` one is not.
- [x] 1.2 Make `resultErrorFields` return `errorReason: 'account_limit'` and `accountLimit: { resetsAt?, window? }` when a provider error ends a turn after a recorded rejected notice, or when the error text matches the limit message; keep `provider_error` otherwise; add the optional field to `WSResultData` in `@funny/shared`; verify with `helpers` tests for the three cases (notice + message, message only, other provider error).
- [x] 1.3 Verify end to end in `agent-message-handler` tests that a turn receiving a rejected notice and then the synthetic limit message emits `agent:result` with `status: 'failed'`, `errorReason: 'account_limit'` and the reset time.

## 2. Server: the account-limit pause store

- [x] 2.1 Add the `factory_account_pauses` table (SQLite and Postgres schemas, migration) with `(user_id, provider)` key, `state`, `resets_at`, `limit_window`, `probe_run_id`, `probe_started_at`, `opened_at`, `updated_at`; verify the migration runs in the server test DB (`createTestDb`).
- [x] 2.2 Add the pause repository with the D3 transitions as one table, each write a compare-and-set on the stored state: `noteLimit` (open or extend, never shorten), `startProbe`, `probeHitLimit`, `probeLost`, `lift`, `active(userId, provider)`; verify with repository tests for every row of the table, including extend-not-shorten and a refused transition from the wrong state.
- [x] 2.3 Add `account-limit` to `FactoryWaitReason` (queued runs, `detail`: the reset) and the `account-limit` run reason (in-flight runs, `failure_reason`, with and without a reset time) to the vocabulary codec, with the board's wording; verify with the vocabulary tests and `fitness:factory-run-vocabulary`.

## 3. Server: wait through the limit

- [x] 3.1 Extend the thread waiter's stored-result read to `errorReason` and `accountLimit`; a failed thread with `account_limit` is not a finished wait: note the limit for the run's enabler (2.2), write the run's `account-limit` reason (D5), and nap until the pause lifts or the run is the probe; verify with waiter tests (failed + account_limit keeps waiting; failed + provider_error finishes as before).
- [x] 3.2 On wake, send the thread a follow-up asking it to continue where the account limit stopped it (owner's identity, the thread's own runner, the existing factory re-send path), clear the wait reason and keep waiting; verify with a waiter test that the follow-up is sent once per lift and the step then completes normally.
- [x] 3.3 Verify restart safety: a resumed run whose step thread already ended on `account_limit` waits again instead of failing. Covered by a fresh waiter on the stored thread and its stored `agent:result` (`factory-thread-waits-account-limit.test.ts`, "the stored account limit"): the wait keeps nothing across looks that a restart would lose. The journal replay tests stub `waitThread`, so a flow-level replay test would not reach this path.
- [x] 3.4 Triage: `resultOf` never degrades an `ended` answer caused by the account limit (stops without storing a decision); `replay` of a stored `none` whose triage thread did not end `completed` clears it and triages again; verify with triage tests for both, including the existing degrade cases unchanged.

## 4. Server: pause admissions and lift the pause

- [x] 4.1 In the watcher tick, read the enabler's open pause: report the account-limit blocked reason, skip `queueDueTriggers` and admissions, and give queued runs the `account-limit` wait reason; verify with watcher/admission tests that no run is admitted while the pause is open, for two factories of the same enabler.
- [x] 4.2 Advance the machine in the tick: past reset + margin (or the fixed interval without a reset), pick the oldest waiting run of the factory as the probe and wake it (with no run waiting, the pause expires); a probe whose run left its wait, or that ran past its timeout, goes back to `paused`. The probe passing (its continued turn ran the probe window or finished) and hitting the limit again are decided in the run's wait, which is the only place that sees its thread (group 3). Verify with tests using an injected clock for each path.
- [x] 4.3 Add the `factory.resumeAccountLimit` procedure (`projectProcedure('steer')`), lifting the pause and waking the runs, with the `factory.account_limit_resumed` audit record; carry the open pause in the factory settings view; verify with tRPC tests (steer member lifts; a viewer gets 403; audit written).
- [x] 4.4 Log every pause transition (`namespace: 'factory'`) and count them as a metric (`factory.account_limit` with the transition); verify the log lines in the transition tests.

## 5. Client: show the pause

- [ ] 5.1 Show a banner on the factory board while the pause is open ("Factory paused: account usage limit until 14:40", or "reset time unknown") with a Resume now button for members who may steer (`data-testid` on the button), next to the incident banners; verify with a component test and a story for both wordings.
- [ ] 5.2 Verify the run card and run detail show the `account-limit` reason through the server's wording (component test with a seeded run).

## 6. Docs and integration

- [ ] 6.1 Document the pause in `openwiki/architecture/issue-factory.md` and the factory section of `CLAUDE.md` (classification on the runner, wait in the thread waiter, per-account pause, probe and Resume now); verify the docs name the table and the procedure.
- [ ] 6.2 Run `bun run lint`, `bun run typecheck` and the server, runtime and client suites touched; all pass.
- [ ] 6.3 E2E on the local funny: simulate the limit on a factory run (a test hook or a runner build that emits a rejected notice and the limit message) and check that the run waits in place with its worktree intact, no run is admitted, the banner shows, Resume now continues the run, and a triage cut by the limit does not proceed.
