# Proposal

## Why

The regression proof asks one question of every change: do its tests fail on the base commit? Two kinds of change cannot answer it.

- **A change to tests only.** The proof copies the changed tests onto the base, so the base becomes the head and the tests pass there. No test the agent writes can pass the proof. Issue #736 (a flaky test) ended this way: a correct pull request (#744), three proofs, a run waiting for a person and a merge by hand.
- **A cleanup.** Removing an unused export changes nothing a test can see. The agents of #727 and #729 passed the proof by adding tests that only assert that a name is gone (`removed-exports.test.ts`, `unused-type-exports.test.ts`). Those tests protect nothing and now have to be maintained.

This will happen more often: most of the repository's automations report test debt and dead or duplicated code.

The labels `docs` and `chore` do not solve it. They only allow a proof that was `skipped` because no test file changed, the implementer is still asked for a regression test, and nothing compares the label with the change.

## What Changes

- **Triage names the kind of change** in the run's contract: `behavior` (the default), `tests` or `cleanup`. The implementer never names it.
- **The server checks the kind against the pull request's files** on every commit. A kind that does not hold is refused, and the change is proved as `behavior`, as today.
- **Each kind has its own proof:**

  | Kind       | What the pull request may hold                   | Proof                                                    |
  | ---------- | ------------------------------------------------ | -------------------------------------------------------- |
  | `behavior` | anything                                         | today's: the tests fail on the base and pass on the head |
  | `tests`    | only test files, with no test removed or skipped | the changed tests pass five times on the head            |
  | `cleanup`  | no weakened test, no new suppression             | no new test needed; changed tests pass twice on the head |

- **A proof that cannot pass is not retried.** A `behavior` change that only touches tests stops at once for a person, with the reason.
- **A member can correct the kind** of a run from the board. No agent can.
- **A flow opts in** with `change_kinds` on its `regression_proof` step. Without it nothing changes. This repository's flow turns on both.

CI, the review and the risk class apply to every kind as they do today.

Not included: any change to the risk rules or to `lintCleanup`, dependency updates (they can change behavior), and proving that a flaky test is fixed (see the design, Risks).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `issue-factory`: the contract names the kind of change, the server checks it, the proof depends on it, and an impossible proof is not sent back to the implementer.

## Impact

- **Shared contracts:** `changeKind` in the factory contract; `kind` in the stored proof; a run column for the member's correction; a reason in the run vocabulary.
- **Server:** triage and review prompts, a check in `test-guard`, the proof step, one tRPC mutation. One migration in both dialects.
- **Runner:** the proof takes a `mode`. An older runner ignores it and runs today's proof, which refuses the change: safe, but the runner must be updated to benefit.
- **Workflows:** `change_kinds` in the step's schema, and the implement prompt (the built-in one and this repository's copy).
- **Client:** the kind in the run detail and the action to correct it.
