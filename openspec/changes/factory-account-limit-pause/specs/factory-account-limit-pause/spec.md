## Purpose

How the issue factory behaves when the Claude account of its enabler hits its usage limit: it recognizes the limit, pauses its admissions and waits in place instead of failing runs, never lets a triage cut by the limit proceed without a contract, resumes by itself at the reset or on a member's request, and says on the board why it is paused and until when.

## ADDED Requirements

### Requirement: An agent that ends on the account usage limit is reported as an account limit

The runner SHALL report an agent turn that ends because the provider rejected it for the account's usage limit with `errorReason: 'account_limit'` in its result, together with the reset time and the limit window when the provider gave them. Any other provider error SHALL keep `errorReason: 'provider_error'`.

#### Scenario: Rejected rate limit with a reset time

- **WHEN** a Claude agent receives a rate-limit notice with status `rejected`, window `five_hour` and a reset time, and its turn then ends on the provider's limit message
- **THEN** the thread's stored result has `errorReason: 'account_limit'`, the reset time and the window `five_hour`, and the thread ends `failed` as before

#### Scenario: Limit message without a rate-limit notice

- **WHEN** the turn ends on a provider message saying the usage limit was hit but no rejected rate-limit notice arrived
- **THEN** the result has `errorReason: 'account_limit'` with no reset time

#### Scenario: Other provider errors are unchanged

- **WHEN** a turn ends on a provider error that is not the usage limit (an overloaded API, an invalid request)
- **THEN** the result has `errorReason: 'provider_error'` as before

### Requirement: A factory step cut by the account limit waits in place

A factory agent step or role thread whose thread ends on the account limit SHALL NOT fail its step or its run. The run SHALL stay in the state and step it was in, its worktree, branch and uncommitted work SHALL be left untouched, and the step SHALL wait until the account-limit pause lifts, then continue the same thread with a follow-up and wait for it as before. This SHALL hold after a server restart: a resumed run whose thread ended on the account limit waits again instead of failing.

#### Scenario: Implement cut by the limit

- **WHEN** the implementing thread of a run in `working` ends on the account limit
- **THEN** the run stays `working` at its implement step, nothing in its worktree is removed or reset, and it shows the reason "account usage limit" with the reset time

#### Scenario: The step continues after the pause lifts

- **WHEN** the account-limit pause of the enabler lifts while a run waits at its implement step
- **THEN** the implementing thread receives a follow-up to continue where it stopped, and the step goes on waiting for that thread like any other turn

#### Scenario: Server restart during the pause

- **WHEN** the server restarts while a run waits on the account limit
- **THEN** the run resumes waiting at the same step and is not marked failed

### Requirement: A triage cut by the account limit never proceeds without a contract

A triage whose thread ended on the account limit SHALL NOT store a triage decision and SHALL NOT let its run proceed. On a retry or resume, a stored triage decision `none` whose triage thread did not complete SHALL NOT count as settled: the run SHALL be triaged again.

#### Scenario: Triage cut by the limit

- **WHEN** the triage thread of a run ends on the account limit
- **THEN** no triage decision is stored, the run does not move to implement, and the triage continues after the pause lifts

#### Scenario: A `none` left by a failed triage is triaged again

- **WHEN** a run is retried whose stored triage decision is `none` and whose triage thread ended failed
- **THEN** the run is triaged again instead of proceeding without a contract

### Requirement: The account limit pauses the factory's admissions

The first account limit seen on a thread of a factory SHALL open an account-limit pause for the factory enabler's account, with the reset time when known. While it is open, no factory enabled by that account SHALL admit a run (no triage, no implement, no freed slot filled), each queued run SHALL wait with the reason "account usage limit" and the reset time, and the factory SHALL report it as its blocked reason. A later account limit with a later reset time SHALL extend the pause, never shorten it.

#### Scenario: Freed slots stay free

- **WHEN** four runs of a factory wait on the account limit and the factory has queued runs
- **THEN** no queued run is admitted until the pause lifts, and the queued runs show the reason "account usage limit until <time>"

#### Scenario: Every factory of the account

- **WHEN** the account limit is hit on a run of one factory and the same member enabled a second factory
- **THEN** the second factory admits no run either until the pause lifts

#### Scenario: One pause per account

- **WHEN** several threads of the account end on the limit, with reset times 14:40 and 14:40
- **THEN** there is one open pause for the account, until 14:40

### Requirement: The pause lifts by itself after a probe, or on a member's request

At the reset time plus a margin (or, without a reset time, after a fixed retry interval), the factory SHALL resume one waiting run as a probe. If the probe's thread runs for the probe window without ending on the account limit, the pause SHALL lift: every waiting run continues at its step, in queue order, and admissions reopen. If the probe ends on the account limit again, the pause SHALL stay open until the new reset time. A member with steer access on the factory's project SHALL be able to lift the pause at once (Resume now); the action SHALL be audited.

#### Scenario: Probe succeeds

- **WHEN** the reset time plus the margin has passed and the probe run's thread runs for the probe window without hitting the limit
- **THEN** the pause lifts, the other waiting runs continue at their steps, and the factory admits queued runs again

#### Scenario: Probe hits the limit again

- **WHEN** the probe run's thread ends on the account limit with a new reset time
- **THEN** the pause stays open until that new reset time and no other waiting run is resumed

#### Scenario: Resume now

- **WHEN** a member presses Resume now on the factory's pause banner
- **THEN** the pause lifts at once without a probe, the waiting runs continue and admissions reopen, and an audit record names the member

### Requirement: The board says the factory is paused and until when

While an account-limit pause is open, the factory board SHALL show a banner on the affected factory saying it is paused on the account usage limit and until when (or that the reset time is unknown), with a Resume now action for members who may lift it. A run waiting on the limit SHALL show that reason on its card and in its detail.

#### Scenario: Banner with the reset time

- **WHEN** the enabler's account is paused until 14:40
- **THEN** the factory board shows "Factory paused: account usage limit until 14:40" with Resume now

#### Scenario: The pause lifts

- **WHEN** the pause lifts
- **THEN** the banner disappears and the runs' reason is cleared
