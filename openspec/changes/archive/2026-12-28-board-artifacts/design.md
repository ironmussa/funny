# Design

## Context

See proposal.md for why. The pieces this builds on:

- **Artifacts** (openspec `form-artifacts`): `artifacts` row (`user_id`, `project_id`, `thread_id`, `type`, `title`, `content` JSON), `ARTIFACT_TYPES` in `@funny/shared/contracts/artifacts`, the service in `server/services/artifacts/`, the `artifacts` tRPC group, the Artifacts view. `thread_id` is a plain column: deleting a thread leaves its artifacts.
- **The agent's command**: `runtime/services/agent-artifact-command.ts` writes a `funny-artifact` script that posts to a loopback route with a per-thread token; the route asks the server over the data channel (`ARTIFACT_OPERATIONS` in `runner-data-operations/artifacts.ts`, `sandbox: 'never'`); the server checks `artifactAgentRefusal` and acts as the thread's owner. `canUseArtifactCommand` keeps the token out of read-only and sandbox threads.
- **Timeline cards**: thread events (`ThreadEventType`, `saveThreadEvent`) rendered by `lib/render-items.ts`, as `worktree:created` is.
- **Live delivery to a shared thread**: the owner gets events through the `user:` room, sharees through the thread's stream room (`threadStreamRoom`), joined on `thread:open` after `canUserViewThread`, left on revocation (`thread-access-revocation.ts`).
- **Whiteboard packages**: `@dev.fast/whiteboard-document` 0.3.1 exports `documentSchema`, `checkReferences`, `editSchema`, `applyEdit(document, edit, allocate)`, `summarizeEdit` (the `lastEdit` the canvas animates), `componentReference(types)` and `publishedEdits(types)`. `@dev.fast/canvas` 0.6.0 exports `readOnlyHost`, `boardView(snapshot)`, `WhiteboardProvider`, `Whiteboard`.
- **Prototype findings** (commit `c13629207`): the canvas draws in both themes with no errors; `canvas.css` is wrapped in `@scope (.review-canvas-root)`; `theme.css` declares `--accent`, `--font-sans`, `--font-mono`, `--diff-added`, `--diff-removed` on `:root` and turned funny's `bg-accent` transparent app-wide until scoped; `readOnlyHost`'s theme is fixed for its life; on open about 1.3 MB JS (0.42 MB gzip) and 205 KB CSS, then per-block lazy chunks (ELK twice, about 1.4 MB each; three.js; d3; KaTeX).

## Goals / Non-Goals

**Goals:**

- Reuse Whiteboard's document format, validator and edit operations unchanged, so the canvas draws exactly what the server accepted.
- One reader rule for boards, derived from the thread, checked on every read.
- No cost to users who never open a board: nothing of the canvas in the initial bundle, nothing loaded for a board card scrolled out of view.

**Non-Goals:**

- Version history or rewinding a board (only the current version and its last edit are kept).
- Editing by a person, comments on a board, images, source anchors and peeks, links between boards.
- Rendering on the server or in client-gpuix; the mobile layout shows the card with the canvas and no workbench tab.

## Decisions

### D1. A board is an artifact type, not a table of its own

`board` joins `form` in `ARTIFACT_TYPES`, as the artifacts rule asks (one table, a content schema per type). A thread-owned table was considered: it would make "dies with the thread" automatic, but the user chose claude.ai's behavior (the artifact outlives its chat), which artifacts already have, and it would duplicate ownership, listing and deletion. The cost is a per-type read rule (D5).

### D2. Validation runs on the server with Whiteboard's own package

`@dev.fast/whiteboard-document` is a dependency of `packages/server` only. It brings mdast and micromark, which the client must not load through `@funny/shared` subpaths, and the client does not need it: `boardView` validates again before drawing. A board write: parse the edit with `editSchema`, refuse block kinds outside the v1 list and any source anchor or board link (D3), `applyEdit` on a copy of the current document with an id allocator, `documentSchema.parse` + `checkReferences` on the result, size check, then the compare-and-set of D4. Errors are the package's `ReviewInputError` / zod messages, passed back as the command's output.

Both Whiteboard packages are pinned to exact versions, and a client test draws, with `boardView`, every fixture document the server's tests accept, so an upgrade of one without the other fails CI instead of breaking boards.

### D3. The v1 block list is an allowlist in one place

`BOARD_BLOCK_TYPES = ['markdown', 'code', 'divider', 'section', 'callout', 'sequence', 'flow_diagram']` in the server's board module. The same list feeds `componentReference(types)` and `publishedEdits(types)` for the skill (D7), the server's refusal, and the client test fixtures. Source anchors are refused by walking the written element: a step's `source`, a flow node's non-empty `attachments`, any `pins`, and Markdown links whose destination starts with `whiteboard:` (`linkDestinations` of the package). `image`, `code_peek`, `trace_quote`, `call_stack_diff`, `database_lens`, `software_map`, `animation` and `clip` need host resources or the code; they come with the peeks phase. This also keeps three.js (animation) unloaded in v1. The generic `diagram` block of Whiteboard's master is not in the published validator 0.3.1, so it waits for a release.

### D4. Versions are a counter on the artifact row, written by compare-and-set

Two columns on `artifacts`: `version INTEGER NOT NULL DEFAULT 1` and `last_edit TEXT` (the `summarizeEdit` JSON), with `content` holding the current document. A write is `UPDATE artifacts SET content = ?, version = version + 1, last_edit = ? WHERE id = ? AND version = ?`, row count checked. On a lost race the server re-reads, re-applies the edit to the new current document once (edits address elements by id, so most still apply), and refuses on a second loss or when the re-applied edit is invalid. This is the repo's state-machine rule (computed from the stored row, written by compare-and-set). A versions table was rejected: v1 needs only the last edit to animate, and full documents per version reach 2,000 × 512 KB per board.

