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
   - **`expect: 'fail'`** — the checker must find a counterexample violating the expected invariant. These models either document a pre-fix race from #666 or #681, or track an open concurrency bug (`status: 'open-issue'`).

## A race and its fix

Each pre-fix model has a companion `*-fixed.tla.ts` (for `scheduler/occurrence-bug`, `occurrence-claims`) that models the fix as the code has it and must pass. Its header says which part of the fix the invariant rests on.

When you write one:

- Read the fix in the code first, and model each `await` between a check and its write as a separate action.
- Take that part out and run the model: it must violate the invariant. A model that still passes proves nothing.
- Write down what the model assumes or leaves out (one server process, a call to GitHub that cannot be taken back).

## Open bugs

| Model                                           | What goes wrong                                                                                                                                               | Reproduced by                                                                               |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `runners/deleted-sandbox-runner-other-instance` | A sandbox runner deleted on another server instance, between the two reads of its row, is taken for a general runner and may ask for the owner's GitHub token | `test.failing` in `packages/server/src/__tests__/services/thread-sandbox-isolation.test.ts` |
| `runtime/orch-overlapping-starts`               | Two agent starts that overlap during one kill leave a process no Stop reaches                                                                                 | `test.failing` in `packages/core/src/__tests__/orchestrator.test.ts`                        |

When you fix one, its `test.failing` turns red: make it a plain `test`, add the `*-fixed.tla.ts` companion, and set the bug's model to its `fixed-in-…` status.
