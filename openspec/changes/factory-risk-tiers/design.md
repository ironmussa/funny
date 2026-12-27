# Design

## Context

See proposal.md for the motivation. What shapes the approach:

- `classifyRisk` (`test-guard/factory-risk.ts`) answers `low` or `high` with reasons and stable keys, from the diff, the factory's settings and the contract's `riskHints`. No agent result lowers it.
- `riskCheck` in `landing/factory-merge-gate.ts` is asked by a single merge and by a batch. `high` without an approval of that commit holds the run.
- A review, a proof and an approval belong to one commit, and carry to a new head that only merges the base in.
- Read-only roles run on Claude or Codex only, through `role-runner`, with the agent `resolveStageAgent` picks. A stage is refused, never moved to another provider.
- Merge durability already finds reverts within 14 days. The sentinel already opens a revert pull request, which nobody merges.
- `.funny/factory.yaml` is read from the default branch. A member's own setting wins over it.

## Goals / Non-Goals

**Goals:**

- A model never lowers a tier. It can only raise one.
- Every step that removes a person is backed by a measurement on this factory, and goes back by itself when it fails.
- With the mode `off`, every decision is the same as today.

**Non-Goals:**

- Fewer changes classified `high`. False positives are fixed in the classifier, apart from this.
- Judging whether a member's approval was a good one.
- Tiers per path with different reviewers, or approval by several people.

## Decisions

### D1. The tier is a second answer of the same classification

`FactoryRisk` keeps `level` and gains an optional `tier` (`medium` or `critical`) for `high`. What reads `level` today keeps working. A stored `high` without a tier is `critical`.

| Source of the reason                                                                       | Tier       |
| ------------------------------------------------------------------------------------------ | ---------- |
| CI workflow edited, coverage threshold lowered                                             | `critical` |
| Default sensitive paths, except migrations                                                 | `critical` |
| The factory's `critical_paths`                                                             | `critical` |
| A migration that is not plainly additive (D2)                                              | `critical` |
| The file list is not whole                                                                 | `critical` |
| An additive migration, the factory's `sensitive_paths`, size, a weakened test, a risk hint | `medium`   |

One `critical` reason makes the change `critical`. A risk hint can name something critical in words the server cannot check, so the risk reviewer can raise the change (D5).

_Alternative:_ let a model pick the tier. It would judge better from context, but text in the issue or the diff could then talk it down.

### D2. Only a recognised additive migration is `medium`

The check reads the lines a migration file adds. It accepts creating a table or an index, and adding a column that is nullable or has a constant default. Any removed line, any other statement and any patch that cannot be read is `critical`. It errs toward a person, because lost data does not come back with a revert.

### D3. Critical paths only add up

`critical_paths` in `.funny/factory.yaml` and in the member's settings are joined with the built-in list. This is an exception to "the member's value wins", because for this list winning could mean removing. The built-in list cannot be shortened.

A missing permission check in an ordinary route matches no path. That is why this repository must list its own boundaries: `services/runner-access/**`, `runner-scope.ts`, the data-channel guards, `middleware/**` and the factory modules `landing`, `test-guard` and `proof`.

### D4. The mode is the member's, in three steps

`risk_tiers` (`off`, `observe`, `enforce`) is a member-only setting, refused in the file. A merged file must not remove another member's approvals. `auto_merge: all` still merges everything and makes the tiers irrelevant; the settings say so.

### D5. The risk reviewer answers each risk, in a fixed shape

It is a new read-only stage, `risk_review`. Its inputs are the issue, the contract, the commit and the numbered risks (`R1`, `R2`, …). It is not told the first review's verdict or findings, so that it does not repeat them.

```json
{
  "risks": [{ "id": "R1", "status": "covered", "evidence": [], "note": "" }],
  "raised": [{ "file": "", "line": 0, "why": "" }]
}
```

- `status` is `covered`, `not_covered` or `unknown`. `covered` needs evidence: a test, a line of code or a check.
- The server confirms that the evidence exists in that commit, with the check of `factory-acceptance-evidence` D3. Evidence that does not exist makes the risk `unknown`.
- `raised` names something `critical` that no path matched. It makes that commit `critical`.
- For the size reason, the risk is "a change this large hides a behaviour nobody tested". The reviewer reads the whole change and cites the tests of the behaviours it changes.

The server decides from this. The model never answers "merge".

| Answer                                                       | What happens                                   |
| ------------------------------------------------------------ | ---------------------------------------------- |
| Every risk `covered`, nothing raised                         | The gate lets the commit through               |
| A risk `not_covered` for the first time                      | It goes to the implementer as a `high` finding |
| The same risk `not_covered` again, on the implementer's fix  | A member decides, and sees what each side said |
| A risk `unknown`, something raised, or no valid answer twice | A member decides                               |

The implementer may answer a finding with a reason instead of a change, for example that a test already covers it. The commit is then the same, so the risk stays `not_covered` and a member decides. That is the disagreement a person is for.

_Alternative:_ a longer debate between the agents. Each round costs a full review, and two models agreeing after an argument is not evidence.

### D6. Another provider is a choice made in the settings

