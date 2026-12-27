# How a live agent run actually executes

This traces what happens when a user sends a message to a thread in the running app (client + server + runner) — as opposed to the standalone issue-to-PR automation covered in [integrations/extensions-and-services.md](../integrations/extensions-and-services.md). Everything on this page lives in `packages/runtime`, `packages/core`, `packages/shared`, and `packages/client`; `packages/harness` does not take part in it.

## Sequence

```mermaid
sequenceDiagram
    participant Client as packages/client
    participant Server as packages/server (coordinator)
    participant Runtime as packages/runtime (runner)
    participant Orchestrator as core/agents/orchestrator.ts<br/>(AgentOrchestrator)
    participant Process as provider process<br/>(sdk-claude.ts / *-acp.ts / llm-api-process.ts)

    Client->>Server: POST /api/threads/:id/message
    Server->>Server: HTTP handler calls RunnerRequestPort
    Server->>Runtime: framed operation over authenticated runner.v2 gRPC
    Runtime->>Runtime: services/thread-service/messaging.ts, thread-manager.ts
    Runtime->>Orchestrator: agent-runner.ts instantiates AgentOrchestrator
    Orchestrator->>Process: process-factory.ts picks provider class, spawns subprocess
    Process-->>Orchestrator: streamed events (assistant text, tool calls, tokens)
    Orchestrator-->>Runtime: agent-event-router.ts
    Runtime->>Runtime: agent-lifecycle.ts / agent-state.ts / agent-message-handler.ts persist state
    Runtime->>Runtime: ws-broker.ts broadcasts
    Runtime-->>Server: RunnerEventPublisher streams event over runner.v2 gRPC
    Server->>Server: BrowserEventSink selects owner/sharee rooms
    Server-->>Client: Socket.IO event (agent:message / agent:status / agent:tool_call), filtered per user
```

## Step by step, with files

1. **Client → Server.** The client sends a follow-up or new message through the REST API; `packages/server` is the single entry point for all client requests and owns persistent state (users, projects, threads, messages).
2. **Server → Runner.** Presentation code asks `RunnerRequestPort` for the user-scoped runner; `GrpcRunnerRequestAdapter` translates that transport-neutral request into the framed tunnel stream. **This routing is a hard security boundary** — a request is never routed to a different user's runner, even if that runner happens to be online. The one deliberate exception is _steer-share delegation_ (see [domain/threads-and-worktrees.md](../domain/threads-and-worktrees.md)), which crosses this boundary only through a fixed route allow-list in `packages/server/src/middleware/proxy.ts`.
3. **Runner receives the request.** `packages/runtime/src/services/thread-service/messaging.ts` and `thread-manager.ts` handle the incoming message.
4. **Agent process is spawned.** `packages/runtime/src/services/agent-runner.ts` imports `AgentOrchestrator` and `defaultProcessFactory` directly from `@funny/core/agents` (`packages/core/src/agents/orchestrator.ts` — described in its own docstring as a "portable agent lifecycle manager" that owns process creation and start/stop/resume).

   **The launch plan.** `AgentLifecycleManager` (`runtime/services/agent-lifecycle.ts`) loads what a start needs (context recovery, the agent profile, tooling, the GitHub token, the read-only start, project secrets, the variables funny sets, the factory's git configuration) and runs the effects (workspace, status, run span, profile record). What the orchestrator gets is decided by one pure module, `agent-startup/launch-plan.ts`: `planWorkspace` (cwd and its preparation) and `planLaunch` (environment, tools, session, run flags, permission-hook inputs). The environment is built in layers, each over the ones before: project secrets → the variables funny sets → the agent profile → the factory's `GIT_CONFIG_*` (appended after the entries already there, only for a factory thread that writes) → what a read-only start adds. A secret never replaces a variable funny or the profile sets. The order is stated as a table in `agent-startup-launch-plan.test.ts`; change it there, never at a call site.

5. **Provider selection.** `AgentOrchestrator` asks `process-factory.ts` for a concrete process implementation based on the thread's configured provider: `sdk-claude.ts` for Claude, `codex-process.ts` for Codex (over `codex app-server`), `gemini-acp.ts` / `cursor-acp.ts` / `opencode-acp.ts` / `grok-acp.ts` / `generic-acp.ts` for Agent-Client-Protocol CLIs, or `llm/llm-api-process.ts` for generic LLM-API providers. A provider funny removed (`RETIRED_PROVIDERS` in `packages/shared/src/models.ts`: Deep Agent) keeps its threads readable under its name and refuses every start with a thread-visible reason (`retiredProviderProblem`), never another provider. `generic-acp.ts` resolves its spawn command from `packages/shared/src/provider-manifest*.ts` (the pluggable provider-config system).
6. **Events flow back.** The spawned process streams assistant text, tool calls, and token counts through `agent-event-router.ts`. `RunnerEventPublisher` sends them over the event stream; the server accepts/persists each event once and publishes it through `BrowserEventSink`. The Socket.IO adapter targets the owner's user room and shared-thread stream rooms without coupling the event handler to Socket.IO. Every event carries a `threadId` so the client can route it to the right view.
7. **Funny's own MCP servers (agent-neutral).** Before spawning, `agent-startup/agent-tooling.ts` adds two of Funny's own servers:
   - `funny`: watchers, background jobs, sub-threads, thread search. It is always loaded and auto-allowed.
   - `funny_browser`: browser tools over the thread's shared browser session (agent-browser, in the desktop app's browser or a headless Chrome), with the feedback tools (console, errors, network, diff, highlight, vitals). It is gated by the thread's permission mode.

   Every agent gets the same tools, whatever its provider:
   - They are defined independently of any SDK (`AgentToolDefinition`) and served over loopback streamable HTTP by `services/agent-mcp-http.ts`, with one bearer token per thread.
   - Agents with an MCP client consume the entry directly: Claude, ACP providers, and Codex (translated by `core/src/agents/codex-mcp.ts`).
   - Agents whose loop Funny drives itself (LLM API, pi) get the tools through `core/src/agents/mcp-tool-bridge.ts`, which connects to the same servers and adapts each tool to the provider's format.
   - The fitness check `check-agent-neutral-tools.ts` (in `bun run lint`) forbids in-process Claude SDK servers (`createSdkMcpServer`), which reach Claude only.

   The `funny` server's instructions also tell every agent that the chat renders fenced `mermaid` blocks. Skills stay native to each agent (Claude `.claude/skills`, Codex `.codex/skills` / `.agents/skills`): a skill is written for one agent's tools, so Funny does not cross-load them.

   See [integrations/agent-browser.md](../integrations/agent-browser.md).

