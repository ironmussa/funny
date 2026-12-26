# Design

## Context

See `proposal.md` for the motivation. What exists and shapes the approach:

- **Outcome breakdown** (`services/factory/outcomes`): `readFactoryOutcomes` reads every `factory_runs` row that started in a rolling window (7, 30 or 90 days) and `summarizeOutcomes` groups them, in memory, by step, provider, model and flow version. Run-level figures are attributed to the run's implementing step.
- **Cost** is stored per thread (`threads.cost`, default 0). A run names its threads in `threadIds` and `roleThreads`. Gate outcome records already copy the deciding thread's cost (`cost_usd`).
- **Scorers** (`services/factory/scorers`): the file parser, the store with its claim per (run, scorer), the sampling plan (`planScorerSweep`) and the role (`runScorerRole`) exist. Nothing in `engine` calls them for a live run: only benchmark trials are scored.
- **Gate outcomes** (`factory_gate_outcomes`): one record per gate decision, `open` until the run gets past it, with who resolved it (`agent`, `person`, `automatic`).
- **Merge commit:** a run keeps `mergeSha` when the host gave it.
- **Host ports** (`services/factory/host`): a rule reads the repository only through `IssueTracker` and `CodeHost`; only `github/` knows GitHub.
- **Module table:** `MODULES` in `scripts/fitness/check-factory-modules.ts` says which module imports which. `outcomes` may import `runs` and `scorers`.

## Goals / Non-Goals

**Goals:**

- Every figure is derived from stored rows, so it can be recomputed and audited.
- Nothing here can hold, fail or change a run: a failed read or a failed write is logged and tried again.
- The watcher's extra GitHub use is bounded and stated.

**Non-Goals:**

- A stored table of figures per period. Volumes are small (tens of runs a week); the series is computed at read.
- Reacting to a figure. No gate, no admission rule and no agent reads a durability result or a score.

## Decisions

### D1. A run's cost is a snapshot, refreshed while the run lives

`factory_runs.cost_usd` (nullable) holds the sum of `threads.cost` over the run's implementing and role threads. It is written by the `runs` module:

- when the run reaches an ended state (in the settlement write).

For a run that has not ended, the outcomes reader sums the live threads instead of reading the column, and writes nothing.

A run that ends again after a retry overwrites the column with the new sum; the implementing thread's cost is cumulative, so the sum already includes the first attempt. A sum of zero is stored as `NULL` ("not recorded"): a provider that reports no cost must not look free.

Role groups of the breakdown (triage, review) show the cost of that role's threads as they are stored now, read at request time: a deleted role thread drops out of its group, while the run's own cost stays. Writers that end a run outside the flow's state writes (`stopMany`, `markSplit`) record the cost too.

Scoring threads are not in `threadIds` or `roleThreads`, so they are left out without a filter. Their cost is read from `factory_scores.thread_id` when a figure for the cost of measuring is wanted; this change does not show it.

- **Why not sum at read only:** deleting a thread, by the member or by storage cleanup, would change history.
- **Why not sum `factory_gate_outcomes.cost_usd`:** it covers deciding threads only, and repeats a thread's running total once per decision.

### D2. Cost per merged run counts the runs that did not merge

`costPerMergedRun = (sum of cost of the group's runs with a cost) / (those runs that merged)`. This is what a merged change costs the member, failures included, and it matches the figure Warp publishes (cost per merged pull request). The mean cost per run is shown beside it, so a low merge rate and expensive runs can be told apart.

### D3. The series is computed at read, bucketed by start time in UTC

`factory.outcomeSeries({ projectId, period: 'week' | 'month', count })` reads the runs that started in the last `count` periods (at most 26 weeks or 12 months) and calls one pure function, `summarizeSeries(runs, timings, scores, gateRecords, checks, period, now)`, which buckets by `startedAt` and reuses the per-run arithmetic of `summarizeOutcomes`.

- **Bucket key:** the ISO week (Monday, UTC) or the calendar month (UTC) of `startedAt`. The rolling windows already select by `startedAt`, so the two views agree.
- **Why start time and not merge time:** every run has a start; a run that failed has no merge time, and a period's figures must include its failures.
- **Open periods (spec: "A period that can still change is marked open"):** computed from the same rows: the current period, any run not in an ended state, any merge check still `watching`.
- **`factory.outcomes`** gains an alternative to `windowDays`: `{ period: 'week' | 'month', start: ISO date }`. The reader's cutoff becomes a `[from, to)` range; `summarizeOutcomes` is unchanged apart from the new columns.
- **Why not a materialized table:** a second copy of the figures would need its own invalidation on retry, on score and on durability results. Reading at most a year of one factory's runs is cheap.

