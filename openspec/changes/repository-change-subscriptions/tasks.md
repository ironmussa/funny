# Tasks

## 1. The watcher

- [ ] 1.1 `repository-changes.ts` with `subscribe` for `ref`, `refs` and `checkout` (D1, D3, D4), on the native monitor. Verify with unit tests on temporary repositories: each kind is told of its own change and not of another's, a burst gives one notice, a throwing subscriber does not stop the next one.
- [ ] 1.2 The `files` interest over `checkout-file-watches.ts`, with its limits unchanged. Verify that its existing tests pass and that two subscribers on one checkout share one watch.
- [ ] 1.3 Closing: verify with a test that after closing every subscription, twice, no monitor or file watch is left, and that a repository without the native module answers `followed: false`.

## 2. The subscribers

- [ ] 2.1 `commit-graph-follow.ts`, used by the graph log route. Verify that `git-watcher-history.test.ts` passes with only its imports changed.
- [ ] 2.2 `thread-git-follow.ts`, used by the lifecycle handler, the leases and the startup rehydration. Verify that `git-change-scenarios.test.ts`, `git-follow-route.test.ts` and `git-watcher-unavailable.test.ts` pass with only their imports changed.
- [ ] 2.3 Remove `git-watcher-service.ts`. Verify with `fallow dead-code` that nothing it left is unused.

## 3. Guardrail and docs

- [ ] 3.1 `fitness:repository-changes` with a self-test, in `bun run lint` (D6). Verify that it fails on a sample import of the event bus.
- [ ] 3.2 Update `openwiki/architecture/agent-execution.md`: how to subscribe, and that a subscriber must also be able to do without notices. Verify its links resolve.

## 4. Integration

- [ ] 4.1 `bun run lint`, `bun run typecheck` and the runtime tests pass.
- [ ] 4.2 In an isolated instance, with an idle thread open: edit, stage and commit from a terminal, and see Changes, History and the thread list follow, as before.