8. **Terminal sessions** are a separate path: `pty-manager.ts` dispatches to one of several backends (`pty-backend-headless.ts`, `pty-backend-bun.ts`, `pty-backend-node-pty.ts`, `pty-backend-tmux.ts`, `pty-backend-daemon.ts`, `pty-backend-null.ts`) depending on platform/availability.
9. **Scheduled/triggered automation runs** start on the server (`packages/server/src/services/automation-scheduler.ts`), which creates the thread on the owner's runner through the same `POST /api/threads` path as a user, with `source: 'automation'` and write tools disallowed. See [pipelines-and-automation.md](./pipelines-and-automation.md).

## The end of a turn and the end of a run (a command that holds its thread)

A turn that ends successfully while a command of its thread still runs (`funny_run_command`, a `jobs` row of a kind other than `service`) does not end the run (openspec `thread-running-while-command-holds`). The stored status alone says whether a run is over, so a reader that knows nothing about jobs is right.

- **The held turn.** `AgentMessageHandler.handleResult` (`endHeldTurn`) writes the cost only: the status stays `running`, with no `completedAt`, no stage move to `review` and no changed-files summary. The bus gets `agent:turn-ended`, not `agent:completed`; the browser gets `agent:result` with `status: 'running'` and `held: true`, which closes the streamed turn and announces nothing (no toast, desktop notification or Web Push). A turn that ends waiting on the user or failed is not held. A failed lookup of the jobs answers "not held".
- **Two bus events.** `agent:turn-ended` is for listeners of the turn: the git status refresh, the run's span (`AgentEventRouter`) and `forgetFinishedStart`. `agent:completed` means the run ended: the queue drain, pipeline agent steps, the comment handler, the end of the git watcher's per-thread status refresh and the `turn_outcome` thread event. The watcher itself (`services/git-watcher-service.ts`) keeps following a repository whose commit graph was read (`watchHistory`), with no agent running, and tells its readers when any ref moves (`git:refs-updated` with `changed: ['history']`).
- **The checkout open on screen** (openspec `follow-open-checkout`). While a thread's conversation is shown, its owner's client holds a lease on the runner (`useFollowOpenCheckout`, `POST /api/git/:threadId/follow` every 30 s, ended after 90 s without a renewal; `services/open-checkout-leases.ts`). The agent and each viewer are separate reasons to follow a checkout, so its `HEAD`, refs and index are followed with no agent running. Its files are watched too (`services/checkout-file-watches.ts`, native `monitorCheckoutFiles`), without the folders and files git ignores: at most 8 checkouts, 8192 folders each, one report every 3 s per checkout. A checkout over a limit keeps everything else. Not for a sandbox thread nor a sharee.
- **When nobody reports.** The client also reads the status by itself: on window focus (`useRefreshOnFocus`), and every 45 s while Changes or History is visible (`useGitSafetyPoll`). This covers a runner without the native module, a checkout over the limits and a failed monitor. History reloads at that poll only when the runner answered `followed: false`. A moved ref also reads again the status of the project's listed threads, idle ones included, at most every 10 s: only of those on a moved branch, based on one or in a worktree that is on one when the event names them (`movedBranches`, `movedWorktrees`, `core/git/moved-branches.ts`), of every one when it cannot (a remote-tracking ref or the stash moved, the project checkout changed branch, no earlier ref list, an older runner). The runner keeps the committed summary of each base and branch pair (`core/git/committed-summary-cache.ts`) until the commits it was counted from move, so `git.committed_branch_summary` is one computation, not one answer.
- **How a held thread ends.** The command's end starts the agent (`onTerminal` → `wakeAgent`); the thread is `running` the whole time, and that turn's end is an ordinary one. When no turn will follow, `settleHeldThread` (`agent-job-manager.ts`) ends the thread as `completed` through `AgentEventRouter.completeHeldRun` (status, `completedAt`, stage, summary, `agent:status` to the browser, `agent:completed`, which drains the queue): the command was cancelled, released to a service ("Don't wait for this"), or its end could not start the agent. It does nothing while a turn is open or starting, or while another command holds. The check and the write are serialized per thread in the runner process; the data channel has no compare-and-set for a thread's status.
- **Stop.** `stopThread` records `stopped` through the agent's stop (`agent:stopped`, with or without a process) and cancels the commands; those cancels only drain the queue (`thread:jobs-settled`).
- **A turn that is open** is a live agent process that has not delivered its result (`AgentRunner.isTurnOpen`). `isAgentRunning` only says the process is alive: a provider that keeps its process warm after a turn is "running" with no turn.
- **Runner restart.** Once its first session with the server is active, the runner lists the threads its previous process left `running` (`data:mark_and_list_stale_threads` with `listOnly`), marks them `interrupted` by id (`threadIds`) and resumes each once (`runtime/services/startup-recovery.ts`, `stale-thread-resume.ts`). Each request is retried until it is answered, never on a reconnection after that, and a thread this process already works on is left alone. The server's `markAndListStaleThreads` skips a `running` thread with a running command: it is not marked `interrupted` nor resumed with `continue`. The job scanner's first scan wakes the agent when the command ended or its process is gone (`killed`).
- **Server away.** The job scanner (`agent-job-manager.ts`) and the watcher scanner (`agent-watcher-manager.ts`) ask the server nothing without an active session (`runtime/services/server-session.ts`); each session that becomes active, the first one and every reconnection, makes them scan or re-arm at once, so a command that ended or a watcher that came due in between is handled then. A scan that times out is one warning per scanner and outage (`scan-failure-log.ts`); any other failure is an error, and both are tried again.
- **The thread view.** A held thread and a turn that is open with its command running are both `running`. The view shows the command's wait (`CommandWaiting`) unless the tab saw a turn start that has not ended (`stores/open-turn-store.ts`, from `agent:status` running, assistant messages and results).
- **Not held:** a queued follow-up (the turn ends `completed` with `continuesAutomatically`, and the queue starts the agent) and a pending `funny_watch` (the factory's wait covers it, `awaitsWake`).
- **Older runners** store `completed` with `continuesAutomatically` while a command runs; the client's `isThreadHeldByJob` / `getDisplayThreadStatus(…, heldByJob)` and the factory's `awaitsWake` still show and treat such a thread as working.

## Thread ids chosen by the client

A create request (`POST /api/threads`, `POST /api/threads/idle`; project, scratch and sandbox threads) may carry the new thread's `id` (openspec `optimistic-thread-create`). The grid uses it so a cell shows the thread's column from the moment the user sends, under its final id, with no intermediate screen and no remount:

- **Format.** `newThreadId()` / `isThreadId()` in `@funny/shared/thread-id` (browser-safe): 21 characters from nanoid's alphabet, the same format runners and the server mint, so branch suffixes and URLs do not change.
- **Server checks before routing.** `handleCreateThread` (`server/routes/threads.ts`) answers `400 invalid-thread-id` for a malformed id and `409 thread-id-taken` for an id any thread has, whoever owns it, before a runner is asked: a refusal leaves no worktree, branch or sandbox. `threadRegistry.registerThread` updates only a row of the same owner and fails otherwise, so a runner can never take over another user's thread by id.
- **Runner.** The runtime's create schemas accept the id and use it instead of `nanoid()`. A runner from before this change drops it and mints its own; the server keeps the runner's id, logs `thread.create.id_ignored`, and the client hands the cell to the returned id (the old behavior, one remount).
- **Client.** `useThreadCreation` with `optimistic` handlers (grid cells only; not backlog or `/workflow` sends) chooses the id, seeds an unconfirmed thread (`seedCreatedThread`: row plus a payload holding the user's message, flagged `optimistic`), places it in the cell, then sends. The answer confirms it in place (`confirmCreatedThread`); a failure removes it (`discardCreatedThread`) and gives the cell back its compose form with the prompt. Until confirmed, `isUnconfirmedThread` (`lib/thread-variant.ts`) keeps the prompt, stop, thread actions and git status fetches inert. The thread view outside the grid keeps runner-chosen ids; it is to be deprecated in favor of a one-column grid.

## Helper generations: the utility model and thread recaps

Short helper texts that are not part of any thread (commit messages, thread recaps) do not run through the thread's agent. They run on the requesting user's **utility model** through one dispatch point, `runUtilityGeneration` in `packages/runtime/src/services/utility-model.ts` (openspec `thread-recap`, D3): a single turn with no tools, cancelled by the caller's signal or its timeout.

- **Setting.** `user_profiles.utility_model` (`UtilityModelSetting` in `@funny/shared/contracts/profile`, edited through the `profile` tRPC port); `null` is the default, Claude Haiku through the Claude Agent SDK. `loadUtilityModel(userId)` reads it on the runner with the profile.
- **Backends.** `claude-sdk` runs one Agent SDK `query()` with the runner's Claude login. The LLM API providers (`anthropic`, `openai`, `ollama`, `openai-compatible`) call `completeOnce()` (`core/src/agents/llm/complete.ts`) with the user's own provider key. There is no fallback between providers: a missing credential is `utility-model-unavailable`, other failures are `timeout` or `provider-error`.
- **Thread recaps** (`POST /api/threads/:id/recap`, body `{ since, newestMessageId, language }`). The server gates the route with `requireThreadOwner` (not on the steer allow-list), so a sharee or a stranger gets 404 and no runner is asked; for the owner the proxy certifies the owner's own runner. On the runner, `routes/thread-recap.ts` answers 404 to a non-owner and `400 recap-not-available-for-sandbox` for a sandbox thread. `services/recap-generator.ts` reads the thread's newest 200 stored messages, compacts them with the pure `services/recap-transcript.ts` (entries after `since`, tool name plus a one-line input summary, a 300-character excerpt of each output, what the agent waits on, the thread status, the newest entries within 12,000 characters) and asks the utility model for at most three sentences in `language`, with a 30-second limit. The answer is `{ recap, newestMessageId }`, `recap: null` when nothing happened after `since` (no generation runs). Failures answer 503 (`utility-model-unavailable`), 504 (`timeout`) or 502 (`provider-error`) with that `code`. A recap is never stored as a message and never sent to the agent, so it is the same for every provider.

- **Thread titles** (`services/thread-title-generator.ts`). A thread is created with its prompt, cut, as its title. In the background, after the create answered (and after the first message of a backlog thread rewrote its prompt), the runner asks the utility model for a short title in the prompt's language. Only a title taken from the prompt is replaced: a title a creator chose, a read-only or sandbox thread, a `!command` and a one-line prompt of 40 characters or less keep theirs; a leading slash command and the attachments block are kept around the new text. The runner sends `data:set_generated_title` with the title it read, and the server writes with a compare-and-set on it (`replaceTitle`), so a rename made meanwhile wins, then tells the browsers with `thread:updated`. A failure keeps the prompt as the title. Outcomes count in `thread.title.generated`. Branch names still come from the prompt.

## The tool policy of a thread

Openspec `agent-tool-policy`. What a thread's agent is offered and may call is stored on the thread (`threads.tool_policy`, JSON `{ id, allowedTools, disallowedTools }`, `@funny/shared/tool-policy`) and applied by the runner at every start, whoever starts the agent.

```mermaid
flowchart TD
  create[Thread creation] -->|resolveToolPolicy: owner's stored permissions, or the orchestrator id| row[(threads.tool_policy)]
  row --> start[Any start: owner's message, queue, watcher, command end, thread message, resume]
  override[toolOverride from a creator on the server] --> start
  start -->|effectiveToolLists + saved rules + approved tool| lists[allowedTools / disallowedTools / toolPolicy]
  lists --> offered[Offered: agent-tooling.ts, withWatchMcpServer]
  lists --> called[Called: toolPolicyDenial in the Claude pre-tool hook]
```

- **The copy.** `resolveToolPolicy(userId, requestedId)` (`runtime/services/tool-policy.ts`) runs in every creation variant (`thread-service/create-context.ts`, `create-scratch.ts`, `create-idle.ts`) before a row is written. `default` copies the owner's `toolPermissions` from the stored profile (a tool set to "ask" is in neither list; no saved permissions means every standard tool allowed). `orchestrator` stores the id with empty lists, so a fix to funny's definition reaches existing threads. An unknown id (400) or an unreadable profile (502) refuses the creation. A fork keeps its source's policy. A sandbox thread's row is written by the server and stores none.
- **A thread without a copy** (created before the change, or a sandbox thread) runs with its owner's permissions as they are at each start; if the profile cannot be read then, nothing is allowed without asking.
- **Every start.** `loadTooling` (`agent-startup/launch-inputs.ts`) calls `effectiveToolLists`: the policy's lists, then a `toolOverride`, then the owner's saved "always allow" rules for the checkout. The result is filtered through `toolPolicyDenial`, so nothing above puts a refused tool on the allowed list. An approval is for one call: the live process gets the answer, and a restart carries that exact call as `approvedCall`, which the gate consumes once. The runner's routes map a body's `toolOverride` to the start's lists (`withTrustedToolLists`) and drop the `allowedTools` / `disallowedTools` a browser sends.
- **Auto mode.** Claude Code's classifier decides every call that no denial, saved rule or approval did (openspec `auto-mode-classifier`). A hook `allow` or an `allowedTools` entry would skip it, so `ClaudeToolGate` returns no decision and `preapprovedTools` lists nothing. After several blocks in a row the CLI calls `canUseTool`, and `answerPrompt` shows an approval card answered on the live process. Factory steps refuse `auto`: nobody watches a step's thread that waits.
- **`toolOverride`.** A creator on the server (an automation, a factory role or step) keeps writing `allowedTools` / `disallowedTools` in its body; `startThreadOnRunner`, `postThreadFollowUp` and the factory's sandbox launch turn them into `toolOverride` (`withToolOverride`). An automation's lists (and a workflow step's) are for the thread's life, so `storedToolPolicyFor` writes them into the stored policy (`limitedToolPolicy`, marked `limitedBy: 'automation'`): a watcher's or a command's wake, the owner's own follow-up and a fork hold them too. A factory step's lists stay for that step only. The server refuses `toolOverride` on a browser's thread creation, follow-up (`refuseForgedThreadMessage`) and sandbox retry.
- **The Orchestrator policy.** Offered: the `funny` server alone, with `funny_spawn_thread`, `funny_read_thread`, `funny_thread_changes`, `funny_search_threads`, `funny_send_to_thread`, `funny_thread_set_stage`, `funny_watch`, `funny_settings_get`, the issue tools (`funny_issue_*`) and the factory tools; not `funny_run_command`, `funny_stop_command`, `funny_run_checks`, `funny_move_to_worktree`, `funny_request_secret` or the automation tools, and no browser, desktop, project or user MCP server (`strictMcpConfig`). Called: the built-in reading, web, question, task-list, skill and sub-agent tools; everything else is refused in the pre-tool hook with "This thread only orchestrates… Start a thread for this work with funny_spawn_thread", before saved rules and the permission mode, for sub-agents too. Its system prefix carries an `[ORCHESTRATOR]` block (`agent-startup/system-prefix.ts`).
- **A secret is asked for by the thread that uses it.** The orchestrator has no `funny_request_secret`; the thread it starts asks its owner, and a `file` delivery is readable by the asking thread only.
- **Providers.** A policy that refuses tools starts only on a provider of `TOOL_POLICY_PROVIDERS` (Claude); elsewhere `startAgent` fails and the thread shows why.
- **Spawned threads** (`funny_spawn_thread`, same project or another) name no policy and get the owner's Default. An automation's thread and a start in `ask` mode are not offered the tool: a child would have the shell and the edits they are denied.
- **A prompt nobody typed never reaches a shell.** A new thread's `!cmd` runs only when its owner typed it (`creationShellEscape`: no source, or `web`); from an agent, an automation, the factory or an API client it is text for the thread's agent.
- **`desktop_launch` is not a shell.** It opens an installed app by its name or entry id (`desktop-automation/desktop-apps.ts`), never a path or a command, refuses terminals, shells and bare interpreters, passes only the arguments of `LAUNCH_ARGS`, and is not offered to a start without a shell.
- **Client.** The new thread form's footer has the policy select (`ToolPolicySelect`, `new-thread-tool-policy`; Orchestrator disabled with its reason outside Claude or in a sandbox), the thread header shows `ThreadToolPolicyBadge`, and no request carries a tool list. Changing the tool permissions in Preferences applies to threads created afterwards.

## Issues of the thread's project (`funny_issue_*`)

openspec `project-orchestrator-tools`. An agent works with the issues of its thread's project as the thread's owner, with no command and no `gh`: `funny_issue_list` (state, labels, page cursor; each issue with its open blockers and the owner's factory run), `funny_issue_read` (title, state, labels, and the body and comments written by accounts with write access to the repository, or by funny's App account with its marker; the rest is left out and counted), `funny_issue_create`, `funny_issue_comment` and `funny_issue_update` (labels, blockers, close with a reason and a comment, reopen). Runtime: `runtime/services/agent-issue-tools.ts`, offered to the threads the factory tools' rule allows (`canUseFactoryTools`), with or without a factory; the Orchestrator policy allows the `funny_issue_` prefix. Text from the tracker comes back between markers carrying a nonce.

Every decision is the server's (`server/services/agent-issues/`, `data:issue_list` / `_read` / `_create` / `_comment` / `_update`, never from a sandbox runner):

- **Access**: `ownerToolAccess`, the factory tools' rule (`engine/factory-agent-tools.ts`): the owner's own thread in a project, not sandbox, read-only, scratch or started by the factory; writes are refused from a thread shared for steering and need the owner's `steer` on the project.
- **Repository and credential**: the thread's project's repository only (the input has no repository field), through the factory host's `IssueTracker` (`processFactoryEngine.github()`), with the deployment's GitHub App token capped by the owner's access. No App on the repository, or no access, is refused with what to do; never the owner's PAT.
- **What only the factory changes**: the factory's ready label, `on-hold` and lane labels (`lane:` prefix) are refused with the factory tool that does it; so is closing an issue whose run has not ended.
- **Attribution and bounds**: what an agent writes ends with `<!-- funny:agent-issue -->` and a line naming funny and the owner (no `@`). One `agent.issue_create` / `_comment` / `_update` activity per write, with the thread; 20 issues opened and 60 writes per thread and hour, counted from those rows.

## Messages between threads (`funny_send_to_thread`)

openspec `thread-to-thread-messages`. An agent asks another thread of the same owner to do something with the `funny` MCP tool `funny_send_to_thread(thread, message)` (`runtime/services/agent-thread-tools.ts`).

- **The server decides.** The tool sends `data:send_to_thread` (runner.v2 `SendToThread`) with the sender from the tool's grant and the chain depth of the running turn. `server/services/thread-messages/thread-message-service.ts` checks the runner runs the sender (`canRunnerActOnThread`), resolves the target (id or funny link) and refuses another user's thread (as not found, shared or not), the sender itself, an archived, read-only or external thread, an empty or over-20,000-character message, a chain deeper than 3, a receiver with 5 held messages and a sender with 20 messages in the last hour.
- **Held by default.** A message is stored in `thread_messages` as `held` unless the receiver's owner turned on direct messages (`threads.accepts_thread_messages`, the thread's ⋮ menu) or one thread started the other with `funny_spawn_thread` (`isSpawnPair`: `source = 'agent-spawn'` and `parent_thread_id`, both directions; a fork or a pipeline's fix thread does not count); a sandbox sender is always held. The thread list marks every thread with a held message in its status pin (`threadMessages.listHeldThreads`, one query per session, re-read on the same realtime events). The states (`held → delivering → delivered | held | failed`, `held → discarded`) are compare-and-sets in `thread-message-store.ts`. The owner sends or discards from cards above the composer (`threadMessages` tRPC group, `threadProcedure('owner')`; realtime `thread:message_held` / `thread:message_decided` to the owner only).
- **Delivery is a follow-up as the owner.** `thread-message-delivery.ts` posts `{ content, threadMessage }` to the receiver's `POST /api/threads/:id/message` through `postThreadFollowUp` (`server/services/thread-follow-ups.ts`, shared with the issue factory): the receiver's runner only, a sleeping sandbox woken once. An unreachable runner puts the message back on hold with the reason; it never goes to another runner. The browser route refuses a body with `threadMessage` (`middleware/thread-message-guard.ts`), so only the server can attribute a message to a thread.
- **On the runner.** `sendMessage` saves it with `author = thread:<id>` (read by `threadOfAuthor`, the client's chip), prefixes what the agent reads with a line saying it is another agent's request (`threadMessagePreamble`), queues it while the agent runs (the queue row's `thread_message` keeps the sender), never runs it as a shell escape or slash command and never lets it answer a pending question. The turn it starts carries its chain depth (`thread-message-chain.ts`, in memory).
- **Activity.** One `thread.message` server activity per message, kept running across a server restart while it waits on the owner (`survivesRestart`), ended when it is delivered, discarded or fails.

## Kanban stage of a thread (`funny_thread_set_stage`)

An agent moves one of its owner's threads (itself or another, by id or funny link) to a kanban stage with the `funny` MCP tool `funny_thread_set_stage(thread, stage)` (`runtime/services/agent-thread-tools.ts`).

- **The server decides.** The tool sends `data:set_thread_stage` (runner.v2 `SetThreadStage`, `sandbox: 'never'`) with the sender from the tool's grant. `server/services/agent-thread-stage.ts` checks the runner runs the sender (`canRunnerActOnThread`), takes the owner from the sender's row, and refuses another user's thread or a missing id with the same `Thread <id> was not found.`, a read-only or external thread, moving an already-archived thread to another stage, and a stage outside `THREAD_STAGE_VALUES`.
- **Same writer as the board.** Normal stage moves (prefer `done` for ready/completed threads) go through `ThreadsPort.setStage` (`trpc/ports/threads.ts`): stage written, stage history recorded, `thread:stage-changed` sent to the owner, and worktree cleanup triggered on `done` when enabled. Archiving (`stage: 'archived'`, a special case) goes through `ThreadsPort.update(..., { archived: true })`: archived flag written, pending secret requests cancelled, worktree cleanup triggered when enabled, stage history recorded, and `thread:stage-changed` sent to the owner. A no-op move succeeds and writes nothing.

## The owner's settings (`funny_settings_get`)

An agent reads its owner's funny settings for its thread's project with the `funny` MCP tool `funny_settings_get` (`runtime/services/agent-settings-tool.ts`), so it can check that something is set up instead of asking. It takes no argument and there is no write path.

- **The server decides.** The tool sends `data:get_settings` (runner.v2 `GetSettings`, `sandbox: 'never'`) with the thread from the tool's grant. `server/services/agent-settings/` takes the owner and the project from the thread's row and applies the owner tools' rule (`ownerToolAccess`): no sandbox, read-only, scratch or factory thread. It is asked as a write, so a thread shared for steering, or whose line has one that is, is refused: the settings are the owner's private data. Where the rule refuses by the thread's kind the tool is not listed (`settingsTool`).
- **The schema is the allowlist.** The answer is parsed through `agentSettingsSchema` (`@funny/shared/contracts/agent-settings`) before it is sent, so a field that is not declared never leaves. It holds the thread defaults (the mode is the member's own `project_sandbox_settings.mode`, not the legacy `projects.default_mode`), the sandbox connection, size and variant, the owner's connections by label and provider, why no sandbox can start (`sandboxRunnerBuildUnavailable`), which credentials are configured, the GitHub App's access to the repository, and whether the factory is on and its flow.
- **Never in it:** a credential's value, a connection's config or account label (providers fill it with an email), the git identity, SMTP settings or another member's data. A failure answers no cause.

## Threads in another project (`funny_spawn_thread` with `project`)

`funny_spawn_thread` starts a child thread in the parent's project on the runner itself (`spawnThreadForAgent`, `runtime/services/agent-watch-tool.ts`). With `project` (an id or a name) it asks the server instead, over `data:spawn_thread` (`sandbox: 'never'`), and `server/services/agent-spawn-thread.ts` decides everything from the stored rows:

- The actor is the parent thread's owner as stored, and the asking runner must be that owner's.
- Refused from a sandbox, a read-only thread, a thread shared for steering (a sharee must not reach the owner's other projects), or a thread the factory, an automation or another agent spawn started (no fan-out chains).
- **The whole line counts** (`server/services/thread-lineage.ts`): a fork and a spawned thread work on text another thread gave them, so the factory, issue, automation and spawn tools apply the strictest refusal of every ancestor (its source, a steer share), up to the first thread the owner started. A missing ancestor refuses. A runner names as the parent only a thread it acts on, cannot change a stored thread's `source`, and the server records the parent of a spawn across projects itself.
- At most `SPAWN_THREAD_MAX_PER_HOUR` (20) such threads per owner in an hour, counted from the stored `agent-spawn` threads whose parent is in another project.
- The project is looked up among the owner's own and member projects (by id, else by exact name, case-insensitive; an unknown or ambiguous name answers with the candidates). The owner needs `steer` on it, and the asking runner must be in its scope (`canRunnerAccessProject`): a dedicated runner does not start work in a project it does not serve.
- The thread is created through `startThreadOnRunner` (`source: 'agent-spawn'`, `parentThreadId`) on the owner's runner for that project, and audited as `agent.thread_spawned`.

### Sandbox threads (`mode: 'sandbox'`)

`mode: 'sandbox'` takes the same path, with or without `project` (none: the parent's project, read from its row), since only the server can provision a machine. The refusals above apply, plus:

- **The machine is the owner's choice.** The thread starts through the launcher of `POST /api/threads` with `runtime: 'sandbox'` (`sandboxThreadLauncherFor`), on the project's configured connection and size; the agent names neither. A project without one is refused with what to do. The sandbox works on what is on GitHub.
- **The agent settings** are Claude (the only provider a sandbox runs), the asked model, else the project's when it uses Claude, else Claude's default, and the project's permission mode.
- **At most `SPAWN_SANDBOX_MAX_PER_HOUR` (10)** per owner in an hour, counted from the stored `agent-spawn` sandbox threads plus the ones being started in this process: each is a paid machine.
- **A prompt that starts with `!` is refused**: the first message reaches the sandbox runner as the owner's, where it would be a shell command.
- The row is written with `source: 'agent-spawn'` and its parent from an argument of the launcher (`SandboxThreadParent`), never from the payload, which a browser writes. The server sends `thread:created` itself, as no runner created the row.

## Secrets the agent asks for (`funny_request_secret`)

Openspec `agent-secret-requests` (change `agent-secret-access`). Two additions to project secrets:

- **Names in the system prompt.** `buildSystemPrefix` adds a `[PROJECT SECRETS]` block (`secretNamesPromptBlock` in `@funny/shared/project-secrets`) with the name and optional description of every secret the start delivers, built from the same list `composeAgentEnv` gets (personal override and sandbox filter applied). Never a value. A description is one line of at most 300 characters (`validateSecretDescription`), and the block says it is user text, not an instruction.
- **Asking the owner.** The `funny` MCP tool `funny_request_secret` (`runtime/services/agent-secret-tools.ts`) creates a request (`data:secret_request_create`) and returns its id at once. The card is the tool call's card (`components/tool-cards/SecretRequestCard.tsx`), which reads the request through the `secretRequests` tRPC group (`threadProcedure('view')` to read, `'owner'` to answer or decline: a steer sharee sees it read-only). The value goes from the owner's browser to the server only. The server (`server/services/secret-requests/`, a state machine in `machine.ts`, compare-and-set writes in `store.ts`) then either saves it as the owner's personal project secret (or a shared one with `manage`), described by the agent's reason (`secret` delivery), or keeps it encrypted until the thread's runner takes it (`file` delivery, `data:secret_files_take`, once per value, wiped in the same write). The agent learns the outcome from a follow-up signed as the owner, naming the variable or `$FUNNY_SECRET_FILES_DIR/<id>`, never the value.
- **Secret files.** At each agent start the runtime takes the answered `file` values and writes them `0600` under `~/.funny/secret-files/<userId>/<threadId>/` (`agent-startup/secret-files.ts`), exports `FUNNY_SECRET_FILES_DIR`, and adds every value still on disk to the thread's redaction. Files go with the thread's workspace cleanup and, otherwise, with the hourly sweep after 24 hours; the server wipes a value no runner took within 24 hours.
- **Listing what the thread has.** `funny_list_secrets` (same file) answers, by name only, the project secrets the thread receives (read with `loadProjectSecrets`, values dropped) and the thread's live secret files with their path and expiry (`listSecretFiles`). The `funny` server instructions send the agent there before `funny_request_secret`, and that tool's description steers a credential that will be used again (a cloud or deploy token) to `secret` delivery: a `file` lives 24 hours in its own thread's directory, and threads it starts cannot read it.
- **Limits.** 10 pending requests per thread, 20 an hour per user, 30 minutes to answer. Asking again for a name that is still pending (same delivery) returns that request with a fresh expiry instead of a new one, and counts toward no limit; asking for it with the other delivery cancels the pending one (no follow-up), so one card per name is open. Read-only threads have no `funny` MCP server, so no tool. Scratch threads may use only `file` delivery.

## MCP servers the owner signed in to

openspec `mcp-sign-in-for-every-agent`. A member signs in to a project's remote MCP server once (**Settings > project > MCP servers**), and every agent of theirs in that project can use it, on any of their runners, whatever the provider.

```mermaid
sequenceDiagram
  participant A as Agent
  participant R as Relay (runner, loopback)
  participant S as funny server
  participant M as MCP server
  A->>R: /mcp-remote/<connectionId> + the thread's token
  R->>S: data:get_mcp_token
  S-->>R: token, or a lease to renew it
  R->>M: the request + Authorization
  M-->>A: the answer, streamed through the relay
```

- **Stored on the server** (`server/services/mcp-connections/`, table `mcp_connections`: one row per member, project and server name, credentials encrypted with the keyring). `service.ts` decides who may use a sign-in: the runner of the thread's owner, for the thread's project, while the owner holds `steer`; never a sandbox runner, never for a read-only thread. The settings read it through the `mcpConnections` tRPC group, which returns no token.
- **The relay** (`runtime/services/mcp-relay/`) is a route on the loopback listener of `agent-mcp-http.ts`. The agent has only the relay's address and its thread's token; the relay adds the access token, sends the request only to the address the member signed in to, follows no redirect, and passes only the MCP headers. It never answers `401`, which would make an agent start a sign-in of its own. It keeps no token, so a sign-out counts at the next request.
- **Renewal.** The server chooses which runner renews (a lease, since a refresh token often works once) and that runner calls the token endpoint: the central server sends no request to an address a user chose. A token is renewed with less than five minutes left, or after the MCP server refused it. When the renewal is refused the sign-in ends, and the settings ask for a new one.
- **At a start** (`agent-startup/signed-in-servers.ts`, `load-mcp-servers.ts`) each active sign-in is added under the server's own name, so saved rules for `mcp__<name>__*` keep working. A server the member turned off stays off. When the configuration gives the name another address, the sign-in is not used: a branch can change `.mcp.json`. When the server cannot answer, the agent starts without them.
- **The sign-in flow** is `runtime/services/mcp-oauth.ts`. It writes no header, and takes the `Authorization` header an older sign-in left in the project's own entry off the Claude configuration (an entry for all projects is the member's and stays). Server and token endpoint must use `https` (`mayCarryCredentials`), but for loopback. The other headers configured for a server are added by the relay.
- A steer sharee's message and a prompt injection reach these servers through the owner's agent; the share dialog says so.

## Android devices and the line for an emulator (`funny_device`)

Several threads of one user share the devices of their runner, so a device belongs to one thread at a time (openspec `device-emulator-queue`). The runner decides: `runtime/services/device-automation/device-leases.ts` over a book kept in `<data dir>/device-leases.json`, with every change in one serialized step.

- **Using a device reserves it.** A tool call on a free device (an emulator the user started, a phone) reserves it. A call on another thread's device changes nothing and names that thread.
- **`device_start`** gives the thread an emulator while fewer run or start than `deviceMaxEmulators` (profile, 1 to 8, default 1; phones do not count, the user's own emulators do). Otherwise the thread joins the line: the agent ends its turn, and funny starts the emulator when a place frees, waits for the boot and wakes the thread through `sendMessage` with the serial, or with the reason it did not boot.
- **An agent's emulator is clean.** It is a `-read-only` instance of the AVD on a console port funny picked, so several share one AVD and nothing installed is kept. It uses the GPU when it has no window and the machine has one. An emulator the user starts from the panel stays writable and holds its AVD alone: while a thread has it, others that want that AVD wait whatever the limit, and the panel's Start is refused while agents run copies of that AVD.
- **When it ends** (a scan every 15 s): `device_stop`; the user's Release or Stop in the panel; the thread archived or deleted; its emulator exited, which the next call reports with the last output; or its turn over for 2 minutes with a thread in line, 15 without one. A working thread, or one held by a command, keeps it however long. A thread waiting for the user's answer is not working. Ending stops the emulator only when funny started it for the agent.
- **A restart of the runner** keeps the line and the reservations whose emulator still runs the same AVD.
- **Not enforced:** `adb` and `emulator` typed in a shell. The tools' instructions tell the agent to name its serial (`adb -s`) and not to start emulators there; one started that way counts towards the limit once `adb` lists it.
- **Panel:** `GET /api/device/status` carries `reservations` (`@funny/shared/device-reservations`), `POST /api/device/release` and `/leave-line` end them, and `device-session:leases` tells the panel to read again.
- An `android` sandbox has its own device and none of this.

Metrics: `device.lease.wait.duration`, `device.lease.line`, `device.lease.ended` (by `reason`).

## Form artifacts and the `funny-artifact` command

An **artifact** is something a member makes in funny and hands to someone else (openspec `form-artifacts`). The first type is `form`: a questionnaire in the `to-questionnaire` Markdown layout, parsed without a model (`@funny/shared/contracts/questionnaire-markdown`), that a person without an account answers one question per screen at `/f/<token>`.

- **Server:** `services/artifacts/` owns `artifacts`, `artifact_links` and `artifact_answers`. An artifact is its owner's only. A link is per respondent, stored as a SHA-256 hash, shown once and revocable. The owner uses the `artifacts` tRPC group and the Artifacts view (`/artifacts`); the respondent uses `/api/public/forms/:token`, mounted before the session middleware, rate-limited and size-capped.
- **Agent:** no MCP tool. A thread that is not read-only and not a sandbox (`canUseArtifactCommand`) gets `$FUNNY_ARTIFACT` and a per-thread token for plain routes on the loopback listener of `agent-mcp-http.ts` (`runtime/services/agent-artifact-command.ts`). `"$FUNNY_ARTIFACT" form <file.md>` sends the file's Markdown with `data:create_form_artifact`; the server makes the form as the thread's owner under the thread's project (`services/artifacts/agent.ts`). `"$FUNNY_ARTIFACT" answers <id>` writes each link's answers to a file and prints only paths and counts, so a respondent's text does not enter the conversation unread.
- **Skill:** `skills/to-form/SKILL.md` tells any provider's agent to run the command once per questionnaire file. It disables model invocation, so it costs no context until the member asks for it.

## Thread modes and git operations

- **`local` mode** runs the agent directly in the project directory; **`worktree` mode** creates an isolated git worktree + branch per thread (`packages/core/src/git/worktree.ts`).
- All git operations funnel through `packages/core/src/git/process.ts` (`gitRead`/`gitWrite` concurrency pools, `execute` for general process spawning) — this is the one place cross-platform process execution and pooling happens.
- `packages/core/src/git/git.ts` holds the high-level operations (diff, stage, commit, push, branch management); `packages/core/src/git/github.ts` wraps the `gh` CLI for PRs.
- `packages/core/src/git/native.ts` optionally loads `@funny/native-git` (the Rust/`gitoxide` module) to accelerate status/diff/log/blame, falling back to the CLI-based path when the native addon isn't available for the current platform — parity between the two is checked by `packages/core/src/__tests__/git-native-parity.test.ts`.

## What changed vs. `CLAUDE.md`

`CLAUDE.md`'s description of agent-runner → core/agents, runner isolation, and git through `core/git/process.ts` remains accurate. Its direct WebSocket runner transport is obsolete: the local broker feeds the runtime's gRPC event adapter, while browsers still receive Socket.IO from the central server. The other addition it is silent on: `packages/runtime/src/services/pipeline-manager.ts` now delegates DAG execution to `@funny/pipelines`' `runPipeline` while keeping domain-specific glue (agent/git/approval actions) locally — see [pipelines-and-automation.md](./pipelines-and-automation.md).
