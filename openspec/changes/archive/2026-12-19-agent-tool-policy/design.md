# Design

## Context

See proposal.md for the motivation. What shapes the approach:

- **Two places decide what an agent can do.** What it is _offered_: the MCP servers and tool groups assembled per start in `runtime/services/agent-startup/` (`resolveAgentTooling`, `withWatchMcpServer`, `withBrowserMcpServer`, `withDesktopMcpServer`, `loadProjectMcpServers`). What it may _call_: the Claude SDK's `allowedTools` / `disallowedTools`, then `preToolUseHook` in `core/agents/sdk-claude.ts`, where a read-only thread is decided by the pure `readOnlyDenial` before any saved rule.
- **The runner has no database.** A thread row reaches it over the data channel; the owner's profile too (`getServices().profile.getProfile`, already read at start for the desktop preference).
- **Per-tool permissions never reach the runner.** `user_profiles.toolPermissions` is read only by the browser (`deriveToolLists` in `settings-store.ts`), which sends `allowedTools` / `disallowedTools` with thread creation and with each follow-up. `wakeAgent` (`agent-job-manager.ts`) passes none; a watcher's `sendMessage` passes none; the queue stores the lists of the message that was queued.
- **A sub-agent runs in the agent's process**, so its calls pass the same `preToolUseHook` (the read-only design relies on this).
- **Threads are created in several places**: the browser (`POST /api/threads`), `funny_spawn_thread` (`server/services/agent-spawn-thread.ts`), automations and the factory (`startThreadOnRunner`), the public API (`POST /api/v1/threads`). All end in the runner's `thread-service/create-*.ts`.

## Goals / Non-Goals

**Goals:**

- One stored value per thread decides its tools at every start, read by the runner, not sent by a caller.
- The Orchestrator policy holds: no file edit, no command, no tool of another server, sub-agents included, saved rules included.
- Nothing changes for a thread whose owner never touched the tool permissions.

**Non-Goals:**

- A general capability model or user-defined policies. Two policies are constants; the stored shape leaves room for more.
- Replacing `threads.read_only` or `AUTOMATION_DISALLOWED_TOOLS`. They keep their own branches; a later change may express them as policies.
- Holding Codex or any other provider to the Orchestrator policy.

## Decisions

### 1. The policy is one JSON column on the thread

`threads.tool_policy` (text, nullable): `{ "id": "default" | "orchestrator", "allowedTools": string[], "disallowedTools": string[] }`. Null means "a thread from before the change": the runner then builds the Default policy from the owner's profile at each start (today's effective behavior, minus the browser as the source).

The copy holds the resolved lists, not only the id, because the user chose copy semantics for Preferences: the Default policy of a thread is its owner's permissions _at creation_. For Orchestrator the lists are empty and the id selects the constant; a later edit of the constant therefore does reach existing orchestrator threads. That is intended: the constant is funny's definition of the policy, not the user's data, and a fix to it (a tool that should have been refused) must apply at once.

_Alternative considered:_ a `tool_policies` table with a foreign key. Rejected for this change: there is nothing to list or edit yet, and a reference contradicts the copy the user asked for.

### 2. The runner resolves the copy at creation, from the stored profile

`thread-service/create-*.ts` calls one function, `resolveToolPolicy(userId, requestedId)`, which reads the owner's `toolPermissions` through the profile service and returns the value to store. The `allowedTools` / `disallowedTools` of the creation request are ignored (kept in the schema for old browsers, dropped by the runner).

A failed profile read at creation fails the creation: a thread stored with a wrong policy would be wrong for its whole life. (At start, for a legacy thread with a null policy, a failed read starts the agent with no allowed list, i.e. everything asks: the safe side.)

_Alternative considered:_ resolve on the server before proxying. Rejected: creation is runner-proxied, and the runner already persists the thread row; a second writer of the same row is what `state-machines.md` warns against.

### 2b. A creator on the server still sets lists for a start, as `toolOverride`

