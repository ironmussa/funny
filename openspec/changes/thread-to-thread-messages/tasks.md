## 1. Storage and state machine

- [x] 1.1 Add `thread_messages` (sqlite + pg schemas, migration in `db/migrate.ts`) and `threads.accepts_thread_messages` (default 0); verify with the server test DB built from real migrations (`createTestDb`) in a repository test that inserts and reads a row.
- [x] 1.2 Declare the `thread_messages` transitions in one table with a pure `nextThreadMessageState` and compare-and-set writers (`held→delivering`, `held→discarded`, `delivering→delivered|held|failed`); unit tests cover every legal and illegal transition and the two-tab double send (one wins, the other gets "already sent"); add the machine to `docs/architecture/state-machines.md`.

## 2. Server: accept a message

- [x] 2.1 `services/thread-messages/` service `send({ runnerId, runnerOwnerId, fromThreadId, target, content, chainDepth })`: resolves the target (id or funny link), authorizes (same owner; not self, archived, read-only, external; sender runs on the asking runner, sandbox runner only for its own thread), checks length, chain depth ≤ 3, ≤ 5 held per receiver and ≤ 20 per sender per hour, and stores `held` (always for a sandbox sender) or `delivering`; returns `Result`. Tests for each refusal in the spec, including a shared thread answered as not found.
- [x] 2.2 Data channel type `data:send_to_thread` in the runner protocol, its handler in `data-message-handlers.ts` and its rule in `DATA_SCOPE_RULES`; test that a runner asking for a thread it does not run is refused and nothing is stored.

## 3. Server: deliver, release, discard

- [x] 3.1 Move the follow-up delivery (`postToThread` + sandbox wake) behind a shared server helper used by the factory and by thread messages (factory tests still pass); deliver `{ content, threadMessage: { id, fromThreadId, fromTitle } }` as the owner; on success `delivered`, on an offline runner or a sandbox that does not wake back to `held` with `failure`; on a deleted or archived receiver `failed`. Tests with a fake runner port: delivered, offline (stays held, no other runner called), receiver archived.
- [x] 3.2 tRPC group `threadMessages` in `@funny/api` with server ports: `listHeld`, `send`, `discard`, `setDirect`, all `threadProcedure('owner')` on the receiver; realtime `thread:message_held` / `thread:message_decided` to the owner only; add the group to `MIGRATED_GROUPS`. Tests: a steer sharee gets 404 on every procedure and receives no event.
- [x] 3.3 Record one `thread-message` activity per message in `server-activities.ts` (running while held or delivering, succeeded on delivered or discarded with the outcome, failed when the receiver is gone); test the three endings.

## 4. Runtime: tool and attributed follow-up

- [x] 4.1 `funny_send_to_thread(thread, message)` next to `funny_read_thread` (sender and user from the tool context, chain depth from the running turn), returning held / sent / the refusal as text; add it to the `funny` server's instructions; tests in `agent-thread-tools.test.ts` with a fake data channel.
- [x] 4.2 `POST /api/threads/:id/message` accepts `threadMessage`: stores the user message (and its queue row while queued) with `author = thread:<fromThreadId>`, prefixes the agent's prompt with the sender line, gives the turn it starts `chainDepth + 1`, and never routes it as a tool approval or question answer; tests for idle (starts a turn), busy (queued, then delivered with its author), and the prefix.

## 5. Client

- [x] 5.1 `data/thread-messages/` (query + actions for list, send, discard, setDirect; WS handlers) and held-message cards above the composer of the receiving thread (sender title and link, send / discard, failure shown), with `data-testid`s; component tests for send, discard and the failure text.
- [x] 5.2 A "from thread <title>" chip on delivered messages (one helper reads the `thread:` author marker) and the direct-messages switch in the thread's ⋮ menu; component tests; activity rows render the new kind.
- [x] 5.3 i18n keys in en / es / pt for every new string.

## 6. Docs and integration

- [x] 6.1 Document the tool and its limits in `openwiki/architecture/agent-execution.md` and the `funny` MCP section of `CLAUDE.md` (owner-only, held by default, attribution, limits).
- [x] 6.2 End-to-end on a local funny: thread A sends to thread B (held, then sent, B runs with its own permission mode and shows A's chip); a direct-messages thread receives at once; a four-hop ping-pong is refused; the activity panel lists each message. `bun run lint` and `bun run typecheck` pass.
  - 2026-12-13, Codex `gpt-5.6-terra` on an isolated instance: A's message was held in B, sent by the owner, and B ran it under its own `plan` mode with `author = thread:<A>`; with direct messages on, B3 received A's message at once; the activity panel lists each message (`thread.message`, 5 rows); `bun run lint` and `bun run typecheck` pass. The first send found a bug: the receiver had ended its turn but kept a warm Codex process, so `isAgentRunning` queued the message and nothing drained it. A thread message now waits only while a turn is open (`isTurnOpen`) or the agent waits on a question (regression test in `thread-service-messaging.test.ts`). The four-hop ping-pong could not be driven with real agents: Codex refuses to act on instructions relayed from another thread (as the preamble asks), so no chain passed depth 1; the server's refusal of depth 4 is covered by `thread-message-service.test.ts`.
