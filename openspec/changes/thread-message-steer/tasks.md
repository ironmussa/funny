# Tasks

## 1. Agent process and orchestrator (`packages/core`)

- [x] 1.1 `steerLiveTurn`, `liveTurn` and `replaceLive` in the orchestrator, with tests
- [x] 1.2 Claude: steer any live turn; the cut turn's result is not published, with tests

## 2. Contract

- [x] 2.1 Modes, outcome and queue reasons in `@funny/shared/contracts/thread-messages`
- [x] 2.2 `mode` in `runner.v2` `SendToThread` and in the `data:send_to_thread` operation

## 3. Runner

- [x] 3.1 `thread-message-plan.ts`: what a message does in the receiver, with tests
- [x] 3.2 Chain depth of a redirected turn; checkpoint of the saved message
- [x] 3.3 `mode` and the outcome's text in `funny_send_to_thread`, with tests

## 4. Server

- [x] 4.1 Mode check (known, spawned pair), with tests
- [x] 4.2 Delivery waits up to 8 s and returns the outcome; a released message is `queue`, with tests
- [x] 4.3 Older runner's answer, with tests

## 5. Docs and checks

- [x] 5.1 `packages/server/CLAUDE.md` and openwiki
- [x] 5.2 `bun run lint` and `bun run typecheck`
- [x] 5.3 E2E on `dev:instance` (Claude Haiku, 2026-12-31): a parent steers, interrupts and queues to a child in the
      middle of a turn; a `steer` to a thread it did not spawn is refused