Found while implementing: "the request's lists are dropped" cannot be the whole rule, because the server's own creators restrict a start through the same two fields (`AUTOMATION_DISALLOWED_TOOLS`, `REVIEWER_DISALLOWED_TOOLS`, a factory step's `allowed_tools` / `denied_tools`, on creation and on follow-ups). The runner cannot tell their body from a browser's.

So the two are separated by field. `allowedTools` / `disallowedTools` at the top of a body are a browser's and are never used. A creator on the server sends `toolOverride: { allowedTools?, disallowedTools? }`: `startThreadOnRunner`, `postThreadFollowUp` and the factory's sandbox launch convert their body with `withToolOverride` (`@funny/shared/tool-policy`), so no creator changes. The server refuses `toolOverride` on a browser's request (thread creation, `POST /:id/message` in `refuseForgedThreadMessage`, the sandbox retry), like it refuses `threadMessage`; a steer sharee's delegated fields never include it.

The override applies to that start only, on top of the policy (`effectiveToolLists`): its denied list adds to the policy's, its allowed list replaces the policy's allowed list, and nothing in it allows a tool the policy denies or an orchestrator refuses. It is not stored on the thread; a queued follow-up keeps it in the queue row, as before.

_Alternative considered:_ treat any request list as narrowing only. Rejected: a factory step's `allowed_tools` may allow a tool the Default list asks for, and the spec says a browser's lists neither widen nor narrow.

### 3. One function turns a thread into what a start runs with

`thread-context.ts` gains `toolPolicyOf(thread)` (the parsed column, or null) and the predicates the offering code needs (`offersBrowser`, `offersDesktop`, `offersProjectMcp`, `offersCommandTools`), next to the existing `canUse*`. Call sites use the predicates; none reads `tool_policy` directly (same rule as `isScratch`).

`startAgent`'s `allowedTools` / `disallowedTools` parameters stop being caller-supplied: the agent runner computes them from the thread (`effectiveToolLists(thread, profile)`), then `augmentAllowedToolsWithRules` adds the saved "always allow" rules as today. This is what makes a watcher's or a command's wake equal to the owner's message. `approveToolCall` keeps adding the approved tool for the restart it triggers, on top of the thread's lists.

### 4. The Orchestrator policy is enforced in both places

Offered (`agent-startup/`):

| Server / group                                                                                                                                                                                                                                  | Orchestrator |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `funny`: `funny_spawn_thread`, `funny_read_thread`, `funny_thread_changes`, `funny_search_threads`, `funny_send_to_thread`, `funny_thread_set_stage`, `funny_watch`, `funny_factory_*`, `funny_issue_*` (added by `project-orchestrator-tools`) | offered      |
| `funny`: `funny_run_command`, `funny_stop_command`, `funny_run_checks`, `funny_move_to_worktree`, `funny_request_secret`, `funny_automation_*`                                                                                                  | not listed   |
| `funny_browser`, `funny_desktop`                                                                                                                                                                                                                | not added    |
| project and user MCP servers (`loadProjectMcpServers`)                                                                                                                                                                                          | not loaded   |

The `funny` server's grant (`grantAgentMcpHttp`) already carries flags per tool group (`scheduledWakes`, `factoryTools`, `automationTools`, `secretRequests`); it gets one more, `commandTools`, and the orchestrator's grant turns the last three off. A tool that is not listed cannot be called even if the model names it.

Called (`core/agents/`): a pure `toolPolicyDenial(policyId, toolName)` next to `readOnlyDenial`, called in `preToolUseHook` right after the read-only branch and before the saved-rule and permission-mode logic. For `orchestrator` it allows a fixed set (`Read`, `Glob`, `Grep`, `WebSearch`, `WebFetch`, `AskUserQuestion`, `TodoWrite`, `ToolSearch`, `Skill`, `Agent` / `Task`, `ExitPlanMode`, and `mcp__funny__*`) and refuses everything else with: "This thread only orchestrates: it starts threads and follows them. Start a thread for this work with funny_spawn_thread." An allowlist, not a denylist of `Edit`/`Write`/`Bash`: a tool added to the SDK tomorrow is refused by default.

The built-in tools are refused in the hook rather than removed with `disallowedTools`, so the model gets the reason and the redirection instead of a missing tool it works around.

