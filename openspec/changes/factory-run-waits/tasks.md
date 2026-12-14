# Tasks

## 1. The wait vocabulary

- [x] 1.1 `factoryRunActiveWait` and `FactoryRunWait` in `@funny/shared/contracts/factory-run-waits`, `activeWait` on `FactoryRun` (optional: absent from older servers); verify with a unit test per wait
- [x] 1.2 `factory_runs.merge_wait` (migration 182) written by the merge lane (`noteWait`) and the CI actions (`onPending`), cleared on each entry to `merge`; verify with merge-lane and CI-actions tests
- [x] 1.3 `mergeQueueEntry.position` in the merge-queue read, pending check names in the CI state; verify with core tests
- [x] 1.4 `readFactoryRunWaitFacts` (merge lane holders, factories that merge high risk) behind the run lists; verify with a test-DB test of each wait in the lists

## 2. The board

- [x] 2.1 The state chip words `activeWait`, with the approve action beside "Needs approval"; en, es and pt keys; verify with a chip-mapping test and a board story per wait
