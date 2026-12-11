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
