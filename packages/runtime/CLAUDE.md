# packages/runtime — CLAUDE.md

The **runner**: the process that executes agent work for one user (agent processes, worktrees, terminals, commands, live streams). The root `CLAUDE.md` holds the isolation rules ("Runner Isolation (CRITICAL)") and the "runners are not sandboxed" boundary; this file holds the runner's own rules. Paths without a package are under `packages/runtime/src/`. How a run flows is in [agent-execution.md](../../openwiki/architecture/agent-execution.md) and [threads-and-worktrees.md](../../openwiki/domain/threads-and-worktrees.md).

## The runner and its connection

- **No database.** The runner is stateless: every read and write of persistent data goes to the server over the gRPC data channel (`data:*`), through `RuntimeServiceProvider`. Do not import the `@funny/shared` repositories here.
- **It dials out** over gRPC (`runner.v2`, `services/grpc-runner-client.ts`; server side `services/grpc/`). Server → runner HTTP requests arrive inside that connection as `tunnel` frames.
- **Direct carrier:** `RUNNER_GRPC_ENDPOINT` (a private network address such as `server.railway.internal:50051`). A bare `host:port` has no TLS and is refused outside a private network: write `https://` (or `http://` to accept cleartext).
- **WebSocket carrier** (the default when `RUNNER_GRPC_ENDPOINT` is unset): the runner derives `wss://<TEAM_SERVER_URL host>/api/runner-grpc/ws` and pipes gRPC bytes through it (`services/grpc-websocket-bridge.ts`, server `services/grpc/websocket-carrier.ts`). The carrier only moves bytes; the protocol and per-stream authentication stay in gRPC.
- **The carrier authenticates its upgrade:** the runner sends its token as `Authorization: Bearer`, and a bad token gets 401. A runner that sends no token (from before that check) gets a separate pool (64 sockets, 4 per address, closed if silent for 10 s) so it cannot crowd out authenticated runners; `RUNNER_GRPC_WS_ALLOW_UNAUTHENTICATED=false` on the server refuses them.

## Services

- `services/agent-runner.ts` — Spawns agent processes through `packages/core/src/agents/`, persists messages and tool calls, emits events through `ws-broker`, and stores a session ID for resuming. Friendly model names (sonnet / opus / haiku) become full model IDs in `resolveModelId` (`@funny/shared/models`).
- `services/ws-broker.ts` — Singleton pub/sub for events: one multiplexed stream, not one per thread.
- `services/pipeline-manager.ts` — Multi-step agent pipelines.
- `services/pty-manager.ts` — Terminal sessions, with several backends (headless-xterm, bun-native, node-pty).
- `services/browser-session-manager.ts` — Browser sessions shared by the Browser panel and the agent's `funny_browser` tools, on agent-browser (`browser-engine/`, openspec `agent-browser-engine`): a tab of the desktop app's embedded browser when its relay is found (`browser-automation/desktop-relay.ts`), else of a headless Chrome on the runner. There is no other engine. See [agent-browser.md](../../openwiki/integrations/agent-browser.md).
- **Helper generations** that are not a thread's agent (commit messages, thread recaps) go through `runUtilityGeneration` (`services/utility-model.ts`) on the requesting user's utility model: one turn, no tools, no fallback between providers. Do not call the Claude SDK `query()` or an LLM API directly for a new helper text. A recap (`POST /api/threads/:id/recap`) is owner only, never stored or sent to the agent.
- **Results to HTTP:** a route turns a service's `Result` into a response with `resultToResponse` (`utils/result-response.ts`).

## One reader of a thread's kind: `services/thread-context.ts`

Every question about what a thread is or may do is a named predicate there (`isScratchThread`, `canDoGitOps`, `resolveThreadCwd`, `isReadOnlyThread`, `receivesProjectSecrets`, `toolPolicyOf`, `offers*`, `canSpawnThreads`, `canUseDevice`, `canUseDesktop`, `canUseArtifactCommand`, `runsInSandbox`, …). When you find a new axis of divergence, add a predicate there, not a field read at the call site.