_Alternative considered:_ only `disallowedTools`. Rejected: no message to the model, and it does not cover an MCP tool of a server a plugin adds.

### 5. Only Claude runs a restricting policy

The check sits where `READ_ONLY_PROVIDERS` is checked: an Orchestrator thread on a provider not in `TOOL_POLICY_PROVIDERS` (`['claude']`) fails to start with a thread-visible error. Codex has no per-call hook of ours; its read-only profile restricts the filesystem and network, which is a different thing from "no command at all". The new thread form disables Orchestrator for other providers with the reason.

### 6. The system prompt block

`agent-startup/system-prefix.ts` adds an `[ORCHESTRATOR]` block for the policy: plan first; one thread per task, with a brief that stands alone (goal, files, how to verify, what to report); follow with `funny_read_thread` and `funny_watch`; ask the owner with `AskUserQuestion`; anything that needs a command or an edit goes to a thread. The block is instruction, the hook is enforcement; the spec's guarantees rest on the hook only.

### 7. A secret is asked for by the thread that uses it

The orchestrator does not get `funny_request_secret`. A thread it starts has the tool under its Default policy and asks its owner itself. Besides keeping the orchestrator to orchestration, this is the only arrangement that works for a `file` delivery: the file is written under the asking thread's own `$FUNNY_SECRET_FILES_DIR`, which another thread does not read. The `[ORCHESTRATOR]` block says so, so a brief tells the child to ask for what it needs.

### 8. Spawned threads and the other creators

`funny_spawn_thread`, automations, the factory and the public API send no policy, so the runner stores Default from the owner's profile. Nothing passes the parent's policy to the child. The factory's and automations' own restrictions (`readOnly`, `AUTOMATION_DISALLOWED_TOOLS`) keep applying on top, unchanged.

### 9. Client

The compose form gets a policy select beside the mode select (`toolPolicy` in the creation body; default omitted). The thread header shows a `LabelBadge` "Orchestrator" (a word to read, normal font). `deriveToolLists` stays for the Preferences screen's own display; follow-up sends stop including the lists. The tool permissions section gets one line: changes apply to threads created from now on.

## Risks / Trade-offs

- [An orchestrator without Bash cannot read issues or pull requests with `gh`] → It can ask a spawned thread, and the factory tools list runs. The acceptance run (tasks, group 7) records what it asked for and could not do; a read-only way to list issues is a follow-up decided from that record, not guessed now.
- [Preferences changes stop applying to existing threads] → Stated in the Preferences screen and in the docs. A user who wants a running thread changed has no control for it in this change; if that turns out to matter, a "refresh policy from Preferences" action on the thread is small and additive.
- [The orchestrator spawns many threads] → `funny_spawn_thread` keeps its existing limits; this change adds none. The acceptance run counts the threads the orchestrator starts.
- [A spawned thread has more permissions than its parent] → Intended and stated in the spec. The child is the owner's thread under the owner's own Preferences, exactly what `funny_spawn_thread` creates today from any thread.
- [Old runner, new server] → an old runner ignores the column, so an Orchestrator thread on it would run unrestricted. Decided with the owner: every runner is updated with this change, so no capability negotiation is added. The deploy order below puts the runner first.
- [New runner, old server, between the two deploys] → the old server still sends its creators' lists at the top of the body, which the new runner ignores: an automation or a factory role runs without its extra denied list until the server is deployed. Both are read-only threads, enforced by the runner on its own; a factory step's `allowed_tools` / `denied_tools` are not applied in that window. Deploy the server right after the runner.
- [A sandbox thread] → its row is created by the server, which stores no copy: it runs as a thread from before the change (its owner's permissions at each start) and cannot be an orchestrator in this change.
- [`Skill` is allowed] → a skill is instructions, and what it tells the agent to run is refused by the hook like any other call.

## Migration Plan

1. One migration adds `threads.tool_policy` (nullable) in both dialects. No backfill: null is the legacy Default.
2. Deploy the runner, then the server (the client that offers Orchestrator comes with the server; see the old-runner risk).
3. Rollback: revert the runner. The column stays, unused; no data to undo.
