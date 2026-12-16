# Proposal

## Why

When the Claude account of a factory's enabler hits its usage limit ("You've hit your 5-hour limit · resets 2:40pm"), the factory treats it as an ordinary agent failure (issue #659, seen on 2026-12-15 on braindog): the interrupted runs end `failed` with nothing saying why, a triage cut by the limit lets its run go on to implement without a contract (and the stored `decision: 'none'` is never triaged again), each run needs a manual retry that refuses while the worktree holds the partial work, and the factory fills the freed slots with new runs that hit the same limit.

## What Changes

- The runner classifies an agent that ends on a rejected account rate limit as an **account limit** (`errorReason: 'account_limit'`, with `resetsAt` and the limit window when the provider gave them) instead of a plain `provider_error`, in the `agent:result` the server already stores.
- A factory agent step (implement, address, fix) or role thread (triage, spec, review, sentinel, …) whose thread ends on the account limit **does not fail**: the step waits, its run stays in the state and step it was in, and its worktree, branch and uncommitted work are left as they are. When the limit lifts, the step continues the same thread with a follow-up and goes on.
- The first account limit seen opens an **account-limit pause** for the enabler's account: while it is open, no factory of that enabler admits a run (no triage, no implement, freed slots stay free), and queued runs wait with the reason "account usage limit".
- The pause **lifts by itself**: at `resetsAt` (plus a margin; a fixed retry interval when the provider gave no reset time) one waiting run is resumed as a probe; if it runs past the probe window without hitting the limit, every waiting run resumes and admissions reopen; if it hits the limit again, the pause is extended to the new reset time. A member can lift it at once ("Resume now"), e.g. after raising the limit.
- **A triage cut by the limit is not a triage**: it never proceeds without a contract. And on retry a stored `decision: 'none'` whose triage thread did not complete is triaged again instead of counting as settled.
- The board shows a banner on the factory: "Factory paused: account usage limit until 14:40", with **Resume now**; runs waiting on it show the reason.

## Capabilities

### New Capabilities

- `factory-account-limit-pause`: how the issue factory recognizes the enabler's account usage limit, pauses admissions and waits in place instead of failing runs, keeps triage from proceeding without a contract, resumes by itself at the reset (with a probe) or on a member's request, and shows the pause on the board.

### Modified Capabilities

## Impact

- **Runtime** (`packages/runtime`): `agent-message-handler.ts` (`handleRateLimit`, `handleResult`) and `agent-message-handler/helpers.ts` (`resultErrorFields`): the `account_limit` classification on `agent:result`; `packages/shared` WS types.
- **Server factory** (`packages/server/src/services/factory/`): `engine/factory-thread-waits.ts` (wait through an account limit, resume with a follow-up), a new account-limit pause store and state machine, the watcher tick (`engine/factory-watcher.ts`: block admissions, report the reason, run the probe), admission wait reason, `roles/factory-triage.ts` (no degrade on the limit; a non-completed `none` is not settled), the `factory` tRPC procedures (pause in the settings view, Resume now).
- **Database**: one new table (migration) for the per-account pause.
- **Shared contracts**: `FactoryWaitReason` gains `account-limit`; the factory view carries the open pause.
- **Client**: factory board banner (`FactoryHealthHeader`) with Resume now; the run reason wording.
- Not in scope: stopping before the limit from plan utilization (`account-usage.ts`, issue item 5), limits of other providers (Codex), pausing a run in place by hand (#624).
