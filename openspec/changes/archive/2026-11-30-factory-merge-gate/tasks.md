# Tasks

## 1. The merge gate (D1, D2, D5)

- [x] 1.1 Move `HIGH_RISK_HOLD` to `@funny/shared/contracts/factory` and re-export it from `runs/`; verify `bun run typecheck` passes with no call site changed
- [x] 1.2 Add optional `allowsMerge` to the regression proof schema; set it in `proofVerdict` and `reusedProof`, copy it in `carryProof`; verify with `factory-action-provider` tests for `pass`, `skipped` with and without a required test, and a carried proof
- [x] 1.3 Add `landing/factory-merge-gate.ts` (pure, shared contract types only) and export it from `landing/index.ts`; verify with a new table test `factory-merge-gate.test.ts` covering merge, both holds, the three not-ready kinds, a record of another commit, an approval of the head, `autoMerge: 'all'`, each option off, and a proof record without `allowsMerge`
- [x] 1.4 Verify `bun run lint` passes (`fitness:factory-modules` with no change to `MODULES`)

## 2. The run merging alone asks the gate (D3)

- [x] 2.1 ~~Give the action provider a reader of the current stored run and pass it from `factory-flow-runs-provider.ts`; verify the existing `factory-action-provider` and `factory-roles-provider` tests pass untouched~~ Not needed: the provider's own copies are the gate's inputs (design D3, "As built")
- [x] 2.2 Make `mergeHeld` / `heldOnEntry` bring the records up, read the run and ask the gate, mapping its answers as in the D3 table; verify the existing provider tests pass untouched (no behaviour change), then add one wiring test per gate answer
- [x] 2.3 Delete the provider tests that only assert a gate outcome now covered by 1.3, keeping every test of the carry, the approval move and rewritten history; verify the list of deleted cases is in the commit message
- [x] 2.4 Update `openwiki/architecture/issue-factory.md` (where the merge decision lives) and commit step 1; verify `bun run lint` and `bun run typecheck`

## 3. Batches ask the gate (D4)

- [x] 3.1 Make `MergeQueueDeps.hold` answer hold / not ready / null and `eligible` decide `held` or `requeued`; verify with `factory-batch-leader` tests for a held member, a not-ready member, and the batch continuing with the others
- [x] 3.2 Replace `reviewHold` / `riskHold` / `proofHold` in `factory-queue-port.ts` with the gate, the leader with its own options and every other member strict, the culprit hold first; verify with `factory-merge-batch` tests for each scenario of the spec delta
- [x] 3.3 Store the reason kind as a held member's `failureReason`; verify with a test that a member parked for a failed review has `failureReason: 'review failed'`, and with a client test that the board shows its existing label (already covered: `FactoryBoard.test.tsx`, `factory-board.test.ts`)
- [x] 3.4 Verify a leader that is not ready takes the serial path and its members wait again, with a `factory-merge-batch` test
- [x] 3.5 Update `openwiki/architecture/issue-factory.md` (batch members: wait again or park) and commit step 2; verify `bun run lint`, `bun run typecheck` and the server factory test suites