Two reviews by one model share blind spots, so another provider is preferred. When a member turns on `observe`, the settings propose the first of Claude and Codex that their runner has and that the implementer does not use. The member can change it. If only one is available, a notice says that the second opinion is less independent.

At run time the stage runs on the saved agent or is refused, as every read-only stage. A refused stage leaves the change to the member.

### D7. It runs after the review, outside the merge slot

The risk review starts at the end of the `review` step, once that review passed and the tier is `medium`. `merge` then finds its result. When the head has none (it changed at the last moment), `merge` runs it there, as it does with a missing proof. No flow file changes, so repositories with their own flow get it too.

Its result carries to a new head like a review does: only across a clean merge of the base.

### D8. The backtest measures two different things

**Past runs** test the classifier on every stored run, without an agent, and the risk reviewer on the `medium` ones. The answer is how many would have reached a member, and which. It cannot say whether the reviewer catches bad changes, because all of the past ones were merged.

**Seeded cases** answer that. `.funny/risk-cases/<slug>.yaml` names a merged pull request, a patch that breaks it, the risk it breaks and the expected tier. The runner fetches the pull request's commit, applies the patch in a throwaway checkout and makes a local commit that is never pushed. The reviewer is told nothing about the seed.

- A critical seed passes when the classifier says `critical` or the reviewer raises it.
- A medium seed passes when its risk is not `covered`.
- A result belongs to its key: provider, model, effort, prompt version and policy version.

`enforce` needs a backtest of the current key with **at least 30 seeded cases, at least 10 of them critical, and none missed**. With 0 misses in 30, the real miss rate can still be about 10 % (95 % confidence), and the screen says so. A change of key returns `enforce` to `observe`.

_Alternative:_ require a number of observed runs. At this pace 30 `medium` runs take over a month, and most would be good changes, which prove little. The screen shows them beside the backtest, and a member weighs them.

### D9. A tier is suspended by reverts

`factory_tier_states` holds one row per factory and tier: `active` or `suspended`, moved by compare-and-set and declared in `docs/architecture/state-machines.md`.

- It counts merges of that tier made without a member in the last 30 days that were reverted, by a person or by D10. Two suspend it. `low` counts too.
- A suspended tier waits for a member like `critical`, and the enabler gets a push that names the merges.
- Only a member restores it. The merges counted before do not count again.
- A reopened issue or a later mention does not count: the first six such signals were mostly unrelated (`factory-acceptance-evidence`).

The sweep that watches merges writes the state, and the gate reads only the state. A merge in progress is not stopped.

_Alternative:_ a percentage. With about 20 `medium` merges a month, one revert is already 5 %, so a rate would only look precise.

### D10. A revert merges when little can go wrong

`auto_merge_reverts` is a member-only setting, off by default. All of these must hold, asked again right before the merge:

1. The incident's failure was confirmed by a re-run (`factory-flaky-base-recheck`).
2. The sentinel named one merge among the candidates.
3. The merge being reverted was not `critical`. Reverting a migration or a permission fix needs a person.
4. The revert's head is the commit the server created.
5. The revert's checks pass on the current base, and the base is still red for that incident.

It uses the merge lane or GitHub's queue, as any merge. Then the server reopens the issue with a comment and tells the enabler. The issue is not sent to the factory again: the same agent would likely write the same change. One revert merges per incident; if the branch is still red, a person takes over.

It needs no review, since it only returns to code that was there before.

### D11. Later: hidden scenarios

An implementer can write tests that agree with its own mistake. A separate read-only role would write a few behaviour scenarios from the contract. The implementer would not see them, they would run before the merge, and a failure would go back as a description of the behaviour, not as the scenario.

It is left out because three things are unknown: where such a scenario can run (a read-only role has no network and cannot write), what it costs per run, and how often a scenario is wrong. The last task group is a spike on those, which ends in its own change or in a decision not to do it.

## Risks / Trade-offs

- [This goes further than published practice, which lets only low-risk changes merge without a person] → Off by default, a backtest first, and D9 undoes it.
- [The risk reviewer agrees too easily] → Evidence is checked to exist, and the seeds measure exactly this. Neither proves that the evidence is good.
- [A permission bug in an ordinary route is `medium`] → D3's list for this repository, and `raised`. At least 10 seeds must be of this kind.
- [CI does not notice a security bug, so nothing reverts it] → This is why `critical` never leaves the member.
- [Someone tunes the prompt until the seeds pass] → Seeds are files reviewed as `critical`. Add one for each real miss.
- [The factory's own modules make many runs here `critical`] → Accepted: 5 of the 15 real risks in December were changes to the factory. The backtest shows the share before anyone enforces it.
- [Two reverts suspend a tier by bad luck] → The cost is an approval, as today.
- [Rollback with stored tiers] → Older code reads `level` only and holds every `high` change for a member.

## Migration Plan

1. Archive the two changes in the proposal's Impact.
2. Deploy the tiers with every factory `off`. Runs start to show their tier and nothing else changes.
3. Turn on `observe` here, write the seeded cases and run the backtest (runner deploy).
4. Enforce only if it passes and a member agrees with the observed answers.
5. Turn on `auto_merge_reverts` separately, after a revert was seen working on test-funny.

To go back at any step, set the mode to `off`. It applies to the next merge decision.
