# Tasks

## 1. Storage and dependencies

- [x] 1.1 Pin `@dev.fast/whiteboard-document` 0.3.1 in `packages/server` and `@dev.fast/canvas` 0.6.0 in `packages/client` (exact versions); `bun install` succeeds and `bun run typecheck` passes
- [x] 1.2 Migration adding `version INTEGER NOT NULL DEFAULT 1` and `last_edit TEXT` to `artifacts` in SQLite and PostgreSQL, with the drizzle schemas of both dialects; the migration test runs on both and an existing form reads as version 1
- [x] 1.3 Add `board` to `ARTIFACT_TYPES` and the board read type (`id`, `threadId`, `title`, `version`, `document`, `lastEdit`, `createdAt`) to `contracts/artifacts.ts`; existing artifact contract tests pass

## 2. Server: board writes

- [x] 2.1 Board module in `server/services/artifacts/` with `BOARD_BLOCK_TYPES` and the write path of design D2/D3: parse the edit, refuse kinds outside the list, source anchors, `pins` and `whiteboard:` links, `applyEdit` with the id allocator, `documentSchema` + `checkReferences`, 512 KB and 2,000-version limits; unit tests cover each refusal of the spec (invalid actor, `code_peek`, step `source`, size, version cap) and an accepted insert of a node into a flow diagram
- [x] 2.2 Create and edit as compare-and-set on `version` with one re-apply on a lost race (design D4); a test runs two concurrent edits and asserts the spec's "Two edits at once" outcome, never a lost edit
- [x] 2.3 Refuse link creation for `board` artifacts; test the spec's "Link requested for a board"
- [x] 2.4 Save a `board:created` thread event on create (add the type to `ThreadEventType`) and emit `artifact:board_updated` `{ threadId, artifactId, version }` on each edit to the owner's room and the thread's stream room; tests assert both reach a sharee's socket and not an unrelated user's

## 3. Server: board reads

- [x] 3.1 `artifacts.board` procedure and port (design D5): owner, or `canUserViewThread` on the board's existing thread, else 404; tests for owner, `view` sharee, revoked share, deleted thread (owner reads, former sharee 404), another user 404
- [x] 3.2 The Artifacts view's list and delete stay owner-only and show boards; deleting a board answers 404 to a sharee's next read; tests for both
- [x] 3.3 Update `openwiki/architecture/agent-execution.md` (artifacts section) and the CLAUDE.md artifacts paragraph for the `board` type and its thread-based read rule

## 4. Runner: the agent's board commands

- [x] 4.1 Declare `data:create_board_artifact`, `data:edit_board_artifact`, `data:get_board_artifact` (`scope: 'refs'`, `sandbox: 'never'`) with samples; the data-operation catalog tests pass
- [x] 4.2 Server handlers reusing `artifactAgentRefusal` and requiring the board's thread to be the caller's (design D6); tests: another thread's board refused, read-only and sandbox refused
- [x] 4.3 `funny-artifact board create|edit|show` in `agent-artifact-command.ts`: files inside the working directory only, edit from a file or `-`, prints the target and child ids, non-zero exit with the reason on refusal; runtime tests drive the script against a fake data channel
- [x] 4.4 `skills/to-board/SKILL.md` with a generated reference from `componentReference(BOARD_BLOCK_TYPES)` and the edit operations, a regenerate script, and a test that fails when the committed file differs from the generated one and when its kinds differ from `BOARD_BLOCK_TYPES`

## 5. Client: drawing boards

- [x] 5.1 `components/board/BoardCanvas` lazy chunk: host rebuilt on light/dark change, `boardView` per version, `review-canvas-root`, `theme.css` scoped by rewriting its `:root` (design D9), lint exceptions only in this module; a test asserts the installed `theme.css` has only `@font-face` rules and one `:root`
- [x] 5.2 Compatibility test: every fixture document the server tests accept is drawn by `boardView` without throwing (shared fixtures of the v1 block kinds)
- [x] 5.3 `data/boards/` query keyed by artifact id over `artifacts.board`, refetching on an `artifact:board_updated` with a newer version; the WS handler and its test
- [x] 5.4 `BoardCard` in `render-items.ts` for `board:created`: title, version, open-in-tab, canvas mounted only near the viewport, "unavailable" on 404; `data-testid`s; tests for placement of two boards and the unavailable state
- [x] 5.5 `board` tool in the `TOOLS` catalog (singleton, threads and grid views) opened through the workbench controller from the card, following the same versions; workbench registry tests pass
- [x] 5.6 A test that `bg-accent` and the font variables of an element outside the board are unchanged after a board was drawn and unmounted (spec "Board opened, then closed")

## 6. Integration

- [x] 6.1 `bun run lint`, `bun run typecheck` and the affected test suites pass; the client build keeps the canvas out of the initial chunks (checked on the build output)
- [x] 6.2 E2E on a `dev:instance`: an agent with the `to-board` skill draws a board with a sequence and a flow diagram, the owner and a `view` sharee watch it appear live in both themes, the workbench tab follows it, the share is revoked and the sharee loses it, the thread is deleted and the owner still finds it in Artifacts; screenshots kept with the change
- [x] 6.3 Remove the throwaway prototype (`components/prototype-whiteboard/`, its route in `main.tsx`) before the change lands
