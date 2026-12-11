# Factory Benchmark Suites (`.funny/benchmarks/<suite>/suite.yaml`)

Benchmark suites compare agent configurations on issues the repository has already solved, pinned to their original base commit SHA.

## Example `suite.yaml`

```yaml
name: core-regressions
max_trials: 12
tasks:
  - id: auth-refresh-fix
    issue: 101
    base_sha: '0123456789abcdef0123456789abcdef01234567'
  - id: queue-retry-fix
    issue: 118
    base_sha: 'fedcba9876543210fedcba9876543210fedcba98'
configurations:
  - name: claude-sonnet
    stage_agents:
      implement:
        provider: claude
        model: sonnet
  - name: claude-opus
    stage_agents:
      implement:
        provider: claude
        model: opus
        effort: high
```

## Rules and guarantees

- **Manual start only (`manage` access):** suites never run on a schedule or webhook event. If `tasks × configurations` exceeds `max_trials` (default 20), starting the suite is refused.
- **No pull requests or merges:** trials implement on a throwaway branch, run the regression proof, and delete the branch on every ending (proved, failed, or cancelled). Trials are stored in `factory_benchmark_runs` / `factory_benchmark_trials` and never appear on the live factory board.
- **No solution leakage:** a trial's checkout contains only `base_sha` and its ancestors, and issue comments written at or after the original run started are dropped from the prompt.
- **Live runs come first:** trials count toward `max_concurrent`, and queued live issues are always admitted before queued benchmark trials.
- **Honest results:** counts are always shown beside percentage shares, a note appears when a configuration has fewer than 5 trials, and any trial that ran without an enforced network policy is marked `network open`.