Ids: the allocator gives `<prefix>-<8 random base36>`, unique within the document (retry on collision). The command prints the target id and the ids of any written children, so the agent can address its next edit.

### D5. Reading a board: owner, or a viewer of its live thread

A new procedure `artifacts.board({ id })` (a `resourceProcedure` whose port authorizes from the id before validating the input): the owner always; otherwise the artifact must be a `board`, its `thread_id` must name an existing thread, and `canUserViewThread(user, threadId)` must hold; anything else is 404. Checked on every call, so a revoked share or a deleted thread takes effect on the next read. The existing artifact procedures (list, delete, links) stay owner-only; link creation refuses `board` artifacts. Answer: `{ id, threadId, title, version, document, lastEdit, createdAt }`.

### D6. The agent's commands and data operations

`funny-artifact board create --title <t> [<document.json>]`, `funny-artifact board edit <board-id> [<edit.json> | -]`, `funny-artifact board show <board-id> [--out <dir>]` (writes `board-<id>.json`). Files must resolve inside the thread's working directory, as for forms. Three data operations in `runner-data-operations/artifacts.ts`, `scope: 'refs'`, `sandbox: 'never'`: `data:create_board_artifact`, `data:edit_board_artifact`, `data:get_board_artifact`. The server handler reuses `authorizedThread` (`artifactAgentRefusal`) and, for edit and show, requires `artifact.thread_id === threadId` (a board of the same owner's other thread is refused, so a thread cannot rewrite what another thread drew). Body limit: 512 KB plus envelope.

### D7. The `to-board` skill is generated and checked

`skills/to-board/SKILL.md`: when to draw a board (explaining a flow, a design, a review), the commands of D6, and a generated section from `componentReference(BOARD_BLOCK_TYPES)` and the edit operations. A script regenerates the section; a test fails when the committed file differs from the generated one, so a package upgrade cannot leave the agent with a stale reference. The skill is offered where `to-form` is (eligible threads only).

### D8. Timeline entry and live versions

On create the server saves a thread event `board:created` `{ artifactId, title }` with `saveThreadEvent` and emits it like other thread events, to the owner's room and the thread's stream room. `render-items.ts` turns it into a `BoardCard` at its time. On each accepted edit the server emits `artifact:board_updated` `{ threadId, artifactId, version }` to the same two rooms; the client's board query (`data/boards/`, keyed by artifact id) refetches when the version is newer than the one it holds. Notices instead of full documents keep the socket payload small; a client that missed versions draws the latest with its last edit, which is the only loss.

### D9. One client module draws boards

`components/board/` owns everything that touches the canvas:

- `BoardCanvas` (lazy chunk): `readOnlyHost({ theme })` rebuilt when `isLightTheme(resolvedTheme)` changes (the host's theme is fixed for its life), `boardView(snapshot)` per version so `lastEdit` animates, rendered in a `review-canvas-root` element.
- Theme isolation: `canvas.css` imported as is (already `@scope`d); `theme.css` imported `?inline` with its `:root{` rewritten to `.review-canvas-root{` and injected once. A test reads the installed `theme.css` and fails if it has any rule other than `@font-face` and that one `:root`, so an upgrade that adds a global rule is caught. Their tokens are left as is in v1 (the canvas keeps its own look, as in the prototype); mapping funny's tokens onto `--vscode-*` is a later polish.
- `BoardCard` in the conversation: title, version, open-in-tab button; mounts `BoardCanvas` only once the card is near the viewport (IntersectionObserver), with a fixed-height placeholder before, so a long thread with boards loads nothing until one is seen.
- The lint exceptions (`shadcn/no-unknown-classes` for `review-canvas-root`, `shadcn/no-inline-styles` for the injected theme) live only in this module, with their reason.

### D10. A `board` tool in the workbench

A singleton `board` tool in `TOOLS` (`lib/tool-panels/registry.ts`), accepted by the threads and grid views, showing the board last opened from a card (its id in the tool's state), larger, with the same live versions. Opened only through the workbench controller (`openTool`).

## Risks / Trade-offs

- [Whiteboard is 0.x and may change formats] → exact pins, the server-accepts/client-draws fixture test (D2), the generated-skill test (D7), the theme.css guard (D9).
- [Bundle: 1.3 MB on first draw, ELK twice] → lazy chunk, near-viewport mounting; report the duplicate ELK upstream; v1 block list avoids three.js.
- [Agent-written text drawn in the UI] → the canvas renders Markdown as safe Markdown and escapes text; no images, no `whiteboard:` links in v1; external links open like other links in funny.
- [A sharee sees what the agent drew forever while the share lasts, including after the owner thinks it gone] → same as the thread's messages; deleting the board removes it at once for everyone.
- [Edits racing on one board] → compare-and-set with one re-apply (D4); boards are written by one agent, so races are rare.
- [A forked thread's copied timeline entry names a board of the parent thread] → read through D5; a viewer of the fork who cannot view the parent sees the card as unavailable.

## Migration Plan

1. Migration (SQLite and PostgreSQL): `ALTER TABLE artifacts ADD COLUMN version INTEGER NOT NULL DEFAULT 1`, `ADD COLUMN last_edit TEXT`. Forms keep version 1.
2. Deploy the server before the runner. A runner with the board subcommands against an old server gets the existing "does not serve artifacts yet" refusal from the unknown operation.
3. Rollback: an older server ignores the new columns; it would list `board` rows in the Artifacts view as an unknown type, so the rollback hides type `board` in the list or deletes those rows.

## Open Questions

- Whether the workbench tab should keep several boards as tabs (multi-instance tool) once threads hold many boards; v1 is a singleton.
