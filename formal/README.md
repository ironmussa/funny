# Formal Concurrency Models (`tla-ts`)

Small, exhaustive state-space models of concurrency-sensitive protocols in `funny`, checked with [`tla-ts`](https://github.com/aidenybai/tla-ts).

## Running

```bash
bun run test:models
```

This runs [`scripts/check-models.ts`](../scripts/check-models.ts), which:

1. Verifies that every source file and symbol referenced by the model manifest still exists in the codebase (so models don't silently drift away from renamed/deleted code).
2. Runs `tla` in an isolated temp directory per model (so generated `Program_TTrace_*.tla` files never pollute the working tree).
3. Asserts the expected outcome for each model:
   - **`expect: 'pass'`** — all invariants hold across the full state graph (e.g. `scheduler/occurrence-claims.tla.ts`).
   - **`expect: 'fail'`** — the checker must find a counterexample violating the expected invariant. These models either document a pre-fix race from #666 or #681 (whose fix is covered by regression tests) or track an open concurrency issue (`status: 'open-issue'`; none at the moment).

When an open issue is fixed, add a companion `*-fixed.tla.ts` (or update the model to `expect: 'pass'`) alongside the regression test.