### Scratch threads

A **scratch thread** is a projectless thread for throwaway work: the same chat / tool-call / event pipeline as a normal thread, with no project, no git and no worktree.

- **DB shape:** a `threads` row with `is_scratch = 1`. `project_id` is `NULL`; the TS type uses `projectId: string` with `''` as the sentinel at the boundary. `Thread.isScratch` is optional at the type level (the column is NOT NULL with default 0).
- **Working directory:** `~/.funny/scratch/<userId>/<threadId>/` on the runner (`scratchPathFor`), created lazily on first agent start by `agent-lifecycle.ts`. On thread delete the server asks the runner's `DELETE /api/threads/:id/scratch` (`routes/thread-workspace.ts` → `services/workspace-cleanup.ts`), which derives the path from the caller's signed identity.
- **Always `mode = 'local'`.** The server route and the runtime schema both reject `mode !== 'local'` with `400 scratch-thread-must-be-local`.
- **No git, ever.** `routes/git.ts` returns `400 git-not-allowed-for-scratch` for every `/api/git/:threadId/*` request against a scratch thread. The client's `canFetchGitStatus(thread)` is the matching predicate: keep both layers aligned.
- **Per-user isolation.** Each user sees only their own scratch threads, the same trust boundary as the per-user runner. Cross-user access returns `404` through the existing ownership check.
- **Single source of truth: named predicates.** All divergence between scratch and normal threads sits behind two modules. DO NOT sprinkle `if (thread.isScratch)` elsewhere:
  - **Runtime:** `services/thread-context.ts` (`resolveThreadCwd(thread, project)`, `canDoGitOps(thread)`, `isScratchThread(thread)`, `scratchPathFor(userId, threadId)`), for services, route handlers and the agent lifecycle.
  - **Client:** `packages/client/src/lib/thread-variant.ts` (see [packages/client/CLAUDE.md](../client/CLAUDE.md)).
  - **Guardrail:** `scripts/fitness/check-scratch-predicates.ts` (`fitness:scratch-predicates`, in `bun run lint`) fails on a read of `.isScratch` in `packages/{client,runtime}/src` outside those two modules. Copying the field into another `isScratch` field is allowed; request flags (create / list inputs, the compose form's mode) are listed in its `REQUEST_INPUTS`.
- **Scope:** no per-project scratch entry point, no "promote scratch → project", no team-shared scratch. Templates and automations are allowed at the type level but not offered in the compose UI.

## Starting an agent

Which Claude Code executable runs, and when a start is refused for it, is "Claude Code executable" in [packages/core/CLAUDE.md](../core/CLAUDE.md).

### Read-only threads

A thread created with `readOnly: true` (stored as `threads.read_only`) runs every start of its agent read-only: the issue factory's reviewer, triage and sentinel. The runner enforces it (`isReadOnlyThread` in `services/thread-context.ts`, `readOnly` in `@funny/core/agents`).

- **Tools:** only `READ_ONLY_AGENT_TOOLS` (`@funny/shared/models`) plus the built-in sub-agents (`READ_ONLY_SUBAGENT_TOOLS` / `READ_ONLY_SUBAGENT_TYPES`). Every other tool is denied before any saved permission rule.
- **Sub-agents run in the foreground only:** they run in the same process, so their tool calls pass the same pre-tool check and their Bash the same sandbox (the reviewer runs its Spec and Standards axes in them).
- **`Read` / `Glob` / `Grep`** run outside the sandbox, so they are limited to the checkout and the role's inputs.
- **Nothing from outside the start:** no MCP server, no project secrets, no project `.claude/settings.json`, and no hooks from the user's settings files or plugins (they run on the host, outside the sandbox: `withSettingsHooksOff`). The runner fetches the repository first.
- **Role inputs:** the agent has no network, so what it must read besides the checkout (the issue's text) comes as `roleInputs` with the thread's creation (or a sandbox's first message). The runner writes it outside the checkout (`agent-startup/role-inputs.ts`, `FUNNY_ROLE_INPUTS`) and the agent reads it with a tool. Issue text is still never inlined in a prompt.
- **Claude's Bash** runs in the SDK's OS sandbox (`core/agents/read-only.ts`): no writes to the checkout, no network, no GitHub or provider credentials, fail closed.
- **Codex** runs in a permission profile (`codexReadOnlyOverrides`) that extends its `:read-only` sandbox with the same unreadable paths and drops the credential variables from its shell. Choose it with `default_permissions`, never together with `--sandbox` (Codex then ignores the profile). Its slash commands are refused, since they start an app-server thread outside the profile.
- **Any other provider refuses to start.** Antigravity's `--sandbox` blocks no read, write or network access, and its `read_file` and `search_web` ask no permission, deny rules included (checked with `agy` 1.5.14).
- **Weaker mode on some Linux hosts:** where the host refuses user namespaces nested in bubblewrap (Ubuntu's `bwrap-userns-restrict` AppArmor profile), `detectReadOnlySandboxMode` picks `socket-denylist`: Unix sockets are allowed and the known escape sockets hidden, which the runner logs as a warning per thread.
- **A runner needs `bubblewrap` and `socat`** (in `railpack.json`).

### Tool policy

Every thread stores the tool policy of its agent (openspec `agent-tool-policy`, details in [agent-execution.md](../../openwiki/architecture/agent-execution.md)): `threads.tool_policy`, a JSON `StoredToolPolicy` (`@funny/shared/tool-policy`) copied when the thread is created and never changed. `default` holds the owner's per-tool permissions of Preferences at that moment (`resolveToolPolicy`, `services/tool-policy.ts`, read from the stored profile); `orchestrator` holds the id only, and funny's definition in `@funny/shared/tool-policy` applies. A thread from before the change (null) runs with its owner's permissions as they are now. This is about an AGENT's tools; the access of people (admin, member, view, steer) is another vocabulary.

- **Every start runs under it.** The runner computes the start's lists from the thread (`effectiveToolLists`, in `launch-inputs.ts`'s `loadTooling`), then adds the saved "always allow" rules. The `allowedTools` / `disallowedTools` a browser sends are never used, so a watcher's or a command's wake runs like the owner's message. Do not pass a browser's list to `startAgent`.
- **An approval allows one call, never the tool:** it is answered on the live process, or restarts the agent with that exact call (`approvedCall`, consumed once).
- **A creator on the server sets lists for one start with `toolOverride`** (an automation's `AUTOMATION_DISALLOWED_TOOLS`, a factory step's `allowed_tools` / `denied_tools`). `startThreadOnRunner`, `postThreadFollowUp` and the factory's sandbox launch convert their body with `withToolOverride`; the server refuses the field on a browser's request (thread creation, `refuseForgedThreadMessage`, the sandbox retry). Its denied list adds to the policy's, its allowed list replaces the policy's; it never opens what the policy denies.
- **An automation's limits are stored** in its thread's policy (`limitedToolPolicy`, `limitedBy`), since a wake carries none; they also hold the owner's own follow-ups there. A new thread's `!cmd` runs only when its owner typed the prompt (`creationShellEscape`).
- **Tools that act as the owner are decided for the whole line of threads** (`server/services/thread-lineage.ts`): a fork or a spawned thread gets the strictest refusal of its ancestors. A new owner tool must read `lineage` and `lineHasSteerShare` too.
- **Two enforcement points for a restricting policy.**
  - Offered: `agent-startup/agent-tooling.ts` and `withWatchMcpServer` give an orchestrator the `funny` server alone (no `funny_browser`, `funny_desktop`, project or user MCP server; `strictMcpConfig`), with the thread, watcher and factory tools (`commandTools`, `automationTools`, `secretRequests` off).
  - Called: `toolPolicyDenial` in the Claude pre-tool hook (`core/agents/claude-tool-gate.ts`), right after the read-only branch and before any saved rule or permission mode, for sub-agents too. It is an allowlist: a new tool is refused until it is listed.
  - The `[ORCHESTRATOR]` block of the system prefix is instruction only.
- **Only Claude runs a restricting policy** (`TOOL_POLICY_PROVIDERS`): on another provider the start fails with a thread-visible error, never a change of provider.
- **A denied tool is held or the start fails.** Only `TOOL_LIST_PROVIDERS` (Claude, pi) apply a list of denied tools. On another provider a start whose list denies something is refused with a thread-visible reason (`deniedToolsProviderProblem`, `@funny/shared/tool-policy`, called in `agent-lifecycle.ts`), except what Codex holds anyway (its question tool; the write, shell and fetch tools on a read-only thread). An automation on Codex is therefore a read-only thread (`automationRunsReadOnly`), and only `AUTOMATION_PROVIDERS` can be saved. A provider that starts to apply the list joins `TOOL_LIST_PROVIDERS`.
- **funny's command tools follow Bash** (`FUNNY_COMMAND_TOOLS`: `funny_run_command`, `funny_stop_command`, `funny_run_checks`, `funny_move_to_worktree`). A start without a shell (`deniesShell`: Bash denied, or `ask` mode) is not offered them, and Claude's hook refuses them (`commandToolDenial`). Where Bash asks (confirmEdit), `funny_run_command` and `funny_run_checks` pause too: they are asked about, allowed and matched against saved rules as Bash with the command they would run (`shellCommandOfTool`). Give a new tool that runs a command the same treatment there.
- **The permission mode is held before the call runs.** `needsApproval` (`core/agents/tool-approval.ts`) says which calls `ask` and `confirmEdit` pause, whatever the default tool lists allow; Claude's gate, pi and the LLM API agent ask it. A saved Bash rule matches with `bashRuleAllows` (`@funny/shared/bash-rule`), which never allows a compound command.
- **A removed provider refuses every start.** A provider funny removed (`RETIRED_PROVIDERS`, `@funny/shared/models`: Deep Agent) keeps its threads readable and refuses every start with a thread-visible reason (`retiredProviderProblem`); the process factory refuses it too, since an unknown id there falls back to Claude.
- **Auto mode is Claude's classifier** (openspec `auto-mode-classifier`). An `allow` from the pre-tool hook and an entry of `allowedTools` both skip it, so in `auto` `ClaudeToolGate` gives no decision unless a saved rule or an approval did, and pre-approves nothing, funny's own server included (`preapprovedTools`). When the classifier hands a call to a person, `answerPrompt` (`canUseTool`) shows the card on the live process. Do not return `allow` for a tool there to spare a check.
- **A spawned thread gets its owner's Default policy**, never its parent's: an orchestrator cannot edit, the threads it starts can. Its permission mode is never looser than its parent's (`spawnedPermissionMode`). An automation's thread and a start in `ask` mode are therefore not offered `funny_spawn_thread` (`canSpawnThreads`, `thread-context.ts`). No creator but the compose form names a policy.
- **An orchestrator's threads get a worktree** unless the call names another mode (`defaultSpawnMode`, `@funny/shared/tool-policy`; `spawnedThreadMode` here). Any other thread's default is `local`. A request to the server carries a mode only when the agent named one.
- **One reader.** On the runner only `services/thread-context.ts` reads the column (`toolPolicyOf`, `toolPolicyIdOf`, `offersBrowser`, `offersDesktop`, `offersProjectMcp`, `offersCommandTools`, `offersAutomationTools`, `offersSecretRequests`); do not read `tool_policy` at a call site (`fitness:tool-policy-reads`, in `bun run lint`). The client reads `Thread.toolPolicy` (absent for Default) and offers the choice through `lib/tool-policy.ts`.

### Project secrets on the runner

The server owns the secrets and decides who gets which (`resolveThreadSecrets`, [packages/server/CLAUDE.md](../server/CLAUDE.md), openspec `project-secrets`). The runner's half:

- **Asked at every agent start** (`agent-startup/project-secrets.ts`, `data:get_project_secrets`), kept in memory for that run, never written to disk. A value the server cannot decrypt fails the whole call, and the agent does not start.
- **Layer order:** the launch plan (`agent-startup/launch-plan.ts`, `planEnv`) puts secrets UNDER `buildAgentEnv`, the agent profile, the factory's git configuration and the read-only start: a secret overrides the runner's inherited environment, never a variable funny sets. The order is tested as a table there.
- **Who receives none:** scratch threads ask for nothing (`receivesProjectSecrets` in `thread-context.ts`), a read-only thread gets none, and terminals and startup commands do not receive secrets.
- **A check gets only the secrets its `.funny.json` entry names** (`checks/check-secrets.ts`), asked at each run through the same `data:get_project_secrets`, so never one the agent does not have. A background check gets them in its job's environment, never in the plan file. Do not give them to a command the agent wrote (`funny_run_command`).
- **Names** are validated on delivery too, with `validateSecretName` (`@funny/shared/project-secrets`). Add a refused name there, never at a call site.
- **A command's log** (`funny_run_command`) is read only through `services/job-log.ts`: a value is found also across two reads, and when the command ends its values are written over in the file, in place, before they are forgotten. After a runner restart the project secrets of a still-running command are no longer known.
- **Redaction is best effort:** `AgentMessageHandler.handle` replaces the delivered values (8 characters or more) with `[secret:NAME]` before anything is stored, emitted or logged. The model still sees what the agent prints, and an encoded or split value is not caught. Do not rely on it for an access decision.
- **The agent knows names, never values** (openspec `agent-secret-requests`): every start lists the delivered secrets' names and one-line descriptions in a `[PROJECT SECRETS]` block of the system prompt, and `funny_list_secrets` lists by name the project secrets the thread receives and its live secret files. `funny_request_secret` and `funny_delete_secret` only ask the owner on a card; the agent learns only the outcome. A file answer lands under `$FUNNY_SECRET_FILES_DIR` for 24 hours, for its thread only.

### MCP sign-ins on the runner

A member's sign-in to a project's remote MCP server is stored by the server, which also decides which runner renews it (a lease); openspec `mcp-sign-in-for-every-agent`, details in [agent-execution.md](../../openwiki/architecture/agent-execution.md).

- **The runner** calls the token endpoint and serves the agents through a loopback relay (`services/mcp-relay/`, `/mcp-remote/<connectionId>`), which adds the token.
- Never give an agent the token as a header, write it to a configuration file or a log, keep it on the runner, or send it to another address than the one signed in to.
- The relay never answers `401`.
- The four `data:*_mcp_*` operations refuse sandbox runners and read-only threads.

## Worktrees, folders and commands

- **Worktree setup queues (`worktree-setup-queue`):** `postCreate` commands, the regression proof's setup and `funny_run_checks` wait for a place in a per-project queue on the runner (`commandQueues` in `@funny/core/ports`; limits and timeout in `.funny.json` `setup`). Read `postCreate` only through `postCreateCommands`. `requireSetup` / `holdAgent` on thread creation and the factory's slot-free `preparing` run state are in [threads-and-worktrees.md](../../openwiki/domain/threads-and-worktrees.md) and [issue-factory.md](../../openwiki/architecture/issue-factory.md).
- **Ports (`agent-ports`):** a command funny starts for a project never inherits where funny itself listens (`PORT`, `HOST`, `VITE_PORT`, …; `isFunnyOwnEnv`, `@funny/shared/lib/child-env`). A worktree's own ports (`.funny.json` `portGroups`) are recorded in its git directory at setup and delivered with `worktreePortEnv(cwd)` (`@funny/core/ports`) to its agent, commands, checks and terminals: add it to any new spawn that runs a project's command.
- **Sparse worktrees (`worktree-sparse-checkout`):** `.funny.json` `worktree.exclude` leaves tracked paths out of new worktrees (`createWorktree`'s `sparseExclude`, read with `worktreeSparseExclude` from `@funny/core/ports`; patterns validated by `sparseExcludePatterns`). Details in [threads-and-worktrees.md](../../openwiki/domain/threads-and-worktrees.md).
- **Commit hooks** (`services/commit-hooks.ts`, `planCommitHooks`): funny runs the pre-commit commands of the PROJECT's checkout, never the branch's, and only when git itself uses that file or the user saved or allowed that exact content in **Project settings > Hooks** (`ProjectHook.review`, `POST /api/projects/:id/hooks/accept`). A branch with its own version is left to git's hook. "Skip hooks" skips git's too.

### Workspace removal (`track-funny-actions`)

- **One module removes:** a worktree, branch or scratch directory is removed on the runner only through `services/workspace-cleanup.ts` (`cleanupWorkspace`, `pruneOrphans`, `removeScratchWorkspace`). It validates the target against `git worktree list`, stops the commands and terminals inside, and records one `workspace.cleanup` activity. It also stops what an agent left running in the folder (`leftover-processes.ts`, found by the `FUNNY_THREAD_ID` of its environment).
- **Delete such a folder with `removeTree`** (`@funny/core/git`), never `rm({ recursive: true })`: on an NTFS/FUSE disk Bun's `rm` never ends while a process holds a file open.
- **Listing worktrees does not wait for orphan folders:** `pruneOrphans` removes them in the background, one run per project, and leaves a failed one alone for 10 minutes.
- **Archive and delete:** the server asks the thread's runner (`server/services/thread-workspace-cleanup.ts`, path and branch from the server's row). An unreachable runner is recorded as a failed cleanup, never sent to another runner.
- **Guardrail:** `scripts/fitness/check-workspace-removal.ts` (in `bun run lint`) fails on `removeWorktree` / `removeBranch` / `pruneOrphanWorktrees` anywhere else.

### Storage cleanup (`storage-cleanup`)

- **The server plans, the runner checks and removes.** A user's policy (Settings → Worktrees → Cleanup, `worktree_cleanup_settings`, off by default) and a project's override (`projects.worktree_cleanup`: inherit / off / custom) are planned on the server from thread rows by the pure `planWorktreeCleanup` (`@funny/shared/worktree-cleanup`: inactive, settled, active sessions, shared and factory worktrees).
- **Worktrees:** each project's candidates go to the owner's runner (`POST /api/worktrees/auto-cleanup`, `services/auto-cleanup.ts`), which checks local changes, merged pull requests and commits beyond the default branch on the checkout and removes through `cleanupWorkspace`. Orphan folders are listed, never removed.
- **Scratch folders** go to `POST /api/threads/scratch-cleanup` (path from the signed identity; a folder holding a Git repository is kept).
- **Scheduling** (startup, policy change, hourly, one process per run via `claimRun`) is `server/services/storage-cleanup/`. Deleting a thread removes its worktree only through that module (`deleted-thread.ts`): last thread, setting on, safe.
- **Captures and logs:** captures (`<tmp>/funny-<userId>/`) and rotated logs have machine-wide retention, `FUNNY_CAPTURE_RETENTION_DAYS` (14) and `FUNNY_LOG_RETENTION_DAYS` (7) (`@funny/shared/lib/retention`).

### `git gc` runs when funny chooses (`services/git-maintenance.ts`)

- **Automatic maintenance is off for funny's fetches:** every `git fetch` and `git pull` through `core/git/process.ts` runs with git's automatic maintenance off, for that process only (`NO_AUTO_MAINTENANCE`).
- **Instead**, every 15 minutes the runner runs `git gc --auto` (`cleanUpRepository`, foreground, idle disk priority) on its projects' repositories, one at a time and never while an agent or a command works in the repository or its worktrees, nor where the user set `maintenance.auto=false`. Each cleanup is recorded (`git.maintenance.duration_ms` and a log line).
- **A command started without `core/git/process.ts`** notes its folder itself (`workIn`, `@funny/core/git/working-folders`), or a cleanup can start beside it.
- Do not spawn `git fetch` any other way, shorten the expiry, or write the user's git configuration for this.

### Jobs and watchers

Which runner a job or watcher belongs to is in the root `CLAUDE.md` ("A request from a thread's view runs where that thread runs").

- **A sandbox thread's jobs and watchers** (`data:job_*`, `data:watcher_*`) are its sandbox runner's alone: `data-scope.ts` neither lists them to the owner's other runners nor lets them act on one (messages stay readable). `/api/jobs/:id/*` is routed by the stored job (its runner, or its sandbox thread).
- **The runtime refuses to start a sandbox thread's agent on any other machine** (`agent-lifecycle.ts`).
- **A runner never uses the paths or pid of a job's row:** `services/job-files.ts` (`localJob`) finds its files from the job's id and its pid from its own record.

## GitHub from the runner

Routes call GitHub only through `githubApiFetch` / `githubGraphQL` (`routes/github/helpers.ts`); which pull request a branch has is asked only by `services/pr-info-cache.ts`. The rules are "GitHub API gateway" in [packages/core/CLAUDE.md](../core/CLAUDE.md). How a folder's Git state is read and when `invalidateCheckout` is called (never from `emitGitStatusForThread`) is "One scan per folder" in the same file.

## Live streams (browser, desktop, device)

Three panels show a live picture from the runner: the Browser panel's page (JPEG frames of Chrome's screencast), the Desktop panel's screen and the Device panel's Android screen (both H.264, with JPEG as the fallback).

- **Quality:** one choice, `StreamQuality` (`auto` / `high` / `saver`, `@funny/shared/stream-quality`), kept per stream on the device by the client. A panel sends the level, never pixels or a bitrate. What a level means for each stream is the runner's one table, `services/stream-profiles.ts`: tune compression there, not with a constant in a service or a number in a request.
- **Video:** the client decodes every H.264 stream with `lib/realtime/stream-video.ts`; the server relays every stream's video frames through `services/video-stream-frames.ts` (declared fields only, size limit). A runner event type must be listed in `isRunnerUserEventType`, enforced at both ends.
- **Lifetime:** the desktop and device streams run only while a panel renews them (`POST /api/desktop/stream`, `POST /api/device/stream`); an unrenewed one stops.

### Devices (`services/device-automation/`)

Details of every item below are in [agent-execution.md](../../openwiki/architecture/agent-execution.md).

- **Device touch:** the Device panel sends gestures live (`POST /api/device/touch`, operations in `@funny/shared/device-touch`), one request in flight with moves merged. The runner plays them per device in `device-touch.ts`: an emulator on its console (two fingers; coordinates turned back to the screen's natural orientation), a phone on one `adb shell` with `input motionevent` (one finger). Writing `/dev/input` is denied by SELinux; do not go back to a tap or swipe replayed after the mouse is let go.
- **Emulator controls:** an emulator's console (`emulator-console.ts`, shared with touch) also serves the panel's rotate, network profiles and snapshots (`GET`/`POST /api/device/emulator`, `emulator-controls.ts`, actions and profiles in `@funny/shared/emulator-controls`, whose snapshot name pattern keeps a name from adding a console command). An AVD whose `config.ini` sets `fastboot.forceColdBoot=yes` can never save its state, so `GET /api/device/status` lists it in `coldBootAvds` (`avd-config.ts`). A phone has no console, so none of this.
- **Reservations (`device-emulator-queue`):** an agent's device tools act only on a device reserved for its thread (`device-leases.ts`; states in `device-lease-state.ts`, kept in `<data dir>/device-leases.json`). `device_start` gives an emulator when fewer run than the user's `deviceMaxEmulators` (Settings > General, 1 by default); otherwise the thread joins a line, ends its turn and is woken once its emulator booted. An agent's emulator is a clean `-read-only` instance on a port funny chose, stopped with its reservation. The Device panel acts as the user and needs no reservation. Do not start, pick or stop a device for an agent outside this module.
- **Who may use a device:** `canUseDevice` (`thread-context.ts`) gates the device tools; in a sandbox only an `android` one, for its own Android.
- **Screen reads and two-finger gestures (`agent-device-engine`):** `agent-device` is an engine under the device tools (`uiautomator` reads when it cannot: read a screen only through `device-screen-read.ts`), imported only by `device-engine.ts` and never offered as an MCP server (it knows no reservation). Never install its helper app on a phone to read it: only the user's answer in the Device panel does (`mayReadWithEngine`). Run what uses UI Automation in `inUiTurn`.
- **iOS devices (`ios-devices`):** on a Mac runner with Xcode (`hasXcode`, `ios-xcode.ts`), simulators and iPhones are devices beside the Android ones, named by their UDID in `serial`. Branch only on `isIosDevice` / `isIosSimulator` / `isIosPhone` (`@funny/shared/ios-device`), once per tool in `device-tools.ts` and once per route; what they do is in the `ios-*.ts` files. `simctl` starts and stops a simulator, `agent-device` does the rest over one kept session per device (`ios-engine.ts`). Everything is in points, never pixels. Never erase a simulator, and never turn off an iPhone. An agent gets an iPhone only when it asks for one. Built without a Mac: [the change's tasks](../../openspec/changes/ios-devices/tasks.md) list what still needs one.
- **Connecting a phone (`device-connect-phone`):** the Device panel pairs a phone over Wi-Fi through `phone-pairing.ts` (one in-memory session per user, `/api/device/pairing`). The QR password and the code reach adb only by standard input (`secretInput`), and never a log, a file, an agent or a second answer. Validate an address with `isPhoneAddress` (`@funny/shared/phone-connect`) before adb contacts it. A phone is known by its hardware serial (`known-phones.ts`), so by USB and Wi-Fi at once it is one device: compare devices with `isSameDevice` / `onePerPhone` (`phone-identity.ts`), never by adb serial. An agent asks for a phone with `device_connect_phone` (`phone-requests.ts`, requests kept in the reservation book), which reserves a free one or shows the owner a card.

## Logging & Telemetry

**Always send logs to Abbacchio.** When adding new functionality, error handling, or debug output, use the existing logger and telemetry utilities so that logs, metrics, and traces are sent to Abbacchio via OTLP.

- **Logs:** Use `log` from `src/lib/logger.ts` (Winston with `AbbacchioWinstonTransport`). Always include a `namespace` field to identify the module.
- **Metrics/Traces:** Use `metric()`, `startSpan()`, `recordHistogram()`, and related helpers from `src/lib/telemetry.ts` (`@abbacchio/transport`). Use thread-scoped trace context (`setThreadTrace`, `getThreadTrace`) to correlate spans across modules.
- Do NOT use bare `console.log` / `console.error`: always prefer the structured logger so output reaches Abbacchio.
- **Trace links are automatic inside a request** (`middleware/tracing.ts`): logs and `startSpan()` join it. Outside of one, a log with a `threadId` joins its thread's agent run.
- `process.event_loop.lag` (gauge, ms; `@funny/shared/lib/event-loop-lag`) has one point per block of the event loop of 100 ms or more. None during a slow spell means the process was free and the time went to what it waited for.
- `process.event_loop.sync_call` (gauge, ms, attribute `operation`; `@funny/shared/lib/slow-sync-call`) names a synchronous call of 100 ms or more: a SQLite statement, transaction or commit, or `malloc_trim`. Nested calls each have a point, so do not add them up. Wrap other synchronous work that can be slow in `timeSyncCall`, with a name that carries no data.
- The `abbacchio/*` lint rules check this (`tools/oxlint/abbacchio`): a unit on every metric, no ids in its attributes, spans ended, the caught error in the log. New log messages are constant, with their values as fields.
- When creating new services, handlers, or agent integrations, add relevant spans and metrics (e.g., agent run duration, tool call counts, error rates).