### D4. Person waits are arithmetic over gate outcome records

Per run: `personWaits = held records resolved by 'person' + held records still 'open' on a run that is parked or ended`. `held` is `HOLDING_GATE_OUTCOMES`. The time is `resolvedAt - decidedAt` of the person-resolved records. A merged run with `personWaits = 0` is a merge nobody acted on.

The outcomes reader loads the window's gate records per run (the `runs` module already reads them per factory and window). `outcomes` already may import `runs`; no module rule changes.

A run with no gate record at all predates the capability: its group shows "not recorded" when none of its runs has one.

### D5. Merge durability is a state machine in its own module

New module `services/factory/durability`, table `factory_merge_checks`:

| Column                              | Meaning                                                             |
| ----------------------------------- | ------------------------------------------------------------------- |
| `run_id` (PK, cascade)              | The merged run                                                      |
| `factory_id`                        | For reads per factory                                               |
| `state`                             | `watching` \| `held` \| `regressed`                                 |
| `merged_at`, `watch_until`          | The 14 days                                                         |
| `merge_sha`, `base_branch`          | What a revert names, and where                                      |
| `signal`, `signal_ref`, `signal_at` | `reopened` \| `reverted` \| `follow_up`; the issue number or commit |
| `next_check_at`, `checked_at`       | Scheduling                                                          |

Transitions, declared in one table and written with compare-and-set (`UPDATE … WHERE run_id = ? AND state = 'watching'`, row count checked):

```
(none) ──insert-if-absent──▶ watching ──signal──────────────▶ regressed
                                │
                                └──watch_until passed, checked once more──▶ held
```

- **Who starts a watch:** a sweep, not the merge step. Each tick, runs in state `merged` whose `completedAt` is inside the last 14 days and that have no row get one (`INSERT … ON CONFLICT DO NOTHING`). The merge code stays untouched, a restart loses nothing, and the same query does the backfill at deploy.
- **Who checks:** `engine/factory-durability-sweep.ts`, a new watcher tick phase, takes the factory's rows with `state = 'watching' AND next_check_at <= now`, reads the signals, and writes the result or moves `next_check_at` one hour on. The final check runs when `watch_until` has passed, looking only at signals dated inside the window, so a server that was down does not miss or invent one.
- **A run merged again:** a merged run is never reopened, so a run has one row.
- **Module table:** `durability: { imports: ['runs', 'host'], db: true, services: [] }`; `outcomes` adds `durability` to its imports; `engine` imports it. No exception.
- **Why not columns on `factory_runs`:** the run row already has several writers; a separate table keeps this machine's compare-and-set away from the run's own.

### D6. Signals come from two new port members

- `IssueTracker.activitySince(reader, number, since)` answers `{ reopenedAt: string | null, referencedBy: Array<{ issueNumber, createdAt }> }` for an issue or pull request number: whether it was reopened after `since`, and the issues (never pull requests) created after `since` that reference it. The GitHub adapter reads the issue timeline (`reopened` and `cross-referenced` events).
- `CodeHost.commitsSince(reader, branch, since)` answers the commits on a branch after `since` with their messages. The rule matches a message against `This reverts commit <merge_sha>` and `Reverts <owner>/<repo>#<pr>`. One listing per watched branch per sweep serves every watched run of that branch.

Both are required members (GitHub has them); a failure is a `HostCallError`, which leaves the row `watching`.

- **Cost:** per watched run and hour, two timeline reads (issue, pull request); per watched branch and hour, one commit listing. With 30 merges in 14 days that is about 60 requests an hour, with the App token capped by the enabler, as the watcher's other reads.
- **Why messages and not a diff comparison:** a revert made with `git revert` or GitHub's button carries one of the two texts. A hand-made undo is not caught; the risk section says so.
- **`follow_up` is a weak signal.** An issue that only mentions the pull request counts. It is reported apart from `reopened` and `reverted` so a member can discount it, and it ranks last when several signals are present.

### D7. The scoring sweep is a watcher phase with a stored queue

`engine/factory-scorer-sweep.ts`, a new tick phase, per enabled factory:

