# Factory Scorers (`.funny/scorers/<slug>/scorer.md`)

Scorers grade merged factory runs asynchronously using a read-only LLM judge role and a rubric stored in the repository on the **default branch**.

> **Important:** A score never gates admission, review, or merge. It only adds quality metrics to the outcome breakdown.

## File format

Place each scorer at `.funny/scorers/<slug>/scorer.md` with YAML frontmatter and a non-empty Markdown rubric body:

```markdown
---
name: code-quality
target: [implement]
labels:
  - value: excellent
    score: 2
  - value: acceptable
    score: 1
  - value: poor
    score: 0
passing_score: 1
sampling_rate: 50
---

Grade the merged diff against the issue requirements:

- **excellent (2):** Clean, idiomatic, minimal diff with thorough regression tests.
- **acceptable (1):** Solves the issue cleanly with minor non-blocking rough edges.
- **poor (0):** Fragile workaround, missing edge cases, or noisy unrelated edits.
```

## Rules

- `name` must be unique across all scorers in the repository.
- `target` is either `run` (scores every merged run) or a list of flow step IDs (e.g. `[implement]`).
- `labels` must declare at least two distinct labels, with at least one label at or above `passing_score` and at least one below `passing_score`.
- `sampling_rate` is an integer from `0` (disabled) to `100` (all eligible runs). Sampling is deterministic from `(runId, scorerName)` and capped per factory per day (default: 20 scoring threads/day).
- The scoring role runs read-only with no network and no project secrets; any answer outside the declared `labels` is discarded and recorded as `failed`.
- `outcomes` (optional) lists the run outcomes the scorer grades, from `merged`, `failed`, `stopped` and `no_change`; without it a scorer grades merged runs only. Any other value makes the scorer invalid: the server logs it and never runs it.

## When a run is graded

The factory's watcher scores live runs by itself, with no member asking (openspec `factory-outcomes-over-time`):

- At most one scoring thread runs per factory at a time; it takes none of the factory's concurrency slots, and none starts while the enabler's account is paused by a usage limit.
- A merged run is graded on the next ticks; a run that ended without merging waits until it has stayed ended for 24 hours, so an attempt about to be retried is not graded. Only runs that ended in the last 14 days are graded.
- A score is kept per graded outcome: a run scored as `failed` and merged after a retry is graded again as `merged`.
- The thread's id is stored with its claim, so a restarted server reads the same thread's answer. A thread that cannot start, does not answer within 2 hours or answers an undeclared label is a `failed` score and is not retried.
- The role reads its rubric, the run's outcome (with its failure reason), the issue's text, the review verdicts and how to read the change with `git`. A run without a pull request gets `(no pull request)` as its diff.
- The outcome breakdown shows a scorer's share for merged runs and, apart, for runs that did not merge (`8/10 · not merged 1/4`).

A scorer for runs that failed:

```markdown
---
name: failure-was-avoidable
target: run
outcomes: [failed, stopped]
labels:
  - value: avoidable
    score: 0
  - value: not-avoidable
    score: 1
passing_score: 1
sampling_rate: 100
---

Read the run outcome and its failure reason. Was the failure caused by the
factory (a wrong diagnosis, a flaky step, a missing setup) rather than by the
issue itself? Answer `avoidable` when the factory could have done better.
```
