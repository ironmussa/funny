# Proposal

## Why

The factory's outcome breakdown answers "how did the last 30 days go", but not "is the factory getting better". It has no cost figure, no way to put one month beside another, and nothing that says whether a merged change solved its issue. In EQ, pull request #34 passed review, CI and the regression proof and did not fix issue #33: no figure the factory keeps today would show that. Scorers were meant to cover part of this, but the sweep that grades a merged run is not wired (only benchmarks call it), so no live run has a score.

The figures have to exist before the factory changes (new prompts, new models, a foreman later), so each change can be read against the history before it.

## What Changes

- **Cost per run.** A run keeps the summed cost of its threads (implementing and role threads). The breakdown shows total cost, mean cost per run and cost per merged run.
- **Figures per period.** A new series gives the factory's figures per calendar week or month, so two periods can be read side by side. The grouped breakdown can also be asked for one period instead of a rolling window. Every share shows its run count.
- **Whether a merge held.** For 14 days after a run merges, the factory watches for three signals: its issue reopened, its merge commit reverted, or a new issue that references its issue or pull request. The result is a stored fact of the run. It never changes the run and no gate reads it.
- **Scores for live runs.** The watcher starts the scoring threads the scorers capability already describes. A scorer can also ask for runs that ended without merging (failed, stopped, no change); the default stays merged runs only.
- **Waits for a person.** The breakdown shows, from the gate outcome records, how often a run waited for a person, for how long, and the share of merged runs that needed nobody.

Not in this change:

- Comparing modes of driving a run, benchmark tasks with an expected outcome, and the foreman.
- A signal that reopens or changes a run. The figures are read by people only.
- Charts. The series is a table.
- A configurable watch length. It is 14 days.

## Capabilities

### New Capabilities

- `factory-outcome-history`: the factory's figures per calendar period, the cost of a run and of a merged run, and how often runs waited for a person.
- `factory-merge-durability`: what the factory observes about a merged run for 14 days (issue reopened, merge reverted, follow-up issue) and how the breakdown reports it.

### Modified Capabilities

- `factory-scorers`: adds two requirements: live runs are scored by the watcher within its limits, and a scorer may target runs that ended without merging. This capability is introduced by `factory-definition-and-measurement`, which is not archived yet; archive that change first.

## Impact

- **Server:** `services/factory/outcomes` (cost, periods, person waits, durability columns), `services/factory/scorers` (score key per graded state, the `outcomes` field), a new `durability` module, two watcher sweeps in `engine`, the `host` ports and their GitHub adapter (issue and pull request activity since a time, commits on a branch since a time), `MODULES` in `scripts/fitness/check-factory-modules.ts`.
- **Database:** `factory_runs.cost_usd`, a new `factory_merge_checks` table, `factory_scores.graded_state` in its key. SQLite and PostgreSQL.
- **API:** `factory.outcomes` takes a period; new `factory.outcomeSeries`. Contracts in `@funny/shared/contracts/factory-outcomes` and `factory-scorers`.
- **Client:** the factory view's analytics layout (`data/factory/`, new columns, a period selector, the series table).
- **GitHub API use:** two timeline reads per watched run per hour and one commit listing per watched branch per hour, with the App token capped by the enabler.
- **Docs:** `openwiki/architecture/issue-factory.md`, `docs/guides/factory-scorers.md`, `docs/architecture/state-machines.md`, `CLAUDE.md`.
- **Depends on:** `factory-definition-and-measurement` (outcome breakdown, scorers) and `factory-gate-outcomes`.
