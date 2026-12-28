# Proposal

## Why

A member's approval is what slows this repository's factory most. In the 12 runs that waited longest for one, about 55 of 62 hours were waiting. The approval also seems to change little: all 24 high-risk holds recorded here ended merged. But most of the changes held were worth a look. Of 51 runs classified in December 2026, 28 were `high`, and a reading of their reasons and files found:

| Reading                                         | Runs |
| ----------------------------------------------- | ---- |
| Real risk (permissions, data loss, merge rules) | 15   |
| A failure would be visible or easy to undo      | 10   |
| Not risky                                       | 3    |

The class does carry a signal: the reviewer failed 5 of the 28 `high` changes at least once, and 1 of the 23 `low` ones. So the answer is not to merge everything (`auto_merge: all`), but to have something other than a person check the changes in the middle. Merging does not deploy here, which leaves time to undo a mistake.

These counts come from one repository and one reader, who read the whole diff of only some runs. They justify building and measuring this, not turning it on.

## What Changes

- **Three tiers.** A `high` change becomes `medium` or `critical`. The server decides the tier from the diff, never an agent.
  - `low` merges alone, as today.
  - `medium` goes to a second, independent reviewer.
  - `critical` always needs a member: permissions and user isolation, migrations that are not plainly additive, CI, and the factory's own rules.
- **A risk reviewer for `medium`.** It gets the named risks, not the first review. For each risk it must show a test or code that covers it. A risk not covered goes back to the implementer. A member decides when the same risk is still not covered after a fix, or when the reviewer cannot tell.
- **Off, observe, enforce.** The switch belongs to each member and starts `off`. With `observe`, the risk reviewer answers and the member still approves. `enforce` is refused until a backtest passed.
- **A backtest.** It replays past runs and seeded defects. The seeds matter, because no past hold ended in a rejection to learn from.
- **A tier that fails loses its autonomy.** Two reverted merges in 30 days send that tier back to member approval until a member restores it.
- **Reverts can merge by themselves.** When the sentinel names the merge that broke the base branch, its revert may merge once its checks pass. This is a separate switch, off by default.
- **The policy is read from the default branch.** `.funny/factory.yaml` can add critical paths and never remove a built-in one, so a pull request cannot loosen the rules it is judged by.

Later, in its own change: hidden behaviour scenarios that the implementer never sees (design D11).

Not included: deploying, changing what makes a change `high`, and agents approving `critical` changes.

## Capabilities

### New Capabilities

- `factory-risk-tiers`: the tiers and their policy, the risk reviewer, the modes, the backtest, the suspension of a tier and the automatic merge of a revert.

### Modified Capabilities

- `issue-factory`: `merge` and batches follow the tier's rule; a sixth, read-only role; a revert may merge automatically.
- `factory-gate-outcomes`: risk reviews are recorded.
- `factory-merge-durability`: reverted merges can suspend a tier. The result still never changes the run it is about.

## Impact

- **Depends on** `factory-flaky-base-recheck`, which keeps a flaky test from causing a revert; this change edits its version of the incident requirement, so that one is archived first. It does not wait for `factory-acceptance-evidence`: the two change no common requirement. They share two pieces, the check that cited evidence exists (its task 4.3) and writing `shadow` records (part of its 4.5). Whichever change gets there first builds them, and the other uses them.
- **Server:** factory modules `test-guard` (tier), `roles` (risk reviewer, revert), `landing` (merge gate), `engine`, `settings`, `definition`, `durability`, and a new `backtest` module.
- **Shared and database:** the risk class gains a tier. New stored risk reviews, tier states and backtests, in both dialects.
- **Runner:** one new job that prepares a seeded case in a throwaway checkout. Backtests need a runner deploy; the rest needs only the server.
- **API and client:** settings, the run detail, the board's wait text and a backtest screen. No agent tool changes a mode, restores a tier or approves.
- **Cost:** one more read-only agent per `medium` change. A backtest costs about one review per case, and a member confirms the number first.
