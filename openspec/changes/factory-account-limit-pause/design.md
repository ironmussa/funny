# Design

## Context

See proposal.md for the incident. The facts the design builds on:

- **The runner already sees the limit, and drops it.** `handleRateLimit` (`runtime/src/services/agent-message-handler.ts`) receives the SDK's rate-limit info (`status: 'allowed' | 'allowed_warning' | 'rejected'`, `resetsAt`, `rateLimitType`), only logs it and emits `agent:rate_limit`, which nothing consumes and the server does not store. The limit message itself arrives as a synthetic assistant message, becomes a `ProviderError` tool call, and `resultErrorFields` (`agent-message-handler/helpers.ts`) turns it into `errorReason: 'provider_error'` on `agent:result`. `errorReason` is a plain string; the thread row has no error column.
- **The server only sees `failed` plus a text.** `agent:result` is a TERMINAL event, stored in `thread_events` with its whole payload. The factory's thread waiter (`engine/factory-thread-waits.ts`) reads the thread's status and, for a failed thread, the newest `agent:result`'s `error` (`AGENT_ERROR_SCHEMA = { error }`); `errorReason` is never read. `outcomeResult` turns that into a failed step; the run ends `failed` (before a PR) or `waiting_human` (after).
- **There is a model for "wait, don't fail".** The same waiter already waits through an `interrupted` thread and asks the factory to resume it after a grace period, with a crash-loop limit.
- **Triage degrades a failed thread.** `resultOf` (`roles/factory-triage.ts`) maps an `ended` role answer to `degrade()`, which stores `{decision: 'none', threadId}` and proceeds; on a retry, a stored `none` is replayed as settled.
- **Admissions already pause for a red base.** The watcher tick computes a reason, writes it with `reportBlocked` (`factory_settings.blocked_reason`), skips `queueDueTriggers` and gives admission a wait reason (`base-incident`) per queued run. Runs in flight are not touched. The pause is per repository and base branch (`factory_incidents`), not per account.
- **Who runs the agents.** Every agent thread of a factory runs on its enabler's runner with that member's provider login, so the limit belongs to the enabler's account, shared by every factory that member enabled.
- **There is no `paused` run state** (#624 proposes one for a pause by hand; not implemented).

## Goals / Non-Goals

**Goals:**

- One classification of the account limit, made on the runner where the provider says it, carried in the result the server already stores.
- A run cut by the limit keeps its state, step, thread, worktree and branch, and continues the same thread when the limit lifts: no manual retry, no lost partial work.
- No run admitted while the limit lasts, for every factory of the account.
- Resume without a person, and a person can resume early.

**Non-Goals:**

- Stopping before the limit from plan utilization (issue item 5): the runner reads usage only inside a live SDK query; it needs its own channel to the server. A follow-up.
- Other providers' limits (Codex, Gemini): the classification is Claude's rate-limit notice and limit message. The pause model is provider-agnostic, keyed by provider.
- A `paused` run state or pausing a run by hand (#624).
- Non-factory threads: they keep ending `failed` with the error card; they only gain the `account_limit` reason.

## Decisions

### D1. Classify on the runner; carry it in `agent:result`

`handleRateLimit` records, per thread, the last `rejected` notice (`resetsAt`, `rateLimitType`) in the agent state, next to `providerErrorPending`. When `handleResult` resolves a provider error, `resultErrorFields` returns `errorReason: 'account_limit'` with `accountLimit: { resetsAt?, window? }` if a rejected notice was recorded for the thread in this turn, or if the error text matches the provider's limit message (`/hit your .*limit/i`, without a reset time). The thread still ends `failed`: its own UI is unchanged.

_Why on the runner_: it is the only process that sees the rate-limit notice, and the stored `agent:result` already reaches the server. _Rejected alternative_: parsing "resets 2:40pm" on the server: no date, no time zone, and English-only.

### D2. Wait in the thread waiter, not in each step

`factory-thread-waits.ts` reads `errorReason` and `accountLimit` from the stored `agent:result` (extending `AGENT_ERROR_SCHEMA`). A failed thread whose result is `account_limit` is not a finished wait: the waiter

1. opens or extends the enabler's account-limit pause (D3),
2. writes the run's wait reason `{ kind: 'account-limit', resetsAt }` (D5),
3. naps until the pause lifts or the run is chosen as the probe (woken by the watcher, like `signalThreadTerminal`),
4. sends the thread a follow-up asking it to continue where it stopped (signed as the owner on the thread's own runner, the way the factory already re-sends after a lost session), clears the run's wait reason, and goes back to waiting on the thread.

Because every factory agent step and every role thread (triage, spec, review, sentinel, comment triage, lane finish) waits through this waiter, one change covers all of them, and the run never leaves its state or step. After a restart, `resumeRuns` replays the run; its step's wait finds the same failed thread with `account_limit` and waits again, so the behavior is restart-safe without new run states.

_Rejected alternative_: a new `paused` run state (the issue's suggestion, and #624). It frees the flow but needs a new state in the vocabulary, transitions, board columns, resume logic per step, and reopen paths, and it overlaps #624's manual pause. Waiting inside the step keeps all of that unchanged; a waiting run keeps its slot, which costs nothing while admissions are paused anyway.

### D3. One pause per account, a small state machine

A new table `factory_account_pauses`: `(user_id, provider)` primary key, `state` (`paused` | `probing`), `resets_at` (nullable), `limit_window`, `probe_run_id`, `probe_started_at`, `opened_at`, `updated_at`. A lifted pause is deleted. Writes are compare-and-set on the stored state (`docs/architecture/state-machines.md`):

| From                 | Event                                       | To                                           |
| -------------------- | ------------------------------------------- | -------------------------------------------- |
| (none)               | limit seen                                  | `paused` (reset time)                        |
| `paused`             | limit seen, later reset                     | `paused` (later reset)                       |
| `paused`             | reset + margin passed, a waiting run exists | `probing` (probe run, now)                   |
| `probing`            | probe hit the limit                         | `paused` (new reset)                         |
| `probing`            | probe ran the probe window                  | lifted (row deleted)                         |
| `probing`            | probe run left the wait (stopped, ended)    | `paused` (same reset, probe again next tick) |
| `paused` / `probing` | Resume now                                  | lifted                                       |

Margin: 2 minutes after `resetsAt`. Without a reset time: probe 30 minutes after the last limit seen. Probe window: 90 seconds of the probe thread `running` without ending on the limit (a rejected turn ends within seconds; a turn past that window was accepted).

_Why per account, not per factory_: the limit is the member's login, shared by all their factories; a per-factory pause would let another factory of the same member fill its slots and hit the limit again.

### D4. The watcher drives the pause

Each tick of a factory (`engine/factory-watcher.ts`), before admissions: read the enabler's pause; if open, `reportBlocked` with the account-limit reason and skip `queueDueTriggers` and admissions (the precedent of an incident). The same tick advances the machine: `paused` with the reset passed → pick the oldest waiting run of the account (queue order) as the probe, set `probing`, wake that run's wait; `probing` past the probe window with the probe thread still running → lift, wake every waiting run of the account. Waiting runs resume in queue order through the existing slot of each run (they hold their slots).

The factory keeps ticking while a pause is open (`hasWork` already holds for in-flight runs), so a lift needs no external trigger.

### D5. The run says why it waits

Two fields, as the factory already has for its other waits:

- **A run in flight** (its step's thread cut by the limit) shows the reason `account-limit` in its `failure_reason`, as the `runner-interrupted` wait does: the text `account usage limit`, followed by ` until <ISO 8601>` when the reset time is known (`ACCOUNT_LIMIT_WAIT`, `accountLimitReason` in `@funny/shared/contracts/factory-run-vocabulary`). It is not an outcome: the run keeps its state and step, it is not delivery, and the waiter clears it when the thread runs again. It is written with a compare-and-set beside `noteRunnerWait` (only on a run in flight with no other reason).
- **A queued run** gets the admission wait reason `{ kind: 'account-limit', detail: <reset ISO> }` (`FactoryWaitReason`), as `base-incident` is.

`decodeFactoryRunReason` reads the stored text once on the server; the board words both ("Account usage limit until 14:40"; "Account usage limit, reset time unknown") in the member's locale and time zone, and the `funny_factory_*` tools read the same decoded reason.

_Changed from the first draft_: the draft put the in-flight wait in `wait_reason`, which only queued runs carry and only admission writes; the board shows an in-flight run's wait from its reason (`runner-interrupted`).

### D6. Triage: no degrade on the limit, and a failed `none` is not settled

With D2 a triage thread cut by the limit never returns `ended`, so `degrade()` is not reached. As a second line, `resultOf` treats an `ended` answer whose reason is the account limit as a stop (no decision stored, the step fails without proceeding) rather than a degrade. Separately, `replay` of a stored `none` checks its `threadId`: if that triage thread did not end `completed`, the stored decision is cleared and triage runs again. That fixes the runs already left with such a `none` (#130).

### D7. Resume now

A `factory.resumeAccountLimit` tRPC procedure (`projectProcedure('steer')` on a factory of the account) deletes the pause and wakes the waiting runs; the audit record `factory.account_limit_resumed` names the member. The settings view of the factory carries the open pause (state, reset time, window) so the board can show the banner. The banner lives with the incident banners (`FactoryHealthHeader`).

## Risks / Trade-offs

- [A waiting run holds its slot] → admissions are paused anyway during the pause; after the lift the waiting runs continue first, which is the intended order.
- [The provider changes the limit message or stops sending the rejected notice] → classification falls back to `provider_error`, i.e. today's behavior; the text match and the notice are independent paths, and a test fixes each.
- [A `rejected` notice that is not a hard stop (overage available)] → only a turn that actually ended on the provider error is classified; a notice alone never pauses anything.
- [The probe's follow-up is accepted but the limit hits a few minutes later] → that thread ends on the limit again and reopens the pause with the new reset: bounded, one turn of waste.
- [Continuing a thread with a follow-up instead of replaying the step] → the agent keeps its session and partial work; the follow-up text says the account limit interrupted it, so the agent checks its working tree before going on.
- [Two server processes tick the same factory] → every pause transition is a compare-and-set, and the probe is chosen in the `paused → probing` write, so only one process picks it.

## Migration Plan

One additive migration (new table). No backfill: pauses start empty. The runner change is additive on `agent:result` (a new `errorReason` value plus an optional field); an older server ignores it (today's behavior), and a newer server with an older runner sees `provider_error` (today's behavior). Deploy order does not matter; deploy both to get the feature. Rollback: revert; an open pause row is ignored by older code.
