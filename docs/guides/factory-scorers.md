# Factory Scorers (`.funny/scorers/<slug>/scorer.md`)

Scorers grade merged factory runs asynchronously using a read-only LLM judge role and a rubric stored in the repository on the **default branch**.

> **Important:** A score never gates admission, review, or merge. It only adds quality metrics to the outcome breakdown.

## Start here: was the issue solved?

A merged run passed its checks and its review, which does not show that the issue is solved. This scorer asks that, and says which step went wrong when it is not. This repository uses it (`.funny/scorers/issue-resolved/scorer.md`); it works in any repository as it is:

```markdown
---
name: issue-resolved
target: run
labels:
  - value: solved
    score: 3
  - value: partly
    score: 2
  - value: cannot-tell
    score: 1
  - value: not-solved
    score: 0
passing_score: 3
sampling_rate: 100
---

Did the merged change solve the problem the issue reports?

Work in this order:

1. Read the issue. Write down for yourself the problem it reports, as something a person could observe, and every case it names.
2. Read the diff and the code around it. Find the cause of the problem in the code, and check whether the change acts on that cause.
3. Decide on a label. Only then read the review verdicts: they are another opinion, not evidence. Green checks and a passed review do not show that the problem is solved.

Labels:

- **solved (3):** the change removes the cause, in every case the issue names.
- **partly (2):** the cause is removed for some of the cases, or the change is right and leaves out part of what the issue asks.
- **cannot-tell (1):** the code does not show it either way, for example when only production data would.
- **not-solved (0):** the change acts on something else, or hides the symptom and leaves the cause.

Do not lower the label for style, missing polish or work the issue did not ask for.

When the label is not `solved`, start the rationale with the step where it first went wrong and a colon:

- `triage`: the diagnosis or the acceptance criteria were wrong.
- `spec`: the approved spec decided something that does not solve the issue.
- `implement`: the criteria were right and the change does not meet them.
- `proof`: the regression test does not reproduce the reported problem.
- `review`: the defect was visible in the diff and the review let it through.

Name `triage` or `spec` only when the issue, the diff or a verdict shows it: you are not given their output. Otherwise name the first step you can see.

Then say in two or three sentences what you saw, naming files.
```

It starts one read-only thread per merged run, within the daily cap. When you turn it on, the runs merged in the last 14 days are graded first.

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
