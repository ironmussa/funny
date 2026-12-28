# Proposal

> **Removed.** Pull request #671 (commit 840eb3753) removed this feature after it was built. The change is archived as history: its spec deltas were not synced to `openspec/specs/` on purpose, since they describe something that no longer exists.

## Why

A thread's agent explains a design or a change only in prose, Markdown tables and Mermaid blocks. Whiteboard (`devdotfast/whiteboard`, MIT) draws reviews as boards — sequence diagrams, flows, decision notes — and publishes its renderer as `@dev.fast/canvas` and its document schema and validator as `@dev.fast/whiteboard-document`. A prototype (branch `funny/este-proyecto-podemos-integrarl-con-funn-hDBUh8`, commit `c13629207`) drew a hand-written board inside funny in both themes with no errors. Funny should use Whiteboard as a drawing engine only, and keep everything else (storage, what an agent may write, who may see it, where it shows) in funny, so a board lives inside the thread that made it and is seen by whoever can see that thread.

## What Changes

- A second artifact type, `board`, beside `form`: its content is a Whiteboard document, validated on every write with `@dev.fast/whiteboard-document`.
- Board artifacts are versioned: every edit is stored as a new version with the edit that produced it, so the canvas can animate it.
- A thread's agent creates and edits boards with the existing `funny-artifact` command (new `board` subcommands), one block or one diagram unit at a time. Read-only and sandbox threads keep having no command.
- Whoever can view the board's thread can read it, including a sharee; once the thread is gone the board stays, visible only to its owner in the Artifacts view, who may delete it. A board has no public link.
- The conversation shows a live card where the agent created a board; the card opens the board in a workbench tab. Both draw it with `@dev.fast/canvas` in read-only mode, lazy-loaded, in the active theme.
- A `to-board` skill teaches the agent the block format, generated from `componentReference()` of the document package.
- Not in this change: source anchors and code peeks (`whiteboard:source/...` links resolved on the runner), editing a board by hand, and Whiteboard's MCP, review server, desktop app and shares.

## Capabilities

### New Capabilities

- `board-artifacts`: board artifacts drawn with Whiteboard's renderer — the board type and its validation, versions, the agent's board commands, read access through the board's thread, and the board card and workbench tab.

### Modified Capabilities

- `form-artifacts`: the requirement "Artifacts are typed and belong to their creator" names `form` as the only type and makes every artifact visible only to its creator; it changes to allow the `board` type and the thread-based read access defined by `board-artifacts`.

## Impact

- **Dependencies:** `@dev.fast/canvas` 0.6.0 in the client (pinned; peer `@tiptap/pm` already present) and `@dev.fast/whiteboard-document` 0.3.1 in the server (pinned; zod, mdast and micromark).
- **Shared:** `contracts/artifacts.ts` (`ARTIFACT_TYPES`, the board read type), a migration adding a version and a last edit to `artifacts` (SQLite and PostgreSQL), three board data operations in `runner-data-operations/artifacts.ts`, a `board:created` thread event type and a board update socket event.
- **Server:** `services/artifacts/` (board writes, versions, thread-based reads), the `artifacts` tRPC group (board read by thread access), a realtime board event to the thread's owner and stream room.
- **Runtime:** `agent-artifact-command.ts` (board subcommands), a `to-board` skill.
- **Client:** a board card in the message stream, a `Board` tool in the workbench catalog, the Artifacts view listing boards, a lazy chunk of about 1.3 MB JS (0.42 MB gzip) plus 205 KB CSS on first open and up to about 6.7 MB more loaded per block kind.
- **Lint:** the canvas needs its `review-canvas-root` class and its scoped theme stylesheet, which the shadcn lint rules refuse today; they get one declared exception in one module.