1. If the repository has no active scorer, or the enabler's account pause holds, do nothing.
2. If a `factory_scores` row of the factory is `claimed` with a thread, adopt that thread through `role-runner` and store its answer when it has ended. Otherwise it is still running: stop here (one scoring thread per factory).
3. Take the oldest run due for scoring: ended as `merged`, or ended for 24 hours in a state some scorer declares, inside the last 14 days, with a scorer that has no row for (run, scorer, graded state).
4. `planScorerSweep` decides sampled or not, within the daily limit. Not sampled: write the `not_sampled` row. Sampled: claim the row, start the thread, store its id on the row at once.

The role already runs read-only on the enabler's runner through `role-runner`; a scoring thread takes no concurrency slot because admission counts runs, not threads.

- **Why not call `runScorerRole` and await it:** the await would live in one server process across minutes; a restart would leave a claimed row and a running thread nobody reads. Storing the thread id on the claim and adopting it at the next tick follows the factory's other roles.
- **Why a 14-day horizon:** a factory that adds its first scorer should not grade its whole history in one burst; the daily limit bounds the rest.

### D8. A score is keyed by the outcome it graded

- Scorer frontmatter gains `outcomes: [merged | failed | stopped | no_change]`, default `[merged]`. `done` is not offered: it has no change and no failure to grade.
- `factory_scores` gains `graded_state TEXT NOT NULL DEFAULT 'merged'`, and its unique index becomes `(run_id, scorer_name, graded_state)`. Existing rows (benchmark trials) keep `merged`.
- Role inputs add `outcome` (the state and the failure reason) beside `rubric`, `issue`, `diff` and `verdicts`. A run without a pull request gets `diff: "(no pull request)"`.
- `summarizeOutcomes` keeps two totals per scorer: merged, and not merged.

- **Why not one score per run:** a run that failed, was graded, and merged a week later would carry a grade of the failure forever.
- **Why 24 hours for a run that did not merge:** most retries come within hours; grading at once would spend a thread on an attempt about to be replaced.

### D9. Client

In the factory view's analytics layout:

- The window selector gains "Week" and "Month" with a period picker; the grouped table gains the columns for cost, person waits, durability and the split scorer shares.
- A new "Over time" table, one row per period: runs, merged, first review passed, cost per merged run, merges nobody acted on, held, each scorer. An open period carries a badge.
- A run's detail shows its cost and its durability result with a link to the signal.

Reads go through `data/factory/` queries (`staleTime`, no store cooldown). Counts sit beside every share (`7 of 10`), as the breakdown already does.

## Risks / Trade-offs

- **A hand-made undo is not seen as a revert** → It still shows as `reopened` when the issue is reopened; the guide says which reverts are recognized.
- **`follow_up` counts unrelated mentions** → Reported apart, ranked last, and the run's detail links the issue so a member can judge.
- **An issue the pull request did not close cannot be "reopened"** (a lane run, a `Part of` pull request) → Those runs are still watched for `reverted` and `follow_up`; the figure is "held", not "the issue stayed closed".
- **Cost is zero for a provider that reports none** → Stored as not recorded and left out of cost figures; the count of runs with a cost is shown.
- **Few runs per period** → Every share shows its count; the series does not draw a trend.
- **More GitHub requests** → Bounded as in D6; a rate-limit error leaves rows `watching` and the next hour tries again.
- **Scoring spends tokens on the enabler's account** → Unchanged limits: sampling rate, the daily limit, and off while no scorer file exists. Grading runs that did not merge is opt-in per scorer.
- **Figures of an old period move when a run of it is retried** → The period is marked open while any of its runs has not ended.

## Migration Plan

1. Migrations (both dialects): `factory_runs.cost_usd`, `factory_merge_checks`, `factory_scores.graded_state` with the new unique index. All additive; old rows read as "not recorded", "not watched" and `merged`.
2. Cost of runs that ended before the deploy: one pass at server start sums the threads that still exist and writes `cost_usd` where it is `NULL` (compare-and-set on `cost_usd IS NULL`, so several processes write once). A run whose threads are gone stays not recorded.
3. The durability sweep picks up the last 14 days of merges at its first tick.
4. Rollback: stop the two sweeps (remove the tick phases). The tables and columns can stay; nothing else reads them.

## Open Questions

- Whether the cost of scoring threads should get its own figure. The data is there (`factory_scores.thread_id`); it can be added without changing a spec here.
