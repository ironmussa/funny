# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

funny is a web UI for orchestrating multiple Claude Code agents in parallel. It uses git worktrees to let each agent work on its own branch simultaneously without conflicts. Think of it as a Codex App clone powered by the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`).

## Installation & Running

### For End Users

```bash
# Quick start (no installation)
bunx funny

# Or install globally
bun install -g funny
funny

# CLI options
funny --port 8080              # Custom port
funny --help                   # Show all options
```

### For Development

```bash
# Install dependencies (Bun workspaces)
bun install

# Run both server and client in development
bun run dev

# Run only the server (Hono + Bun watch, port 3001)
bun run dev:server

# Run only the client (Vite, port 5173)
bun run dev:client

# Build all packages
bun run build

# Start from built files (production mode)
bun start

# Push database schema (Drizzle + SQLite)
bun run db:push

# Open Drizzle Studio for database inspection
bun run db:studio
```

## Architecture

### Monorepo Structure (Bun workspaces)

- **`packages/shared`** — Cross-package kernel. Hosts (a) types and error definitions (`src/types.ts`, `src/types/*.ts`, `src/errors.ts`, `src/models.ts`), (b) the shared DB layer used by `server` (`src/db/schema.ts`, `src/db/schema.{sqlite,pg}.ts`, `src/db/adapters/{sqlite,pg}.ts`, `src/db/migrate.ts`, `src/db/connection.ts`), (c) factory-pattern repositories (`src/repositories/*.ts` — `createMessageRepository(db)`, `createThreadRepository(db)`, etc.) consumed by the server with a caller-supplied DB connection, (d) the runner↔server protocol (`src/runner-protocol.ts`), (e) auth signing helpers (`src/auth/forwarded-identity.ts`), (f) the thread state machine (`src/thread-machine.ts`), and (g) HTTP contracts (`src/contracts/*.ts`, see Key Patterns). `runtime` does NOT import the repositories — it proxies all persistence to the server via `RuntimeServiceProvider` (see Server Architecture). `client` imports types and browser-safe modules (contracts, zod schemas, `async`) through subpath exports, never the DB layer or repositories.
- **`packages/core`** — Pure logic shared across server and runtime. Contains git operations (`git/`), agent process management (`agents/`), and port allocation (`ports/`). No HTTP or database code.
- **`packages/sandbox`** (`@funny/sandbox`) — The sandbox provider layer shared by the server and the issue factory: the provider contract, the registry and production catalog (`productionSandboxProviders`), the Boat / Instabox / Railway / fake providers, the runner install script, the runner build resolver and the template manager. It has no server dependency: logging and metrics are injected (`SandboxObservability`), and a create request names its sandbox by an `ownerKey` (the server passes the thread id). Hosts reach providers only through the catalog; `@funny/sandbox/providers/fake` and `@funny/sandbox/testing` (the provider contract suite) are for tests. The thread sandbox lifecycle, store, reverse link and routes stay in `packages/server/src/services/thread-sandboxes/`.
- **`packages/runtime`** — Hono HTTP routes and services for agent execution. Manages agent runners, PTY sessions, worktrees, pipelines, and WebSocket broadcasting. Acts as the "runner" in the server+runner architecture.
- **`packages/server`** — Entry point for the application. Handles authentication (Better Auth), database (Drizzle + SQLite/PostgreSQL), user management, and proxies requests to remote runners. Owns all persistent state.
- **`packages/client`** — React 19 + Vite SPA. Runs on port 5173 with a proxy to the server at `/api`.
- **`packages/desktop`** (`@funny/desktop`) — Electron desktop app. Loads either a remote server URL or a bundled local server binary (`scripts/build-server-binary.ts`, `bun run build:desktop-server`), manages the local runner lifecycle (`src/process-manager.ts`), and hosts the embedded browser (`WebContentsView` tabs in `src/embedded-browser/tab-manager.ts` driven by the local runner over a token-protected loopback CDP relay in `src/relay/cdp-relay.ts`). Build with `bun run --filter @funny/desktop build` / `pack` / `dist`.

### Server Architecture

**Entry point:** `packages/server/src/index.ts` starts the Bun host (`src/hosts/bun/main.ts`): validates secrets, initializes the database and auth, starts Socket.IO, the runner transport and background jobs, and listens with `Bun.serve()`. The HTTP composition (middleware, routes, runner proxy) is host-independent in `src/app.ts` (`createServerApp`); host-specific assets (client bundle, extensions) are mounted by `hosts/bun/assets.ts`. Server secrets go through `src/lib/server-secrets.ts`. All agent/filesystem/git operations are proxied to remote runners connected over gRPC (see Deployment Architecture).

**Database:** SQLite via `bun:sqlite` (Bun's native SQLite driver) + Drizzle ORM. DB file lives at `~/.funny/data.db`. Tables are auto-created on startup via `db/migrate.ts` (raw SQL, not Drizzle migrations). Schema in `db/schema.ts` defines: `projects`, `threads`, `messages`, `tool_calls`. Name a new migration by the UTC minute you write it, `YYYYMMDDHHMM_what_it_does` (`date -u +%Y%m%d%H%M`), never by the next number: two branches would take the same one. Append it to the end of the array, whose order is the order they run in. Never rename one that has run somewhere: its name is how a database knows it was applied.

**Key services (runtime):**

- `agent-runner.ts` — Spawns agent processes via `packages/core/src/agents/`. Persists messages/tool_calls and emits WebSocket events via `ws-broker`. Supports session resumption.
- `ws-broker.ts` — Singleton pub/sub that broadcasts WebSocket events to all connected clients. Single multiplexed stream (not per-thread).
- `pipeline-manager.ts` — Manages multi-step agent pipelines.
- `pty-manager.ts` — Terminal/PTY session management with multiple backends (headless-xterm, bun-native, node-pty).
- `browser-session-manager.ts` — Browser sessions shared by the Browser Panel and the agent's `funny_browser` tools, on [agent-browser](https://github.com/vercel-labs/agent-browser) (`browser-engine/`, openspec `agent-browser-engine`): a tab of the desktop app's embedded browser when its relay is found (`browser-automation/desktop-relay.ts`), else of a headless Chrome on the runner; there is no other engine. See [openwiki/integrations/agent-browser.md](openwiki/integrations/agent-browser.md).

**Key services (server):**

- `project-manager.ts` — CRUD for projects. Validates that the path is a git repo before creating.
- `runner-manager.ts` — Manages remote runner instances (registration, heartbeat, project assignments).
- `project-repository.ts`, `thread-event-repository.ts`, etc. — Database repositories for persistent state.
- `automation-scheduler.ts` — Owns the automation cron; each run starts a read-only thread on the automation owner's runner via `runner-thread-launcher.ts` (`startThreadOnRunner`, which delegates to the `modules/threads` creation use case — the same code as `POST /api/threads`). Runs complete in `automation-runs.ts` from the persisted terminal thread status. A scheduled tick is skipped while the automation's previous run is still `running` (for under `STALE_RUN_MS`, a day); manual runs are not. Each scheduled occurrence is taken with a compare-and-set on `next_run_at` before its run starts (`claimOccurrence`, `services/schedules.ts`), so several server processes start one run per occurrence. An automation may have a **check** (openspec `repo-automations`): a command its owner's runner runs first in a clean temporary worktree (`automation-check-run.ts`; runtime `automation-checks.ts`), whose new output lines start the agent in a read-only thread; with nothing new the run ends without a thread. With `issues` set, the agent only proposes issues in a validated answer and the server opens them (`automation-issues.ts`), at most one per finding; the permanent issue that groups them is refused by the factory. An automation may be defined by a file of the default branch (`.funny/automations/*.yaml`, `services/repo-automations/`): one member at a time has it on, a changed check waits for that member's approval, and the repository is always the project OWNER's, never one resolved from a member's checkout. Only a member sets a check or its issues, never an agent's tool. See [openwiki/architecture/pipelines-and-automation.md](openwiki/architecture/pipelines-and-automation.md).
- `factory/` — The server-run issue factory: `factory-watcher.ts` polls each enabled factory's repo for labelled issues and runs its flow (`issue-to-merge` by default, read from the repo's DEFAULT branch) AS THE ENABLER, through `factory-flow-runs.ts` and the server `ActionProvider` (`factory-action-provider.ts`): agent steps are threads on the enabler's runtime (later steps follow up on the first thread), `wait_ci` / `merge` use the App token capped by the enabler. A step reaches the run, its threads, its issue, its pull request, the factory's gates and its other runs only through six step capabilities built once per attempt (`engine/factory-step-capabilities/`, openspec `factory-step-capabilities`); each step module takes the ones it uses (`Pick<StepCapabilities, …>`), and no member is optional (a feature a host lacks is `null`, checked at compile time). Add a step input to its capability and builder, never as a new optional field; tests build the provider from a flat host with `testProvider` (`testing.ts`). Turning a factory on (`factory-settings.ts`) gates on `validateFlow` (openspec `factory-flow-bootstrap`): enabling is refused (`409 flow-not-ready` or `503 flow-not-checked`) unless the configured flow loads and is proof-ready. Guided flow setup (`factory-flow-setup.ts`, `factory_flow_setups`) runs a `factory-setup` worktree thread on the member's own runner with deterministic stack detection (`detectTestStack`), verifies every generated `regression_proof` rule in a clean checkout at the base commit (never the agent's worktree), and commits only after the member confirms (with a pull-request fallback when branch rules reject a direct push). Every agent thread the factory starts that is not a `spawn_agent` step (triage, spec, review, comment triage, sentinel, lane sync / finish / finish analysis, flow setup) resolves its provider, model and effort with `resolveStageAgent` (openspec `factory-stage-agents`): the member's choice per stage (`stageAgents`), the flow step's options, the project's defaults; a read-only stage only runs on `claude` / `codex` and is refused (never moved to another provider) otherwise. A `review` step (`factory-review.ts`) judges the pull request's head commit on its own read-only thread, never the implementer's; `merge` needs its passing verdict for the commit it merges and an allowed risk class (`.funny/**` and `.funny.json` are default sensitive paths), and runs one at a time per repository on a branch brought up to date with its base (`factory-merge-lane.ts`); where the base requires GitHub's merge queue, it lets go of the lane once GitHub accepted the pull request, so GitHub batches the merges. Each gate decision (triage, spec, admission, CI, review, proof, risk, merge, integrate, PR comments) is a row in `factory_gate_outcomes`, written only by `runs/factory-gate-outcomes.ts` (steps through `record.gates`) and resolved once by compare-and-set; no gate reads it (openspec `factory-gate-outcomes`, audit: `scripts/factory-gate-audit.ts`). Runs resume after a restart by replaying recorded threads; stop / retry / take-over live in `factory-run-control.ts` (take-over only on the thread OWNER's follow-up, never a steer sharee's). A thread's agent reaches its owner's factory through the `funny_factory_*` MCP tools (`factory-agent-tools.ts`, openspec `factory-agent-tools`): it lists runs, reads one in detail (steps, triage, reviews, threads by role, and who applied which control from which thread), retries, stops or marks one as done or closes a replaced run's pull request (named controls the board has; never a state the agent names), and sends existing issues to the factory (`funny_factory_send_issues`, `data:factory_submit_issues`: the Issues tab's send, `createIssueSender`, with the factory's default flow unless one is named; never creates an issue). Which controls a run offers, and its reason, are decided once on the server from the stored run (`offeredFactoryRunControls` / `decodeFactoryRunReason` in `@funny/shared/contracts/factory-run-vocabulary`, openspec `factory-run-vocabulary`) and sent with every run view; the run control refuses one the run does not offer, and the board and the agent only word what they get (`fitness:factory-run-vocabulary`), and ASKS for a merge approval; only a member's browser session approves, for the commit shown (`expectedSha`). Do not add a path from the runner's data channel to `approveMerge`. See [openwiki/architecture/issue-factory.md](openwiki/architecture/issue-factory.md).
  - **Kinds of change (`factory-change-kinds`).** What the regression proof runs depends on the kind triage names in the contract or a member sets (`factory.setChangeKind`, `steer`, audited; never an agent's tool): `behavior` (default, strict), `tests`, `cleanup`. It is a claim: `proofPlanOf` (`test-guard`) checks it for each head against the flow's `change_kinds` and the pull request's files, and what does not hold is proved as `behavior`. Do not read a kind anywhere else to skip a proof. See [openwiki/architecture/issue-factory.md](openwiki/architecture/issue-factory.md).
  - **Account usage limit (`factory-account-limit-pause`).** The runner reports a turn cut by the provider account's usage limit as `errorReason: 'account_limit'` (with the reset time) on `agent:result`. The factory's thread waiter does not fail such a step: through the run's `accountLimit` hooks it notes the enabler's pause (`factory_account_pauses`, compare-and-set in `runs/factory-account-pauses.ts`), shows the run's `account-limit` reason, and continues the same thread once the pause lifts or the run is its probe. Each tick moves the pause along (`engine/factory-account-limit.ts`: a probe after the reset, back to paused when lost) and, while it holds, admits nothing and fires no trigger. `factory.resumeAccountLimit` (`steer`, audited) is Resume now. See [openwiki/architecture/issue-factory.md](openwiki/architecture/issue-factory.md).
  - **Merge durability (`factory-outcomes-over-time`).** For 14 days after a run merges, the watcher's `merge durability` phase (`engine/factory-durability-sweep.ts`) checks hourly for its merge reverted, its issue reopened or a follow-up issue referencing it, through `IssueTracker.activitySince` / `CodeHost.commitsSince`, and records `held` or `regressed` once in `factory_merge_checks` (module `durability`, compare-and-set). The outcome breakdown and the run view read it; no gate does, and a result never changes the run. See [openwiki/architecture/issue-factory.md](openwiki/architecture/issue-factory.md).
  - **Pull request comments (`factory-pr-comments`).** Opt-in per factory (`pr_comments_since`). The watcher records comments on a run's open pull request in `factory_pr_comments` (`runs/factory-pr-comments.ts`, a compare-and-set state machine). Only comments from writers and listed bots count, never the factory's own (marked with `PR_COMMENT_MARKER`). A recorded comment the factory has not acted on holds `merge` (`pull request comments`). For a parked run, a read-only comment triage (`roles/factory-pr-comments.ts`, started and polled by `engine/factory-pr-comment-sweep.ts`) answers each comment. The server posts the replies from templates. Requested changes go to the implementing thread as triage's restatement, never the comment's text. A new head then reopens the run like a take-over. A lane's finish pull request is not a run: its comments belong to the lane (`lane_id`), and each requested change opens a follow-up issue with the lane's label that the factory works in the lane (`roles/factory-lane-pr-comments.ts`, `engine/factory-lane-comment-sweep.ts`, openspec `factory-delivery`); a merged run is never reopened, and the finish pull request is rebuilt once those runs merged. See [openwiki/architecture/issue-factory.md](openwiki/architecture/issue-factory.md).
- **Factory modules (`factory-module-boundaries`).** The files above live in one folder per responsibility under `services/factory/`: `notices` (change notices for the browser relay, openspec `factory-change-events`; imports nothing, `runs`/`gates`/`engine` import it), `test-guard`, `host` (the two ports to the system that hosts the factory's issues and code, `IssueTracker` and `CodeHost`, and the records rules read of it; it imports no other module), `github` (GitHub's adapter of those ports), `runs`, `runner-jobs`, `flow`, `flow-setup`, `landing` (merge queue, batches, merge lane), `proof`, `lanes`, `settings`, `role-runner` (a read-only role's thread, from launch or adoption to its validated answer and freed checkout; its titles), `roles` (triage, review, sentinel, spec), `admission` (which queued run starts and why each other one waits, pure: the watcher reads the facts it asks for) and `engine` (watcher, flow runs, action provider, queue, run control). Code outside a module imports only its `index.ts`. Which module may import which, and which may read the database or another server service, is one table: `MODULES` in `scripts/fitness/check-factory-modules.ts` (`fitness:factory-modules`, in `bun run lint`). Put a new file in a module, never at the folder's root; export a name from the index only when code outside the module uses it. The table declares no exception (`EXCEPTIONS`): `roles` imports nothing of `engine`, and a role reaches its thread only through `role-runner` (openspec `factory-role-runner`). Adding an exception needs a design. Only `github` knows GitHub (openspec `factory-host-ports`, [ADR 0003](docs/adr/0003-factory-host-ports.md)): the same check fails on a factory file outside it that imports `@funny/core/github-app` or names a `Github…` identifier, and only `engine` imports `github`, at `resolveFactoryHost` (`engine/factory-host.ts`). A rule takes the port members it uses (`Pick<CodeHost, …>`), decides a failure from `HostCallError.kind`, never an HTTP status, and handles the two members a host may lack (`dependencies`, `pullRequests.queue`, `null` when absent). Add a host type to `host/`, never an import of the client package.

**Core modules (`packages/core/src/`):**

- `git/process.ts` — Cross-platform process execution with concurrency pools (`gitRead`, `gitWrite`, `execute`). All git and shell commands go through this.
- `git/git.ts` — High-level git operations (diff, stage, commit, push, branch management).
- `git/worktree.ts` — Git worktree create/list/remove operations.
- `git/github.ts` — GitHub CLI (`gh`) integration for PRs and repo operations.
- `agents/` — Agent process factories and providers (Claude SDK, Codex, Gemini ACP, LLM API).

**Route groups:**

- `/api/projects` — CRUD + branch listing
- `/api/threads` — CRUD + start/stop agents + send follow-up messages
- `/api/git/:threadId/*` — Diff, stage, unstage, revert, commit, push, create PR
- `/socket.io/` — Browser realtime endpoint (Socket.IO, multiplexed for all threads; `services/socketio/`)
- `/api/runner-grpc/ws` — WebSocket carrier for the runner gRPC connection (`RUNNER_GRPC_WS_PATH`)
- `/api/browse` — Filesystem browsing (drive roots, directory listing, repo name detection, git init)

### Client Architecture

**State management:** server-backed entity state lives in the **data layer** (`src/data/`, TanStack DB collections plus a shared query-core `QueryClient`). Zustand stores (`stores/project-store.ts`, `stores/thread-store.ts`, `stores/ui-store.ts`, …) hold UI state and the loaded thread payload (messages, tool calls) only. `stores/app-store.ts` remains only so tests and stories can seed the three stores with one `useAppStore.setState`; production code selects from `project-store` / `thread-store` / `ui-store` directly (`fitness:client-data-layer` fails on an `app-store` import outside tests and stories), because the facade's hook subscribes to all three stores and rebuilds their combined state on every change.

**Data layer (`packages/client/src/data/`).** One `DataLayer` per session (`data/runtime.ts`), recreated when the user or active organization changes, so a logout drops every collection and cached request in one step. Each entity has its own folder (`threads/`, `projects/`, `templates/`, `git-status/`, `automations/`, `comments/`, `background/` (jobs + watchers), `activities/` (background activities: clone, worktree setup, git workflow), `approvals/`, `runner/`, `pull-requests/`, `profile/`, `queue/`, `context-usage/`):

- **Collections** hold rows with per-row writes (threads, projects, templates, git status, follow-up queues, context usage, …). **Queries** on the shared `QueryClient` hold request-shaped data without per-row writes (runner providers, ACP models, branch listings in `projects/branches.ts` (also the source of a project's current branch: `useProjectCurrentBranch` / `readProjectCurrentBranch`), PR detail and review threads, the user profile in `profile/`). Freshness (`staleTime`) and in-flight de-duplication replace the old per-store cooldown and `loading` maps. Do not add a `lastFetch` / cooldown map to a store.
- **Reads:** components import only from `data/*/hooks.ts` (live queries; unchanged rows and lists keep their references). Non-React code reads through `data/*/read.ts`. Only `hooks.ts` files may import React; the rest of `src/data/` stays renderer-independent.
- **Writes:** user actions go through `data/*/actions.ts`: optimistic transactions that show at once and roll back with a toast on failure (`data/optimistic-write.ts`). Server responses and realtime events become synced writes through the entity's loaders / `apply*Event` functions. A confirmed write **fences** the fields it changed (`data/threads/merge.ts`), so an older in-flight response cannot revert them. Writes the UI waits on anyway (queue edits, profile saves) skip the optimistic step and record the server's confirmed response.
- **No browser globals:** `src/data/` must not use `localStorage`, `window` or other DOM globals (`fitness:layering`, which also matches comments). Persistence belongs at the `stores/` boundary: e.g. the WS handlers save the context-usage row the collection wrote, and `selectThread` restores it with `restoreContextUsage()`.
- **Resync:** on reconnect, `data/resync.ts` invalidates every query and refetches the ones with a mounted reader.
- **Tests and stories** seed through the entity's `testing.ts` where one exists (`seedProjects`, `withProjects`, …) or `seedPR`, and reset with `replaceDataLayer(createDataLayer(...))`.
- **Guardrail:** `scripts/fitness/check-client-data-layer.ts` (in `bun run lint`) fails on collection writes outside `src/data/**` (the one shim is `stores/thread-row-writes.ts`), and on reintroducing the removed Zustand thread index (`threadsById`, the bucket arrays) or its helpers.

**Thread rows.** Every thread row lives once, in the threads collection (`data/threads/store.ts`). List membership and order per project, scratch and shared bucket are list metadata (`data/threads/list-meta.ts`), not copies of rows. Read rows with the hooks re-exported from [`lib/thread-selectors.ts`](packages/client/src/lib/thread-selectors.ts) (`useThreadById`, `useThreadsForProject`, `useScratchThreads`, `useSharedThreads`, `useThreadsByProject`). Read the open thread's changing fields (status, title, branch) through `stores/thread-view.ts` or the `stores/thread-context` hooks, not off the loaded payload, which is a load-time snapshot. Realtime row patches (status, `lastAssistantMessage`, cost, stage) go through `patchThreadRow` in `stores/thread-row-writes.ts`. `stores/thread-mutations.ts` only patches the loaded payload map (`threadDataById`) and its `activeThread` mirror.

**Focused thread.** Which thread the user has open, and which ones are on screen (GLOSSARY.md, "Threads on screen"), is answered by one module, `lib/thread-focus.ts` (`focusedThreadId`, `isThreadFocused`, `visibleThreadIds`), and by `useFocusedThreadId()` in React: the grid's selected column while the grid is shown, else the thread the URL names, else none. The thread store's `selectedThreadId` / `activeThread` are the LAST thread opened and outlive its page: do not read them, nor the grid's selection or the URL's thread, to decide what the user is looking at (`fitness:thread-focus`). An action about a named thread names it (`refreshThread(id)`). After a gap in the realtime stream, `resyncThread` / `resyncLoadedThreads` refetch the visible threads, the focused one first, and mark the other loaded ones stale; a column refetches when it comes back on screen (`refreshIfStale`). A grid column downloads and mounts its thread the first time it comes on screen, or at once when it is the selected one, and then stays mounted (`components/live-columns/use-has-appeared.ts`). The server is told every mounted column is open (`hooks/open-threads-announcer.ts`).

**Real-time updates:** `hooks/use-ws.ts` connects to the server with `socket.io-client` and dispatches realtime events to the store (agent:message, agent:status, agent:result, agent:tool_call).

**UI components:** Built with shadcn/ui (Radix UI primitives + Tailwind). Components in `components/ui/` include Button, Select, Dialog, ScrollArea, Tooltip, and Collapsible.

**Key components:**

- `AppToolbar` (`components/app-toolbar/`) — The app toolbar, one row of icons across the top of the window in every view (openspec `composed-views`): the organization, the views, add project and new thread on the left; the project filter, the thread search, the activity panel, **More** and the user's menu on the right. It is the same in every view, and a view's header repeats none of them. New thread does what the shown view registers (`useNewThreadActionRegistration`: a grid column, the board's backlog); from any other view it opens the grid, which starts the thread. Its test ids keep the older `app-sidebar-` prefix. The views opened now and then (analytics, artifacts, code tours) are in its **More** menu; the automation inbox is there too, and gets its own button only while it has pending items or is open. Projects are picked with the **project filter**: the funnel `ProjectScopeButton` in the app toolbar, which opens the command palette (Ctrl+K), a multi-select project filter only (a click adds or removes a project; no settings, no add project). The thread list's `⋯` menu (`ThreadListMenu`) holds the sort and the grid size. The pick is the **project scope** (`lib/project-scope.ts`, read and changed through `useProjectScope`): a filter, never a place. A scoped view (`/kanban`, `/factory`, `/inbox`, `/list`, `/analytics`) carries it in its query (`?projects=<id>,<id>`; build its links with `scopedViewPath`); the threads and grid views (`/`, `/projects/<id>[/threads/<id>]`, `/grid`, `showsScope`) show it in the same query, which sets it when a link names projects and is filled from the pick remembered on the device when it names none; anywhere else it is that remembered pick alone, and the project in a page's path (`/projects/<id>/threads/<id>`) is that page's project, not the scope. Views that need one project (workflows) are offered only with exactly one picked. The user's menu holds preferences, **Project settings** (`ProjectSettingsDialog`: a searchable list of the projects whose choice opens that project's settings; it never filters), shortcuts and logout. Nothing hides it; Ctrl+B / Cmd+B shows and hides the left pane (`navigator-store`). Views open through `useViewSwitch` (`hooks/use-view-switch.ts`), whose navigations carry `VIEW_SWITCH_STATE` so the view is restored as the user left it.
- `Sidebar` — The thread list: the navigator of the threads and grid views (project accordion, thread rows with status badges, scratch and shared threads, search). It has no project picker or user menu (the user menu is in `AppToolbar`).
- `NewThreadDialog` — Thread creation with mode (local/worktree), model (haiku/sonnet/opus), branch selection, and prompt
- `ThreadView` — Chat-style message display with tool call cards, input and stop button, under the thread's own header (`ProjectHeader`: breadcrumb, title, preview, share, ⋮)
- **Views (`lib/views/registry.ts`, openspec `composed-views`, `unified-tool-workbench`).** Every view is **single** (fills the window under the app toolbar, no tools: workflows, analytics, all-threads, external session, add project; it hides the workbench without closing its tabs) or **composed** (a navigator, a main dock and the workbench of the tools it accepts: threads, grid, and the board views inbox, kanban and factory, which share their tools; board views drop Stash, Worktrees and the test runner, and their Changes and History show only an open thread's git (`threadTools`); the factory alone also accepts Factory lanes and opens it by default: a view's `defaultTools` open once, tracked in its saved workspace, so closing one is remembered). Settings and Preferences are not views: they are a dialog over the current view (`components/settings/SettingsDialog.tsx`), opened with `openPreferences` / `openProjectSettings` from `ui-store`; an old `/preferences/:page` or `/projects/:id/settings/:page` URL opens it and goes back to the page under it (`use-view-route-sync.ts`). `resolveActiveView` (read through `useActiveView`) is the one place that decides the active view and the precedence between view flags; do not add another `isFullScreenView`-style expression in `App.tsx`. A view lists the tools it accepts (`tools`, `viewAcceptsTool`). Each composed view keeps its own workspace (`stores/view-workspaces.ts`, `hooks/use-view-workspaces.ts`, planned by the pure `planViewEntry`): location and open tools are saved while it is shown and restored when it is entered from the view switcher or back from a single view (a board view opens on its board: a thread that was open beside it is not restored); a link wins over the saved state, and a tool the view does not accept is closed. A workspace saved by an older build maps its docks onto tools (`savedWorkspace`). A board view's board fills the navigator and the center. A thread opened from the kanban board or the factory queue (`?left=<view>`) shows in a popup over it (`components/BoardThreadPopup.tsx`, `threadInPopup` in the registry), which covers the board only, so the workbench and the terminal stay usable; the inbox narrows to a column beside its thread. The URL alone names the left view (`lib/left-view.ts`, `useLeftView`): never keep it in a store, and open a thread from a left view through `useLeftViewPath`.
- **Workbench (openspec `unified-tool-workbench`).** The right side of a composed view is one Dockview area of ordinary tool tabs (close, drag, split, float, popout): Changes, History, Stash, Worktrees, Pull Requests, Actions, Issues, Files, Browser, Desktop, Comments, Activity, Factory lanes and Terminal. Every tool is declared once in the catalog `TOOLS` (`lib/tool-panels/registry.ts`: group, icon, title, keywords, Alt key, `?panel=` values with the legacy `review` / `github`, singleton or multi-instance, default area, availability); its component is in `components/workbench/tool-components.tsx`. Open, focus and close a tool only through the workbench controller (`components/workbench/workbench-controller.ts`: `openTool`, `toggleTool`, `closeTool`, `openLauncher`, `toggleWorkbench`): Dockview owns the tabs (`tool:<id>` panels), the controller is their only writer, and `stores/workbench-store.ts` is a read-only mirror for React; `fitness:workbench-tools` fails on a `tool:` panel id outside `components/workbench/`. The tab bar's `+` opens a New tab, the searchable launcher (`ToolLauncher`, grouped, filtered by the view and the open thread). There is no tool rail: `PaneToggles` (`components/pane-corners/`), one button fixed at each top corner of the views' area, shows and hides the left pane (`stores/navigator-store.ts`, and Ctrl+B) and the workbench (and Ctrl+Alt+B), keeping its tabs; a header that can lie under a corner takes `ref={cornerClearance}` and `CORNER_CLEARANCE` to make room, and never has a toggle of its own; an empty workbench shows a New tab. Every tool is a singleton but the Terminal; the Browser is the thread's one browser, its tab kept in step with `browser-panel-store`'s `open` by `useBrowserTabSync`. The Terminal keeps its bottom area (Ctrl+`) and, opened from the launcher, is the same `bottom:` panel placed in the workbench (`placement: 'right'`). The test runner is a center view the launcher also lists. `stores/dock-state.ts`opens and closes tools by id for the view workspaces (the controller, or`side-dock-state`for the terminal and the tests). Add a tool to the catalog and to the views that accept it, never as a new boolean or header button. The mobile layout keeps`ReviewPane`and`ui-store.openPanels.right`.
- `ToolCallCard` — Collapsible card showing tool name, summary, and expandable JSON input
- `ReviewPane` — Git diff viewer with stage/unstage/revert/commit/push/PR actions
- `PromptInput` — Textarea with model/mode selectors (shadcn Select) and send/stop buttons

**Styling:** Tailwind CSS 3 with CSS variable-based theming (shadcn/ui). Uses `cn()` utility from `lib/utils.ts` (clsx + tailwind-merge). Custom scrollbar styles and animations defined in `globals.css` and `tailwind.config.ts`.

**Path alias:** `@/` maps to `packages/client/src/` (configured in both vite.config.ts and tsconfig.json).

### Scratch threads

A **scratch thread** is a lightweight, projectless thread for "bounce ideas / try a regex / sketch throwaway code" workflows — same chat / tool-call / WS pipeline as a normal thread, but with no project, no git, and no worktree.

- **DB shape:** `threads` row with `is_scratch = 1`. `project_id` is `NULL`; the TS type uses `projectId: string` with `''` as the sentinel at the boundary. `Thread.isScratch` is optional at the type level (DB column is NOT NULL with default 0).
- **Working directory:** `~/.funny/scratch/<userId>/<threadId>/` on the runner. Created lazily on first agent start by `agent-lifecycle.ts`. Removed on thread delete: the server asks the runner's `DELETE /api/threads/:id/scratch` (`runtime/routes/thread-workspace.ts` → `services/workspace-cleanup.ts`), which derives the path from the caller's signed identity.
- **Always `mode = 'local'`.** Worktree mode is disabled. The server route + runtime schema both reject `mode !== 'local'` with `400 scratch-thread-must-be-local`.
- **No git, ever.** `/api/git/:threadId/*` returns `400 git-not-allowed-for-scratch` for any scratch thread. The client hides the review pane, diff, commit, push, and PR affordances.
- **Per-user isolation.** Each user only sees their own scratch threads — same trust boundary as the per-user runner model. Cross-user access returns `404` via the existing ownership check.
- **Single source of truth: named predicates.** All divergence between scratch and normal threads is consolidated behind two predicate modules — DO NOT sprinkle `if (thread.isScratch)` elsewhere. When you discover a new axis of divergence, add a predicate there, not at the call site:
  - **Runtime:** `packages/runtime/src/services/thread-context.ts` — exports `resolveThreadCwd(thread, project)`, `canDoGitOps(thread)`, `isScratchThread(thread)`, `scratchPathFor(userId, threadId)`. Use these in services / route handlers / agent lifecycle.
  - **Client:** `packages/client/src/lib/thread-variant.ts` — exports `isScratch(thread)`, `canDoGitOps(thread)`, `canShowPowerline(thread)`, `canConvertToWorktree(thread)`, `canFetchGitStatus(thread)`, `getThreadRoute(thread)`, `getSidebarBucket(thread)`. Use these in components / stores / hooks. The store-level helper `findThreadById(threadId)` in `stores/store-bridge.ts` provides id-based lookup when only the id is in scope.
  - **Guardrail:** `scripts/fitness/check-scratch-predicates.ts` (`fitness:scratch-predicates`, in `bun run lint`) fails on a read of `.isScratch` in `packages/{client,runtime}/src` outside those two modules. Copying the field into another `isScratch` field is allowed; request flags (create / list inputs, the compose form's mode) are listed in its `REQUEST_INPUTS`.
- **Sidebar storage.** Scratch and project threads are rows in the same threads collection; only their list metadata (`data/threads/list-meta.ts`) puts them in the scratch or project bucket. WS handlers that update sidebar-visible fields go through `patchSidebarThread(threadId, updater)` in `stores/thread-ws-handlers/shared.ts`, which writes the row through `patchThreadRow` (`stores/thread-row-writes.ts`). Never write the threads collection outside `src/data/` and that shim.
- **Routing.** Compose: `/scratch/new` (triggered by `startNewScratchThread()` in `ui-store.ts`). Detail: `/scratch/:threadId`. Use `getThreadRoute(thread)` from `thread-variant.ts` to build URLs — both scratch and normal routes are covered.
- **Compose-mode flag.** `ui-store.ts` exposes `newThreadIsScratch` + `startNewScratchThread()` / `cancelNewThread()` for the new-thread input branch. `ThreadView` reads this flag to render the scratch compose UI (no `ProjectHeader`).
- **Git middleware.** `packages/runtime/src/routes/git.ts` returns `400 git-not-allowed-for-scratch` for every git request against a scratch thread. The client's `canFetchGitStatus(thread)` is the matching predicate — both layers stay aligned.
- **v1 scope.** No per-project scratch entry point, no age-based cleanup, no "promote scratch → project", no team-shared scratch. Templates/automations are allowed at the type level but not surfaced in the v1 compose UI.

## Authentication

The app always uses [Better Auth](https://www.better-auth.com/) with cookie-based sessions. On first startup (only when no users exist yet), a default admin account is created automatically by `packages/server/src/lib/auth.ts`:

- **Username:** `admin` (override with `ADMIN_USERNAME`; email defaults to `admin@local.host`, override with `ADMIN_EMAIL`)
- **Password:** there is no static default. If `ADMIN_PASSWORD` is set and passes the password policy (`lib/password-policy.ts`: at least 10 characters with uppercase, lowercase and a digit), it is used. Otherwise a random password is generated and written to `<data dir>/admin-password.txt` (`~/.funny/admin-password.txt` by default, mode `0600`); only the file path is printed to stderr, never the password. A weak `ADMIN_PASSWORD` is rejected (audited) and falls back to a generated one. Delete the file after first login and change the password.

The admin can create additional users from **Settings > Users** in the UI. Self-registration is disabled. Every Better Auth endpoint that sets a password (change, reset, admin create / set) runs the same policy in a `before` hook (`validateAuthRequestPassword`, `lib/password-policy.ts`).

**Key details:**

- Sessions expire after 7 days
- Auth secret is auto-generated and stored at `~/.funny/auth-secret`
- Each user only sees their own projects, threads, and automations
- WebSocket events are filtered per user
- Removing or banning a user ends every credential of the account, not only its sessions: `isActiveAccount` (`server/services/account-state.ts`) is asked by runner bearer authentication, invite tokens, provisioning tokens and enrollment polling, and Better Auth's `databaseHooks` run `services/account-revocation.ts` (removal deletes the runners, registration tokens and memberships; a ban ends the open runner sessions and keeps the rows). A new kind of credential must ask `isActiveAccount` too
- A bearer the server issues and must show again (a runner's token, a runner invite token, an organization invite link) is stored as its hash plus a copy encrypted with the keyring (`server/lib/stored-token.ts`), never in clear: look a presented one up with `hashToken`. One that is shown only once keeps its hash alone
- An invite link lasts as long as its creator could make it: `routes/invite-links.ts` asks on every use that the creator is an active org admin with at least the link's role, and lists a link's token only to a member who may grant its role
- A session that says `admin` is read from the store, not from Better Auth's cookie cache (`middleware/auth.ts`)
- Work that starts with nobody asking (an automation's tick, the factory's) asks `mayStartWork` (`server/services/work-access.ts`): an active account that still holds `steer` on the project. Otherwise the automation or factory is turned off, audited
- The per-account sign-in lockout counts by the user Better Auth will check (`middleware/login-throttle.ts`): the field the path reads, from an `application/json` body, resolved to the user's id; any other body is refused
- A browser keeps the interface state of one account (`funny:state-owner`, `lib/logout-cleanup.ts`). Put a signed-in user in the client with `useAuthStore.getState().adoptUser`, never `setState`: another account's state is removed and the page reloads first
- A local path is not a membership: `setMemberLocalPath` keeps a non-member's path (someone who reaches the project through an organization) in `project_local_paths`, which no access decision reads
- SQLite is the default database; PostgreSQL is optional (set `DATABASE_URL`)

### Deployment Architecture

The server and runner are **always separate processes** — the runner is never embedded in the server.

- **Server** (`packages/server`) — Handles authentication, serves the client UI, and owns the database. Proxies all agent/filesystem/git requests to runners. The server is the single entry point for all client requests.
- **Runner** (`packages/runtime`) — Stateless process that executes agent work (spawning Claude CLI processes, managing git worktrees, PTY sessions). Runners dial out to the server over **gRPC** (`runner.v2` protocol; runtime `services/grpc-runner-client.ts`, server `services/grpc/`), so they can work behind NAT. The runner has **no database** — all data is proxied to the server via the gRPC data channel (`data:*` messages). Server → runner HTTP requests travel inside the same connection as gRPC `tunnel` frames.

The gRPC connection has two carriers:

- **Direct** — `RUNNER_GRPC_ENDPOINT` (e.g. a private network address such as `server.railway.internal:50051`). A bare `host:port` has no TLS and is refused outside a private network: write `https://` (or `http://` to accept cleartext).
- **WebSocket carrier** (default when `RUNNER_GRPC_ENDPOINT` is unset) — the runner derives `wss://<TEAM_SERVER_URL host>/api/runner-grpc/ws` and pipes gRPC bytes through it (`runtime services/grpc-websocket-bridge.ts`, `server services/grpc/websocket-carrier.ts`). The carrier only moves bytes; the protocol and per-stream authentication stay in gRPC. It does authenticate the upgrade itself: the runner sends its token as `Authorization: Bearer`, and a bad token gets 401. Runners from before that check send no token; they get a separate pool (64 sockets, 4 per address, closed if silent for 10 s) so they cannot crowd out authenticated runners. Set `RUNNER_GRPC_WS_ALLOW_UNAUTHENTICATED=false` to refuse them once every runner is updated.

Data flow: `Browser ⇄ Server` over Socket.IO; `Server ⇄ Runner` over gRPC (direct or WebSocket carrier).

**Deploying to Railway (production):** the prod stack runs on Railway as two services (`funny-server`, `funny-runner`) plus Postgres. See [docs/guides/railway-deploy.md](docs/guides/railway-deploy.md) for the connect + deploy runbook — how to load the project token (`source` `.env.railway-token.local`, never `cat` it), `railway up --service …`, verifying builds, and the rule that a new Claude model needs **both** a server deploy (model registry) and a runner deploy (the Claude Code version its build pins).

Configuration:

- `TEAM_SERVER_URL` — **Required** on the runner to connect it to the server
- `RUNNER_AUTH_SECRET` — **Required** shared secret for runner ↔ server authentication
- `DATABASE_URL` — Optional PostgreSQL connection string on the server (default: SQLite at `~/.funny/data.db`)

> **Runners are not sandboxed.** A runner pointed at a remote `TEAM_SERVER_URL` effectively grants that server shell execution in the runner's `$HOME` (git ops, pre-commit hooks, Claude CLI spawn, PTY shells, access to saved GitHub tokens / provider keys). In the Electron desktop app, the embedded browser CDP relay is bound to `127.0.0.1` with a per-launch bearer token and restricted to embedded browser tabs (never the funny UI `WebContents`), while same-user local processes share the runner's OS-user trust boundary. Only connect runners to central servers you trust, and prefer running each runner under a dedicated OS user / VM / container. See the **Machine B — Runner** section in [INSTALL.md](./INSTALL.md) for the full trust-boundary notes.

### Per-User Git Identity

Each user can configure their own git identity and GitHub credentials from **Settings > Profile**:

- **Git Name / Email** — Used as `--author` on commits and merges
- **GitHub Personal Access Token** — Used as `GH_TOKEN` for push and PR operations

Tokens are encrypted at rest using **AES-256-GCM** with a rotatable keyring (`packages/shared/src/lib/crypto.ts`). The keyring is auto-generated on first use and stored at:

```
~/.funny/encryption.keys.json   # plus the legacy ~/.funny/encryption.key, still read as keyId "legacy"
```

On the server, `FUNNY_ENCRYPTION_KEYS` (JSON: `{"active":"k1","keys":{"k1":"<hex-64>"}}`) replaces those files and is read-only — useful when the data dir is not persistent. It must contain every key that encrypted existing rows. The source is chosen in `packages/server/src/lib/server-secrets.ts`.

> **Important:** If the keyring is lost, any previously saved GitHub tokens become unrecoverable. Back it up if needed. The files are created with restricted permissions (`0600`) and refused if readable by others.

### GitHub access in sandbox threads (GitHub App)

A sandbox never receives the owner's PAT: anything in a sandbox can be read by the agent, a steer sharee or a prompt injection. The data channel refuses GitHub secrets to sandbox runners (`touchesGithubSecret` in `server/services/data-scope.ts`). Instead the server holds the deployment's **GitHub App** and mints, per sandbox thread, an installation token restricted to the thread's repository, valid for an hour, with permissions capped by the owner's own access (checked on the server with the owner's GitHub connection or PAT). The App JWT, the repository-scoped installation token issuer, the in-workspace token writer and the pull request follow-up (`createPullRequestCi` over `createRepoGithub`: CI state, mark ready, auto-merge / merge when clean, comment, branch deletion, with a caller-supplied repository token) are shared with the issue factory in `@funny/core/github-app`; the server adds the owner-access cap in `server/services/github-app/` (`token-issuer.ts`, `sandbox-tokens.ts`). `runtime/services/sandbox-github-auth.ts` feeds the writer, which writes the token to gh's `hosts.yml`, points git at `gh auth git-credential` and renews it 5 minutes before it expires (inside the server's 10-minute reuse margin; both in `@funny/shared/github-app-token`). The writer also takes a caller-chosen gh config directory and git config file, so a worktree run can leave the user's own gh login and git credentials alone. Only the thread's own sandbox runner can ask (`data:get_github_app_token`, declared `sandbox: 'only'` in the data operation catalog, from which `SANDBOX_ONLY_TYPES` is derived).

- **One App per deployment** (its key mints tokens for every installed repository, so it cannot be shared). An admin connects it in **Preferences > GitHub** (GitHub's manifest flow, the `githubApp` tRPC procedures plus the REST callback; or an existing App by its ID and private key, `githubApp.connectExisting`, checked with GitHub's `GET /app` as that App before it is stored; the key is stored encrypted in `instance_settings`) or sets `GITHUB_APP_ID` / `GITHUB_APP_PRIVATE_KEY`, which win. Install it on **selected repositories** only.
- **A user connects their own account through the App** (openspec `github-app-one-click-connect`), so no PAT is needed: `githubConnection` (tRPC, any user) answers ONE next step, decided by the server (`services/github-app/connect.ts`), and the settings page, the sandbox choice, the factory and the thread's card render it (`components/github-connect/`); never derive it again in the client. GitHub returns to the client page `/github/callback`, which completes the trip in the user's session: a return is only good for the user who started it, once, within ten minutes (`trips.ts`, with PKCE), and an installation's own `code` or `installation_id` is never used. Tokens live encrypted in `github_connections`, written only by `connections.ts`, and are renewed under a lease (`user-connection.ts`). `accessCapToken` is the one place that picks the credential that caps a user: the project's token for its owner, their connection, their PAT. A connection's token never goes to a runner (a renewal ends the copy it holds) and a repository it cannot see is `not-reachable`, never "not installed" or "no access". It needs the App's client ID and secret (kept from the manifest, or `GITHUB_APP_CLIENT_ID` / `GITHUB_APP_CLIENT_SECRET`).
- No App, not installed, or no owner access: no token, and the thread shows a `sandbox:error` card (phase `github`) saying what to do.
- A steer sharee can act on the repository through a sandbox agent without the owner's approval (the share dialog says so). Protect important branches with GitHub rulesets.

### Sandbox work backup

A sandbox thread's work is copied to its GitHub repository, so losing the machine does not lose it (details in [openwiki/operations/deployment-and-auth.md](openwiki/operations/deployment-and-auth.md)). The sandbox's runner pushes one commit to the hidden ref `refs/funny/backup/<threadId>` (`runtime/services/sandbox-backup-git.ts`, `sandbox-backup.ts`) at each turn's end, every 5 minutes while the agent runs or waits, and before the idle sweeper stops the machine. When the machine is gone (`lost` / `failed`), the owner's next message opens a new one with the copy (`server/middleware/sandbox-recovery.ts` → the launcher's `recover`). A copy that exists and cannot be restored fails the setup: never start an agent, whose work would replace the copy, after a failed restore. Copies are deleted 30 days after their thread (`sandbox-backup-cleanup.ts`), only from this server's own record of the deletion.

### Sandbox variants

A sandbox is `base`, `android`, `desktop` or `windows` (`@funny/shared/sandbox-variant`, openspec `sandbox-variants`, `sandbox-desktop-variants`, details in [openwiki/operations/deployment-and-auth.md](openwiki/operations/deployment-and-auth.md)), chosen per project and stored on the thread's sandbox, so a retry makes the same machine. A provider declares its variants in its capabilities; never branch on a provider id. Ask what a variant has with `sandboxVariantHas(variant, 'desktop' | 'android')`, never by comparing ids. What a machine runs to install and start the runner comes from `runnerCommandsFor(variant)` (`packages/sandbox/src/runner-commands.ts`), one set per operating system: do not write a shell command for a sandbox anywhere else. A `windows` sandbox (InstaBox, Windows Server 2025) has a desktop too, but no live video and no read-only thread (`sandboxVariantRunsReadOnly`), so the factory's sandbox refuses it. Runner templates are kept per variant. The device tools are gated by `canUseDevice` (`thread-context.ts`): in a sandbox only on an `android` one, for its own Android. A `desktop` sandbox is a plain Linux box with a virtual display (Xvfb, `packages/sandbox/src/desktop-install-script.ts`); there `canUseDesktop` allows every thread but a read-only one, factory runs included, and the owner's desktop Preferences, which protect their own computer, do not apply. Its desktop events name its thread in `data.threadId`: the server takes them only from a sandbox whose stored variant has a desktop, and refuses one that names no thread, which is how the user's own desktop is sent. The panel shows one desktop at a time (`shownDesktop`, `desktop-panel-store.ts`), and no `/api/desktop/*` request wakes a stopped sandbox (`middleware/proxy.ts`).

### Claude Code executable

A runner uses the host's Claude Code, never a copy packaged with `@anthropic-ai/claude-agent-sdk` (openspec `claude-cli-from-host`; the SDK's platform packages are overridden with an empty stub in the root `package.json`, and `fitness:sdk-claude-binary` fails if one comes back). One function decides the executable for agent runs, helper generations, sign-in and `claude mcp`: `resolveClaudeExecutable` in `packages/core/src/agents/claude-executable.ts` (`@funny/core/agents/claude-executable`). Order: `CLAUDE_BINARY_PATH` (set and missing is an error, never a fall-through), `claude` beside a standalone executable, the user's install (`PATH` without funny's own directory, then the usual locations), funny's own install in `<data dir>/provider-tools`. Without an explicit path, a candidate below `CLAUDE_CODE_MIN_VERSION` gives way to the next one that meets it. The version comes from `--version`, cached by the file's path, mtime and size, so a Claude Code that updates itself is seen at the next read. Do not add a second resolver or call `Bun.which('claude')`.

- **Versions:** `packages/shared/src/claude-code-version.json` holds `pinned` (what server and sandbox runners install with `scripts/install-claude-code.sh`, and use through `CLAUDE_BINARY_PATH`) and `minimum` (the oldest version funny supports). A Claude model may declare `minClaudeCode` in the registry; a test fails while a model needs more than `pinned`.
- **Start rules** (`claudeExecutableForStart`, called in `sdk-claude.ts` before `query()`): no executable, a model above the executable's version, and a read-only thread below `minimum` or on an unreadable version each fail the start with a `ClaudeCodeStartError` the thread shows; nothing is spawned and no other provider or model is tried. An unreadable version runs every model on an ordinary thread. Refusals count in `agent.start.refused` by `reason`.
- **Status:** Claude is available when an executable resolves, not when the SDK imports. The provider setup dialog shows its path, version, source, the old-version warning and the models it cannot run; the runner advertises those models (`unavailableModels`) and the picker leaves them out.

### Read-only threads

A thread created with `readOnly: true` (stored as `threads.read_only`, migration 112) runs every start of its agent read-only: the issue factory's reviewer, triage and sentinel. The runner enforces it (`isReadOnlyThread` in `runtime/services/thread-context.ts`, `readOnly` in `@funny/core/agents`): only `READ_ONLY_AGENT_TOOLS` (`@funny/shared/models`) plus the built-in sub-agents (`READ_ONLY_SUBAGENT_TOOLS` / `READ_ONLY_SUBAGENT_TYPES`, foreground only: they run in the same process, so their tool calls pass the same pre-tool check and their Bash the same sandbox; the reviewer runs its Spec and Standards axes in them), every other tool denied before any saved permission rule, `Read` / `Glob` / `Grep` (which run outside the sandbox) limited to the checkout and the role's inputs, no MCP server, no project secrets, no project `.claude/settings.json`, no hooks from the user's settings files or plugins (they run on the host, outside the sandbox: `withSettingsHooksOff`), and the repository fetched by the runner first. The agent has no network, so what it must read besides the checkout (the issue's text) comes as `roleInputs` with the thread's creation (or a sandbox's first message): the runner writes it outside the checkout (`agent-startup/role-inputs.ts`, `FUNNY_ROLE_INPUTS`) and the agent reads it with a tool. Issue text is still never inlined in a prompt. Claude's Bash runs in the SDK's OS sandbox (`core/agents/read-only.ts`: no writes to the checkout, no network, no GitHub or provider credentials, fail closed); Codex runs in a permission profile (`codexReadOnlyOverrides`) that extends its `:read-only` sandbox with the same unreadable paths, drops the credential variables from its shell, and is chosen with `default_permissions`, never together with `--sandbox` (Codex then ignores the profile); its slash commands are refused, since they start an app-server thread outside the profile. Any other provider refuses to start: Antigravity's `--sandbox` blocks no read, write or network access, and its `read_file` and `search_web` ask no permission, deny rules included (checked with `agy` 1.5.14). On a Linux host that refuses user namespaces nested in bubblewrap (Ubuntu's `bwrap-userns-restrict` AppArmor profile), `detectReadOnlySandboxMode` picks `socket-denylist`: Unix sockets are allowed and the known escape sockets hidden, a weaker mode the runner logs as a warning per thread. A runner needs `bubblewrap` and `socat` (in `railpack.json`).

### Tool policy

Every thread stores the tool policy of its agent (openspec `agent-tool-policy`, details in [openwiki/architecture/agent-execution.md](openwiki/architecture/agent-execution.md)): `threads.tool_policy`, a JSON `StoredToolPolicy` (`@funny/shared/tool-policy`) copied when the thread is created and never changed. `default` holds the owner's per-tool permissions of Preferences at that moment (`resolveToolPolicy`, `runtime/services/tool-policy.ts`, read from the stored profile); `orchestrator` holds the id only, and funny's definition in `@funny/shared/tool-policy` applies. A thread from before the change (null) runs with its owner's permissions as they are now. This is about an AGENT's tools; the access of people (admin, member, view, steer) is another vocabulary.

- **Every start runs under it.** The runner computes the start's lists from the thread (`effectiveToolLists`, in `launch-inputs.ts`'s `loadTooling`), then adds the saved "always allow" rules. An approval allows one call, never the tool: it is answered on the live process, or restarts the agent with that exact call (`approvedCall`, consumed once). The `allowedTools` / `disallowedTools` a browser sends are never used, so a watcher's or a command's wake runs like the owner's message. Do not pass a browser's list to `startAgent`.
- **A creator on the server sets lists for one start with `toolOverride`** (an automation's `AUTOMATION_DISALLOWED_TOOLS`, a factory step's `allowed_tools` / `denied_tools`). `startThreadOnRunner`, `postThreadFollowUp` and the factory's sandbox launch convert their body with `withToolOverride`; the server refuses the field on a browser's request (thread creation, `refuseForgedThreadMessage`, the sandbox retry). Its denied list adds to the policy's, its allowed list replaces the policy's; it never opens what the policy denies.
- **An automation's limits are stored** in its thread's policy (`limitedToolPolicy`, `limitedBy`), since a wake carries none; they also hold the owner's own follow-ups there. A new thread's `!cmd` runs only when its owner typed the prompt (`creationShellEscape`).
- **Tools that act as the owner are decided for the whole line of threads** (`server/services/thread-lineage.ts`): a fork or a spawned thread gets the strictest refusal of its ancestors. A new owner tool must read `lineage` and `lineHasSteerShare` too.
- **Two enforcement points for a restricting policy.** Offered: `agent-startup/agent-tooling.ts` and `withWatchMcpServer` give an orchestrator the `funny` server alone (no `funny_browser`, `funny_desktop`, project or user MCP server; `strictMcpConfig`), with the thread, watcher and factory tools (`commandTools`, `automationTools`, `secretRequests` off). Called: `toolPolicyDenial` in the Claude pre-tool hook (`core/agents/claude-tool-gate.ts`), right after the read-only branch and before any saved rule or permission mode, for sub-agents too. It is an allowlist: a new tool is refused until it is listed. The `[ORCHESTRATOR]` block of the system prefix is instruction only.
- **Only Claude runs a restricting policy** (`TOOL_POLICY_PROVIDERS`): on another provider the start fails with a thread-visible error, never a change of provider.
- **A denied tool is held or the start fails.** Only `TOOL_LIST_PROVIDERS` (Claude, pi) apply a list of denied tools. On another provider a start whose list denies something is refused with a thread-visible reason (`deniedToolsProviderProblem`, `@funny/shared/tool-policy`, called in `agent-lifecycle.ts`), except what Codex holds anyway (its question tool; the write, shell and fetch tools on a read-only thread). An automation on Codex is therefore a read-only thread (`automationRunsReadOnly`), and only `AUTOMATION_PROVIDERS` can be saved. A provider that starts to apply the list joins `TOOL_LIST_PROVIDERS`.
- **funny's command tools follow Bash** (`FUNNY_COMMAND_TOOLS`: `funny_run_command`, `funny_stop_command`, `funny_run_checks`, `funny_move_to_worktree`). A start without a shell (`deniesShell`: Bash denied, or `ask` mode) is not offered them, and Claude's hook refuses them (`commandToolDenial`). Where Bash asks (confirmEdit), `funny_run_command` and `funny_run_checks` pause too: they are asked about, allowed and matched against saved rules as Bash with the command they would run (`shellCommandOfTool`). Give a new tool that runs a command the same treatment there.
- **The permission mode is held before the call runs.** `needsApproval` (`core/agents/tool-approval.ts`) says which calls `ask` and `confirmEdit` pause, whatever the default tool lists allow; Claude's gate, pi and the LLM API agent ask it. A provider funny removed (`RETIRED_PROVIDERS`, `@funny/shared/models`: Deep Agent) keeps its threads readable and refuses every start with a thread-visible reason (`retiredProviderProblem`); the process factory refuses it too, since an unknown id there falls back to Claude. A saved Bash rule matches with `bashRuleAllows` (`@funny/shared/bash-rule`), which never allows a compound command.
- **Auto mode is Claude's classifier** (openspec `auto-mode-classifier`). An `allow` from the pre-tool hook and an entry of `allowedTools` both skip it, so in `auto` `ClaudeToolGate` gives no decision unless a saved rule or an approval did, and pre-approves nothing, funny's own server included (`preapprovedTools`). When the classifier hands a call to a person, `answerPrompt` (`canUseTool`) shows the card on the live process. Do not return `allow` for a tool there to spare a check.
- **A spawned thread gets its owner's Default policy**, never its parent's: an orchestrator cannot edit, the threads it starts can. An automation's thread and a start in `ask` mode are therefore not offered `funny_spawn_thread` (`canSpawnThreads`, `thread-context.ts`). No creator but the compose form names a policy.
- **One reader.** On the runner only `runtime/services/thread-context.ts` reads the column (`toolPolicyOf`, `toolPolicyIdOf`, `offersBrowser`, `offersDesktop`, `offersProjectMcp`, `offersCommandTools`, `offersAutomationTools`, `offersSecretRequests`); do not read `tool_policy` at a call site (`fitness:tool-policy-reads`, in `bun run lint`). The client reads `Thread.toolPolicy` (absent for Default) and offers the choice through `lib/tool-policy.ts`.

### Thread-to-thread messages

An agent may ask another thread of its owner to do something with the `funny` MCP tool `funny_send_to_thread` (openspec `thread-to-thread-messages`, details in [openwiki/architecture/agent-execution.md](openwiki/architecture/agent-execution.md)). Every decision is the server's, from the stored rows (`server/services/thread-messages/`): owner-only (another user's thread, shared or not, is not found), never to itself or an archived, read-only or external thread; at most 3 messages deep in a chain, 5 held per receiver and 20 per sender per hour. A message is **held** until the owner sends or discards it from the receiving thread, unless the owner turned on direct messages for that thread or the two threads are a `funny_spawn_thread` parent and child (`isSpawnPair`, both directions; a sandbox sender is always held); a thread with a held message shows a mail glyph in its status pin (`threadMessages.listHeldThreads`). It is delivered as a follow-up signed as the owner on the receiver's own runner (`postThreadFollowUp`, never another runner), saved with `author = thread:<id>`, prefixed for the agent as another agent's request, queued while the agent runs, and never a shell escape, a slash command or an answer to a pending question. Only the server attributes a message to a thread: the browser route refuses a `threadMessage` field. Do not add another way to send a follow-up as another thread.

### Issue tools

A thread's agent works with the issues of its project's repository as the thread's owner through the `funny` MCP tools `funny_issue_list`, `funny_issue_read`, `funny_issue_create`, `funny_issue_comment` and `funny_issue_update` (openspec `project-orchestrator-tools`, details in [openwiki/architecture/agent-execution.md](openwiki/architecture/agent-execution.md)): `server/services/agent-issues/` decides every call from the stored thread (the factory tools' `ownerToolAccess`; never a sandbox, read-only, scratch or factory thread; no write from a steer-shared thread), on the project's own repository through the factory host's `IssueTracker` with the GitHub App token capped by the owner. Only the text of accounts with write access reaches the agent, between nonce markers. The factory's ready, on-hold and lane labels and closing an issue whose run has not ended are refused (the `funny_factory_*` tools do those). Writes carry funny's marker line, one `agent.issue_*` activity each, and are bounded per thread and hour. An orchestrator thread is offered them (`funny_issue_` prefix). Do not give an agent another path to GitHub issues.

The `funny` MCP tool `funny_thread_set_stage` moves one of the owner's threads to a kanban stage, decided the same way on the server (`server/services/agent-thread-stage.ts`, `data:set_thread_stage`, never from a sandbox): the owner comes from the sending thread's row, another user's thread or a missing id is not found, an archived, read-only or external thread and the `archived` stage are refused, and the move goes through the board's writer (`ThreadsPort.setStage`: stage, stage history, `thread:stage-changed`). Never write a thread's stage directly from an agent path.

The `funny` MCP tool `funny_settings_get` lets a thread's agent read its owner's settings for the thread's project (`server/services/agent-settings/`, `data:get_settings`, never from a sandbox; refused like an owner tool's write, so also from a thread line shared for steering). It is read only, and its answer is parsed through the allowlist `agentSettingsSchema` (`@funny/shared/contracts/agent-settings`): a credential is only configured or not. Add a setting there by name; never return a row, a value, an account label or an email.

### Artifacts (forms)

An **artifact** is something a member makes in funny and hands to someone else (openspec `form-artifacts`, details in [openwiki/architecture/agent-execution.md](openwiki/architecture/agent-execution.md)). The first type is `form`: a `to-questionnaire` Markdown file parsed without a model (`@funny/shared/contracts/questionnaire-markdown`) into a page a person without an account answers one question at a time (`/f/<token>`, `/api/public/forms/:token`, before the session middleware). An artifact is its owner's only (`server/services/artifacts/`, the `artifacts` tRPC group, the Artifacts view); a link is per respondent, stored as a hash, shown once, revocable. A thread's agent makes one with the `funny-artifact` command (`$FUNNY_ARTIFACT`, `runtime/services/agent-artifact-command.ts`, skill `skills/to-form/`), never an MCP tool: the server acts as the thread's owner and refuses read-only and sandbox threads (`artifactAgentRefusal`; `canUseArtifactCommand` in `thread-context.ts` keeps the token out of their environment). Add an artifact type to `ARTIFACT_TYPES` with its content schema; do not add a second table per type.

### Project secrets

A project keeps named secret values on the server and hands them to its agents as environment variables (openspec `project-secrets`). A secret is **shared** (`scope = 'project'`, changed with `manage`) or **personal** (`scope = 'user'`, changed with `steer`, only its owner sees it); a personal one takes the place of the shared one of the same name. Values are encrypted with the keyring in `project_secrets.ciphertext` and never returned to a browser: the `projectSecrets` tRPC group (`trpc/ports/project-secrets.ts`) lists names and settings only. Managed in **Settings > project > Secrets** (`ProjectSecretsSetting.tsx`, `data/project-secrets/`).

- **One reader of values:** `resolveThreadSecrets` in `server/services/project-secrets.ts`, behind `data:get_project_secrets` (declared with `scope: 'refs'` in the data operation catalog). It answers the THREAD OWNER's runner in the project scope, or the thread's own sandbox runner, only while the thread owner holds `steer` on the project (checked on each call: owning an old thread is not enough), and uses the thread owner's personal secrets, so a steer sharee's follow-up, an automation and a factory run get what the owner's own message would. A sandbox runner gets only the secrets with `allow_in_sandbox`, decided after the personal override. A value that cannot be decrypted fails the whole call, and the agent does not start.
- **Names:** `validateSecretName` in `@funny/shared/project-secrets` refuses names that change how a process starts (`PATH`, `NODE_OPTIONS`, `LD_*`, …) and the ones funny, git or the agent provider use (`GH_TOKEN`, `ANTHROPIC_*`, `FUNNY_*`, the provider keys). It runs on write and again on delivery. Add a name there, never at a call site.
- **Runtime:** asked at every agent start (`agent-startup/project-secrets.ts`), kept in memory for that run, never written to disk. The launch plan (`agent-startup/launch-plan.ts`, `planEnv`) puts secrets UNDER `buildAgentEnv`, the agent profile, the factory's git configuration and the read-only start: a secret overrides the runner's inherited environment, never a variable funny sets. The layer order is tested as a table there. Scratch threads ask for nothing (`receivesProjectSecrets` in `thread-context.ts`). Terminals and startup commands do not receive secrets.
- **A command's log** (`funny_run_command`) is read only through `runtime/services/job-log.ts`: a value is found also across two reads, and when the command ends its values are written over in the file, in place, before they are forgotten. After a runner restart the project secrets of a still-running command are no longer known.
- **Redaction is best effort:** `AgentMessageHandler.handle` replaces the delivered values (8 characters or more) with `[secret:NAME]` before anything is stored, emitted or logged. The model still sees what the agent prints, and an encoded or split value is not caught. Do not rely on it for an access decision.
- A shared secret is readable by every member with `steer`, and by a steer sharee through the agent; the settings screen and the share dialog say so.
- **The agent knows the names, and asks for what is missing** (openspec `agent-secret-requests`): every start lists the delivered secrets' names and one-line descriptions in a `[PROJECT SECRETS]` block of the system prompt (never a value), the `funny_list_secrets` MCP tool lists, by name, the project secrets the thread receives and its live secret files (never a value), and the `funny_request_secret` MCP tool (which steers a reusable credential to `delivery: secret`: a `file` belongs to its thread only) asks the thread owner on a private card (`SecretRequestCard`, `secretRequests` tRPC group, `server/services/secret-requests/`). The answer becomes a project secret (`secret`) or a 24-hour file under `$FUNNY_SECRET_FILES_DIR` (`file`); the agent learns only the outcome. Details in [openwiki/architecture/agent-execution.md](openwiki/architecture/agent-execution.md).

### MCP sign-ins

A member's sign-in to a project's remote MCP server is kept and renewed by funny, and every agent uses it (openspec `mcp-sign-in-for-every-agent`, details in [openwiki/architecture/agent-execution.md](openwiki/architecture/agent-execution.md)). The server stores it (`server/services/mcp-connections/`, `mcp_connections`, per member, project and server name) and decides which runner renews it (a lease); the runner calls the token endpoint and serves the agents through a loopback relay (`runtime/services/mcp-relay/`, `/mcp-remote/<connectionId>`), which adds the token. Never give an agent the token as a header, write it to a configuration file or a log, keep it on the runner, or send it to another address than the one signed in to. The relay never answers `401`. The four `data:*_mcp_*` operations refuse sandbox runners and read-only threads.

### Auth Architecture

- `packages/runtime/src/lib/auth.ts` — Better Auth instance (initialized by the server on startup)
- `packages/server/src/middleware/auth.ts` — Server auth middleware (validates sessions, sets user context)
- `packages/runtime/src/middleware/auth.ts` — Runtime auth middleware (validates `X-Runner-Auth` shared secret from server proxy, falls back to server session validation)
- `packages/client/src/stores/auth-store.ts` — Client auth state (session-based login/logout)
- `packages/client/src/lib/auth-client.ts` — Better Auth client with username + admin plugins

## TypeScript

**Use `bun` for type checking, not `tsc`.** Bun includes a TypeScript type checker (`bun check`).

```bash
# The whole repository (baseline diff + proofs; remote-connector's Rust is checked
# only when it changes: .github/workflows/remote-connector.yml)
bun run typecheck

# One project
bun check -p packages/runtime/tsconfig.json
```

**One exception: the server's gdp-ts proofs stay on `tsc`** (`bun run typecheck:proofs`, which checks `packages/server/type-tests/` and then the whole server). `bun check` does not keep a name from one generic callback (`withRunnerFor`, `withForkInputs`, …) distinct from a name of another call, so using a proof outside its scope type-checks under it. Do not move `typecheck:proofs` to `bun check` while `bun check -p packages/server/tsconfig.proofs.json` reports unused `@ts-expect-error` directives.

## Key Patterns

### Runner Isolation (CRITICAL)

**Requests MUST only be routed to the runner that belongs to the requesting user.** Never fall back to a different user's runner, even if that runner is online and connected. This is a hard security boundary — each user's runner has access to their local filesystem, git credentials, and environment. Routing a request to another user's runner would leak data across tenant boundaries. If the user's runner is unavailable, return a 502 — do NOT try another runner.

**The ONE intentional exception — steer-share delegation** (`thread-sharing-steer`). A thread shared at level `steer` lets a non-owner sharee send follow-ups (`POST /:id/message`) and read git (`status`/`diff`/`log`) on the OWNER's runner. This deliberately crosses the isolation boundary, and is allowed ONLY because every condition holds: (1) the route is on a fixed **allow-list** — a steer sharee reaches nothing else (no stop/approve/upload/rewind/convert/fork/tool-calls, no git write, never the owner's GitHub token); (2) the crossing happens in `middleware/proxy.ts` ONLY after `requireThreadSteer` has loaded + authorized the thread, then certifies a runner FOR THE OWNER (`RunnerFor<Owner, R>` via `withRunnerFor`, never a blind fallback) and sends through `AuthorizedRunnerRequests.sendDelegated` — the one method that signs a different identity (the sharee, with the `steer` claim) than the proof's actor, and the fitness check allows it only from `middleware/proxy.ts`; (3) every crossing emits the `share.steer_delegation` audit record; (4) the runtime re-authorizes via a **signed** `shareLevel`/`onBehalfOfThread` claim in the forwarded identity (it has no DB to look up the grant). Do NOT widen this allow-list or relax any of those four conditions without revisiting the change's design.md.

**Runner-request isolation proofs (`runner-request-isolation`).** The two rules above are enforced at the SINK, as compile-time obligations (gdp-ts), in `packages/server/src/services/runner-access/`. Every server → runner request or terminal message goes through `AuthorizedRunnerRequests.send` / `AuthorizedRunnerTerminal.dispatch|listSessions`, which demand a `RunnerFor<A, R>` proof that runner `R` is owned by actor `A` and in scope for the target. The ONLY prover is `runner-for.ts` (`withRunnerFor(actor, target, presence, (actor, runner, proof) => …)`): it lets the resolver CHOOSE the runner, then independently re-verifies ownership (`runners.user_id`, or presence) and scope (`runner-scope`) and refuses + audits anything else. The sink SIGNS the forwarded identity itself from the certified actor (fresh nonce per send) and drops any identity header a caller supplied — callers never build `X-Forwarded-*` headers. Names and proofs cannot leave the callback, so a proof is bound to one actor, one runner, one operation. `userId` is REQUIRED in `findRunnerForProject` / `resolveRunner` / `resolveRunnerDetailed`; the single userless path is the unauthenticated MCP OAuth callback, which uses the weaker `OAuthCallbackRunner<R>` proof that only `sendOAuthCallback` accepts and that signs no identity. Its prover (`withOAuthCallbackRunner(state, …)`) routes ONLY to the runner a server-signed `state` is bound to — minted by the proxy with `mintOAuthCallbackState(actor, runner, RunnerFor proof)` when it forwards the owner's `POST /api/mcp/oauth/start` — and re-verifies that runner's owner and presence; there is no "any runner" fallback. The server renders the callback page itself, and the proxy neutralizes every runner response whose content type is not a passive one (JSON, text, media, PDF): HTML/JS/XML become `text/plain` + `attachment` + `CSP: sandbox`, SVG keeps its type but is sandboxed. System callers (project-runner-settings stop-sessions) derive the actor from the PROJECT OWNER in the DB, never from the request body; a mismatching `userId` is refused and audited. `scripts/fitness/check-runner-request-sinks.ts` (in `bun run lint`) fails on any raw `.request(` / `.dispatch(` / `.listSessions(` outside `services/runner-access/` and `services/grpc/`, on `sendDelegated` outside `middleware/proxy.ts`, and on `createRunnerAccess` (test-only DI) outside `services/runner-access/`; `bun run lint:proofs` and `bun run typecheck:proofs` (`type-tests/runner-isolation.ts`) guard forging, minting outside the prover, and proof/name escapes. Do NOT add a sink, widen the OAuth proof, or re-derive ownership/scope at a call site.

**Project ↔ runner binding (`project-runner-binding`).** Inside one user's runners there is a second boundary: a runner has a role — `general` (serves projectless work: scratch, browse, add-local-project, and every project without an override) or `dedicated` (serves ONLY the projects pinned to it or explicitly granted). A project pinned to a dedicated runner (`project_runner_settings.dedicated_runner_id`) routes ONLY to that runner + explicit grants (`project_runner_grants`); if they are offline the request fails with `project-runner-offline` — never a fallback. `runner_project_assignments` is a LOCATION record that runners write themselves; it is never an authorization source. The rule lives in ONE place — `packages/server/src/services/runner-scope.ts` (`canRunnerAccessProject`, `canRunnerServeProjectless`) — and is enforced in three layers: routing (`runner-resolver.ts`, `runner-manager.findRunnerForProject`), the runner→server data channel (`data-scope.ts`; every `data:*` operation is declared once in `@funny/shared/runner-data-operations` with its scope rule and whether a sandbox runner may send it, `DATA_SCOPE_RULES` is derived from those entries, an operation without a rule or a `list` operation without a response filter does not compile, a type that is not a declared operation is refused, and the server checks each request against its entry's `input` schema before the guards and the handler, answering `INVALID_ARGUMENT` to one that does not match), and agent events (`grpc/events-handler.ts`: every thread an event names, a browser session's included, must be one the runner may act on; a thread event has a type of `isRunnerThreadEventType`, and a sandbox sends no desktop, device or clone event). The user's side of the question (`data-ownership.ts`, thread creation in `modules/threads`) is the role, never the existence of a `project_members` row, since a viewer has one too: `view` to read the project, `steer` to start a thread in it, decided by `decideProjectAccess`. The project's GitHub token is its owner's credential: only the owner's runners receive it (`resolveProjectGithubToken`), and a collaborator of any role uses their own. Never re-derive the rule at a call site. Its caches are versioned: every scope write (role, general runner, dedicated runner, grants, sandbox binding, runner deletion) goes through the writers in `runner-scope.ts` / `runner-manager.ts`, which bump `runner_policy_version`; every read syncs that version first (one query shared by the reads within a second, `versionSyncWindowMs`), so a revocation applies at once on the instance that made it and within that second on every other instance. Never write `runners.role`, `project_runner_settings`, `project_runner_grants` or delete runners without going through them.

**Thread execution location (`thread-context`).** A sandbox thread's jobs and watchers (`data:job_*`, `data:watcher_*`) are its sandbox runner's alone: `data-scope.ts` neither lists them to the owner's other runners nor lets them act on one (messages stay readable), `threads.runtime` is never written by a runner, `/api/jobs/:id/*` is routed by the stored job's thread, and the runtime refuses to start a sandbox thread's agent on any other machine (`agent-lifecycle.ts`). A runner never uses the paths or pid of a job's row: `runtime/services/job-files.ts` (`localJob`) finds its files from the job's id and its pid from its own record. A request made from a thread's view runs where that thread runs: a sandbox thread on its own sandbox runner (never a fallback to the local runner), any other thread on its project's runner. The rule lives in ONE place on each side. Server: `runner-resolver.ts` takes the thread from a thread route (`/api/threads/:id`, `/api/git/:threadId`) or from the client's thread context (`?threadId=`, or the `X-Funny-Thread-Id` header that `middleware/proxy.ts` folds into the routing query); a context thread only steers requests about its own project (or no project). Client: API functions about the open thread's workspace (files, search, symbols, skills, raw-file URLs) use `requestInThread` / `urlInThread` / `threadContextHeaders` from `lib/api/_core.ts`, whose open thread comes from `lib/thread-context-source.ts`. Terminals carry `sandboxThreadId` on spawn (`services/socketio/terminal-targets.ts`). Host-only affordances (open in editor / open directory) are gated by `canOpenOnHost(thread)` in `thread-variant.ts`. Do NOT pick a runner by project for thread-view data, or branch on `runtime === 'sandbox'` at a call site — add a predicate or route through the thread context instead.

- Thread modes: `local` runs the agent in the project directory; `worktree` creates a git worktree with an isolated branch
- **Worktree setup queues (`worktree-setup-queue`):** `postCreate` commands, the regression proof's setup and `funny_run_checks` wait for a place in a per-project queue on the runner (`commandQueues` in `@funny/core/ports`; limits and timeout in `.funny.json` `setup`). Read `postCreate` only through `postCreateCommands`. `requireSetup` / `holdAgent` on thread creation and the factory's slot-free `preparing` run state are in [openwiki/domain/threads-and-worktrees.md](openwiki/domain/threads-and-worktrees.md) and [openwiki/architecture/issue-factory.md](openwiki/architecture/issue-factory.md).
- **Sparse worktrees (`worktree-sparse-checkout`):** `.funny.json` `worktree.exclude` leaves tracked paths out of new worktrees (`createWorktree`'s `sparseExclude`, read with `worktreeSparseExclude` from `@funny/core/ports`; patterns validated by `sparseExcludePatterns`). Details in [openwiki/domain/threads-and-worktrees.md](openwiki/domain/threads-and-worktrees.md).
- **Workspace removal (`track-funny-actions`):** a worktree, branch or scratch directory is removed on the runner only through `packages/runtime/src/services/workspace-cleanup.ts` (`cleanupWorkspace`, `pruneOrphans`, `removeScratchWorkspace`), which validates the target against `git worktree list`, stops the commands and terminals inside, and records one `workspace.cleanup` activity. Archiving or deleting a thread asks the thread's runner from the server (`server/services/thread-workspace-cleanup.ts`, path and branch from the server's row); an unreachable runner is recorded as a failed cleanup, never sent to another runner. `scripts/fitness/check-workspace-removal.ts` (in `bun run lint`) fails on `removeWorktree` / `removeBranch` / `pruneOrphanWorktrees` anywhere else.
- **Storage cleanup (`storage-cleanup`):** a user's policy (Settings → Worktrees → Cleanup, `worktree_cleanup_settings`, off by default) and a project's override (`projects.worktree_cleanup`: inherit / off / custom) are planned on the server from thread rows by the pure `planWorktreeCleanup` (`@funny/shared/worktree-cleanup`: inactive, settled, active sessions, shared and factory worktrees), then each project's candidates go to the owner's runner (`POST /api/worktrees/auto-cleanup`, `runtime/services/auto-cleanup.ts`), which checks local changes, merged pull requests and commits beyond the default branch on the checkout and removes through `cleanupWorkspace`; orphan folders are listed, never removed. Scratch folders go to `POST /api/threads/scratch-cleanup` (path from the signed identity; a folder holding a Git repository is kept). Scheduling (startup, policy change, hourly, one process per run via `claimRun`) is `server/services/storage-cleanup/`; deleting a thread removes its worktree only through that module (`deleted-thread.ts`): last thread, setting on, safe. Captures (`<tmp>/funny-<userId>/`) and rotated logs have machine-wide retention, `FUNNY_CAPTURE_RETENTION_DAYS` (14) and `FUNNY_LOG_RETENTION_DAYS` (7) (`@funny/shared/lib/retention`).
- **Files a branch brings are not trusted.** A write into a checkout goes through `resolveInCheckout` (`core/git/checkout-path.ts`), since a tracked link can lead anywhere; a virtual environment git tracks is not activated (`core/env/venv.ts`); a folder in the shared temp directory is made with `ensurePrivateDirectory` (`runtime/lib/private-directory.ts`).
- **Commit hooks** (`runtime/services/commit-hooks.ts`, `planCommitHooks`): funny runs the pre-commit commands of the PROJECT's checkout, never the branch's, and only when git itself uses that file or the user saved or allowed that exact content in **Project settings > Hooks** (`ProjectHook.review`, `POST /api/projects/:id/hooks/accept`). A branch with its own version is left to git's hook. "Skip hooks" skips git's too.
- **GitHub token and git:** `githubAuthEnv` (`core/git/github-auth-env.ts`) sends a token to `https://github.com/` only. Do not add an unscoped header or an askpass script.
- All git operations use async functions from `packages/core/src/git/` — use `gitRead`/`gitWrite` for git commands and `execute` for general process execution from `git/process.ts`
- The agent runner spawns agent processes via `packages/core/src/agents/` and stores a session ID for resuming conversations
- WebSocket events carry a `threadId` field so the client can associate updates with the correct thread
- The model selector maps friendly names (sonnet/opus/haiku) to full model IDs in `agent-runner.ts`
- Helper generations that are not a thread's agent (commit messages, thread recaps) go through `runUtilityGeneration` (`runtime/services/utility-model.ts`) on the requesting user's utility model: one turn, no tools, no fallback between providers. Do not call the Claude SDK `query()` or an LLM API directly for a new helper text. Thread recaps (`POST /api/threads/:id/recap`, owner only, never stored or sent to the agent) are described in [openwiki/architecture/agent-execution.md](openwiki/architecture/agent-execution.md).

### Live streams (browser, desktop, device)

Three panels show a live picture from the runner: the Browser panel's page (JPEG frames of Chrome's screencast), the Desktop panel's screen and the Device panel's Android screen (both H.264, with JPEG as the fallback). What they share is declared once:

- **Quality:** one choice, `StreamQuality` (`auto` / `high` / `saver`, `@funny/shared/stream-quality`), kept per stream on the device in `stores/stream-quality-store.ts` and picked with `components/StreamQualityMenu.tsx`. A panel sends the level, never pixels or a bitrate. What a level means for each stream is the runner's one table, `runtime/services/stream-profiles.ts`: tune compression there, not with a constant in a service or a number in a request.
- **Video:** the client decodes every H.264 stream with `lib/realtime/stream-video.ts` (WebCodecs, one decoder per stream from `createWebCodecsStreamVideo`); the server relays every stream's video frames through `services/video-stream-frames.ts` (declared fields only, size limit). A runner event type must be listed in `isRunnerUserEventType`, enforced at both ends.
- **Lifetime:** the desktop and device streams run only while a panel renews them (`POST /api/desktop/stream`, `POST /api/device/stream`); an unrenewed one stops.
- **Device touch:** the Device panel sends gestures live (`POST /api/device/touch`, operations in `@funny/shared/device-touch`), one request in flight with moves merged (`lib/device-touch-sender.ts`, gestures in `hooks/use-device-touch.ts`). The runner plays them per device in `device-automation/device-touch.ts`: an emulator on its console (two fingers, so Ctrl+drag and a trackpad pinch zoom; coordinates turned back to the screen's natural orientation), a phone on one `adb shell` with `input motionevent` (one finger). Writing `/dev/input` is denied by SELinux; do not go back to a tap or swipe replayed after the mouse is let go.
- **Emulator controls:** an emulator's console (`device-automation/emulator-console.ts`, shared with touch) also serves the panel's toolbar: rotate, network profiles and snapshots (`GET`/`POST /api/device/emulator`, `device-automation/emulator-controls.ts`, actions and profiles in `@funny/shared/emulator-controls`, whose snapshot name pattern keeps a name from adding a console command). The menu beside Start keeps no-window and save-state on the device (`stores/emulator-start-store.ts`) and offers cold boot and wipe data; an AVD whose `config.ini` sets `fastboot.forceColdBoot=yes` can never save its state, so `GET /api/device/status` lists it in `coldBootAvds` (`device-automation/avd-config.ts`) and the menu disables save state for it and says how to change it. A phone has no console, so none of this.

### GitHub API gateway

Every request a funny process sends to GitHub's API (REST and GraphQL) goes through one gateway, `githubGateway` in `packages/core/src/github-api/` (`@funny/core/github-api`). It shares concurrent GETs of the same thing, keeps answers and confirms them with their ETag (a 304 costs no rate limit), stops a rate-limited credential until the time GitHub named and then lets one read probe (`rate-limit-gate.ts`, a pure transition table per credential and rate-limit resource; writes are never refused there), ends every call with a timeout, and reports each call to its listeners (the runner's `routes/github/gateway-telemetry.ts`: `github.api.calls` by route and outcome).

- **Callers build on it, never beside it:** the runner's routes through `githubApiFetch` / `githubGraphQL` (`runtime/routes/github/helpers.ts`; `token: null` asks anonymously), the issue factory and the GitHub App through `createRepoGithub` / `createGithubRest` / `createGithubFetch` (`@funny/core/github-app`). `fitness:github-gateway` (in `bun run lint`) fails on `api.github.com` named anywhere else.
- **A caller chooses a `ReadPolicy`, not a cache.** The runner's panels poll, so they take a 12 s fresh window, keep a "not found" as long, and show the last answer while GitHub is unreachable or the token is limited. The factory acts on what it reads, so it asks every time and never gets a stale answer (`serveStale: false`); only a file at a full commit SHA, which cannot change, is asked once (`IMMUTABLE_READ`). Do not add a `Map` of GitHub answers or an in-flight map at a call site: pass `freshMs` / `negativeMs` for that read.
- **Answers are keyed by a hash of the credential:** one token's answer is never given to another. A caller that injects its own `fetch` (tests) gets one gateway per `fetch`.
- **PR lookups** (which PR a branch has: thread status, commit graph, auto-cleanup) go through it as GraphQL queries (`core/git/github-pr-api.ts`). `runtime/services/pr-lookup-source.ts` decides where a project is asked: the repository `gh` would pick in the checkout (`gh repo set-default`, else `upstream`, `github`, `origin`) with the caller's token or gh's login; `gh` itself only for a repository off github.com or without any token. `pr-info-cache.ts` (batching, backoff, invalidation) is its only caller. A POST that only reads sets `reads`, so it waits out a rate limit like a GET.
- **Not on it yet:** the other `gh` CLI calls of `packages/core/src/git/github.ts` (`gh pr view` / `diff` / `review` / `create`, `gh repo create`), which share neither its kept answers nor its cooldown.

### State machines

A `status` / `state` / `phase` field is a state machine: declare its transitions in one table, compute each transition from the STORED state with a pure function (`resolveThreadTransition`, `nextSandboxState`), and write it with a compare-and-set (`UPDATE … WHERE state IN (legal from-states)`, row count checked). Do not keep a long-lived actor as a second copy of a stored status, and do not read-check-then-write by id. The rule, the explicit machines and the inventory of lifecycles that are still implicit are in [docs/architecture/state-machines.md](docs/architecture/state-machines.md); read it before adding a status value or a writer.

### Asynchronous orchestration with Effect

Prefer Effect for cancellation, retry waits, timeouts, bounded concurrency, and
resource lifetimes, following `AGENTS.md`. Preserve `neverthrow` domain results and
public service contracts; use explicit adapters at async boundaries. Simple pure
functions and UI rendering do not need Effect wrappers.

### HTTP contracts (`@funny/shared/contracts/*`)

`packages/shared/src/contracts/<group>.ts` holds the zod schemas of a group's inputs (and the response types that are not plain entities). They are browser-safe: the `@funny/api` procedures use them as inputs, and the clients import their types. The hand-built endpoint layer (`endpointGroup`, `serveEndpoint`, `callEndpoint`) is gone (openspec `adopt-trpc-browser-api`, task 6.2): every server-answered group is a tRPC procedure.

- **Request types** come from the schemas (`z.input<typeof schema>`), not from a separate interface, so they cannot claim fields the server does not accept.
- Map DB rows to the shared type in the server port (integers to booleans, `null` to absent); never return a raw drizzle row.

The server-answered `/api/threads` operations (lists, detail, messages, search, field updates; `lib/thread-response.ts` maps the rows) are served over tRPC only (`threads.*`): their REST paths answer 404 (`REMOVED_THREAD_ROUTES` in `routes/threads.ts`), and `@funny/shared/contracts/threads` keeps only their schemas (`threadQueries`, `threadBodies`). A message's images come as URLs when the read sets `imageRefs` (openspec `message-image-references`; the web client does), served by `GET /api/threads/:id/messages/:messageId/images/:index` under the thread's view access on every request; an `idle` thread's, and what the runner reads over the data channel, stay base64 (`server/lib/message-images.ts`). client-gpuix and the e2e fixtures call the procedures over HTTP (`GET /api/trpc/threads.<name>?input=<json>`, `POST` for mutations). Thread creation and fork answer with the row the runner persisted, read back from the server DB (`createdThreadResponse` in `routes/threads.ts`); the other runner-proxied thread routes are not on contracts, since their responses come from the runner. The rest still use `request<T>(path)`, whose `T` is unchecked. Move a group over when you touch it. Hono RPC (`hono/client`) was rejected because importing the server's route types pulls Bun-only modules into the client typecheck.

### tRPC for server-answered groups (`@funny/api`)

Openspec change `adopt-trpc-browser-api` moves server-answered groups from contracts to tRPC, one group at a time. `automations` (the pilot), `pipelines` (CRUD and run history; approval gates stay REST because the server may proxy them to a runner) and the server-answered `threads` routes (lists, detail, messages, field updates; `trpc/ports/threads.ts`, built per request so writes broadcast through the request's `browserEvents`) and `profile` / `settings` (the user's profile, agent execution profiles and their project binding, admin-only SMTP) and the deployment's `githubApp` (status, accounts, starting the manifest flow, connecting an existing App, disconnecting; `trpc/ports/github-app.ts`, built per request so the flow returns to the request's origin; GitHub's manifest callback `GET /api/settings/github-app/callback` stays REST because GitHub redirects the browser there) and `githubConnection` (any user's own GitHub connection through that App: status, start, complete, disconnect; `trpc/ports/github-connection.ts`), `watchers` and the `jobs` list (job cancel and log reads stay REST: the runner owns the process), `designs` (rows only; the folder on disk is the runner's), `analytics`, Web Push and the server-answered `projects` routes (list, update, delete, reorder, members, local path, startup command CRUD; `trpc/ports/projects.ts`, built per request for the active organization's name), and the user-facing `runners` routes (list, remove, project assignment, enrollment lookup and approval; `trpc/ports/runners.ts`) and `projectRunners` (a project's runner binding and the general runner; `trpc/ports/project-runners.ts`, built per request so a runner that loses access has its agents stopped through the request's runner ports, signed as the project owner, through the `runner-scope` writers) are migrated. `mcpConnections` (the caller's own MCP sign-ins in a project: list, sign out; never a token) is tRPC only. `personalTokens` (the caller's own personal API tokens for the public REST API: list, create, which answers the plaintext once, and revoke; `trpc/ports/personal-tokens.ts`, shown in **Settings > API tokens**) is tRPC only. `factory` (the caller's own issue factory per project: settings, which need `steer` to save, the run list, and the approval requests agents made, which the member declines there or answers by approving the run; `trpc/ports/factory.ts`, client reads through `data/factory/`) is tRPC only too. `activities` (the caller's background activities — clone, worktree setup, git workflow, and what funny did on its own: workspace cleanups, checkout switches, sandbox and factory actions, GitHub writes, destructive git commands (undoable from the panel through `runtime/services/git-undo.ts` snapshots) and automations that did not run — listed, dismissed and cleared; `trpc/ports/activities.ts`; the runner writes its rows over the data channel, `services/activities/activity-service.ts`, and the server writes its own with no runner, `services/activities/server-activities.ts`; see [openwiki/architecture/background-activities.md](openwiki/architecture/background-activities.md)) is tRPC only as well. What a runner calls with its own credential (register, enrollment start / poll, heartbeat, tasks) stays REST. Runner-proxied thread operations (create, message, stop, fork, delete, …) stay REST, as do project creation (proxied to the user's runner when one is connected) and the project's filesystem / git routes (branches, checkout, hooks, config, weave, running commands). `projects` (and the runner settings under it) has no `MIGRATED_GROUPS` entry, since both kinds share its paths.

- **Router:** `packages/api` (`@funny/api`) holds `appRouter` / `type AppRouter`. Procedures call `ctx.ports.<group>` (the `ApiPorts` interface). The server implements the ports in `packages/server/src/trpc/ports/`, and that is where DB rows are mapped to contract types. `@funny/api` may import only `@trpc/server`, `zod`, `neverthrow` and browser-safe `@funny/shared` entries; `fitness:trpc-api` fails on anything else. This is what keeps server code out of the client typecheck, the problem that sank Hono RPC.
- **Server:** `mountTrpc(app)` (`trpc/mount.ts`) serves `/api/trpc/*` after the session middleware and before the runner proxy. Use `protectedProcedure` (401 without a user), `threadProcedure('view' | 'owner' | 'steer')` for an operation on one thread (input carries `id`), `projectProcedure(capability)` for one project (input carries `projectId`; the `requireProjectAccess` decision, `decideProjectAccess` in `middleware/project-access.ts`: 404 without a role, 403 without the capability), `adminProcedure` (403 and the `requireAdmin` audit record for non-admins), or `resourceProcedure(authorize)` for one resource whose port decides 404 / 403 from its `id` before the input is validated (designs). `threadProcedure` authorizes through the same decision as the REST `requireThread*` middlewares (`createThreadAccess` in `middleware/thread-access.ts`) and answers 404 before validating the rest of the input; the handler reads `ctx.thread`. A port fails with `failure(status, message)`, the status the REST route answers, and the procedure ends with `unwrap(await port.x(...))`. A REST route kept for a consumer outside the web client (the Chrome extension: `GET /api/projects`, `/api/projects/resolve`; client-gpuix: `GET /api/profile`; the e2e fixtures and soak script: `PUT /api/profile`, `DELETE /api/projects/:id`) delegates to the same port through `answerJson(c, port.x(...))` (`trpc/reply.ts`) and says who calls it. A removed REST path must be refused on the server (`routes/retired-rest.ts`: 404), never left to fall through to the runner proxy, where the user's runner would decide what it may do.
- **Client:** call `trpcCall(() => trpc.<group>.<proc>.query(input))` from `lib/api/_trpc.ts`. It goes through `request()`, so auth, telemetry and the circuit breaker apply, and it returns `ResultAsync<T, DomainError>`. The session probe (`profile.get`, like REST `GET /profile`) is exempt from the 401 → `onUnauthorized` handler in `client-core/src/api-client.ts` (`isSessionProbe`). Once a group migrates, add it to `MIGRATED_GROUPS` in `scripts/fitness/check-trpc-api.ts`, with any sub-paths that stay REST in `restOnly` (or `exact: true` when only the bare path moved). After that, a REST call or contract use for that group from the client fails lint.
- **Out of scope:** runner-answered routes stay on REST and the proxy, and gRPC and Socket.IO do not change.

### Public REST API v1 (`/api/v1`)

Openspec change `public-rest-api-v1`: a versioned REST API for clients outside the web app (the Chrome extension, scripts), guide in [docs/guides/public-api.md](docs/guides/public-api.md). `trpc-to-openapi` serves it from the `publicV1Router` in `packages/server/src/public-api/` (its own tRPC instance typed with `OpenApiMeta`, not `@funny/api`, whose isolation rule forbids the library's node modules) with the document at `GET /api/v1/openapi.json`.

- **Every procedure declares `meta.openapi` and an `.output()` schema** in `@funny/shared/contracts/public-v1.ts`; output parsing strips undeclared fields, so a response never carries more than the published contract (a project's path on disk never leaves). A test walks every procedure to keep it so. Procedures call the same ports as the web client.
- **Authentication is a personal API token only** (`Authorization: Bearer funny_pat_…`, `services/personal-access-tokens.ts`: SHA-256 hash stored, expiry, revocation, `pat.*` audit records, created in Settings > API tokens via the `personalTokens` tRPC group). `/api/v1` is mounted before the session middleware and never reads a session; anywhere else a token gets 401 from its own step in `middleware/auth.ts`. 120 requests a minute per token owner, plus a per-IP limit.
- **`POST /api/v1/threads`** creates and starts a thread through `startThreadOnRunner` (the same use case as `POST /api/threads` and automations), on the caller's runner via `withRunnerFor` and the certified sink: 404 for a project the caller cannot see, 403 without `steer`, 502 when their runner is offline — never another user's runner. It refuses permission modes that approve tool calls unattended (`autoEdit`, `auto`, `bypassPermissions`).
- **Adding an endpoint is a public-contract decision:** add the schema to `contracts/public-v1.ts`, the procedure to `public-api/router.ts`, and document it in the guide.

### Error Handling with `neverthrow`

Scoped mandate — the policy is narrow on purpose so it can actually be enforced:

- **Required** in `packages/core/**` — all fallible functions MUST return `Result<T, E>` / `ResultAsync<T, E>`. No raw `throw` in new code under `core`.
- **Required at service-method boundaries** in `packages/runtime/src/services/**` and `packages/server/src/services/**` — public methods on service classes MUST return `Result` / `ResultAsync` so callers can compose failure handling.
- **Allowed to `throw`**: Hono route handlers, top-level entry points (`src/index.ts`), test code, and third-party libraries that throw (wrap at the boundary with `Result.fromThrowable` / `ResultAsync.fromPromise`).
- **Client code**: preferred but not required; use whatever fits the call-site.

```typescript
import { Result, ok, err } from 'neverthrow';

function parseConfig(raw: string): Result<Config, string> {
  // return ok(config) on success, err("message") on failure
}
```

- Use `ResultAsync` for async operations that can fail.
- Chain results with `.map()`, `.mapErr()`, `.andThen()` instead of nested try/catch.
- On the server, use `result-response.ts` helpers to convert `Result` values into HTTP responses.

## Bug Fixes & Regression Tests

When resolving a bug or problem, always propose adding a test that covers the case (if applicable). The test should fail without the fix and pass with it, so the regression cannot silently come back. If a test is not feasible (e.g., infra-only change, trivial typo, no test harness for that area), say so explicitly instead of skipping silently.

## Formatting

Format with **`bun fmt`** (`bun run format`, or `bun fmt <files>`; `bun fmt --check` to check), never prettier — the repo has no prettier config, so prettier silently rewrites files to its own defaults. `bun fmt` reads the oxfmt config, `.oxfmtrc.json` (print width, quotes, import and Tailwind class sorting, ignores). The pre-commit hook (`lefthook.yml`) re-formats staged files with it.

## Agent Safety Rules

**Never start the main dev funny** (`bun run dev`, `dev:server`, `dev:runtime`, `dev:client`, `bun --watch`, `vite`): it uses the main checkout's ports and `~/.funny`, and the runner's `kill-port.ts` kills whatever holds its port, so it would kill the user's own funny.

**To see a change running, start an isolated instance:** `bun run dev:instance [--name <name>]` (`scripts/dev-instance.ts`), launched with `funny_run_command` and `service: true`, never with `&` or a plain Bash call. It runs the server, runner and client of the current checkout on its own ports, with its own data directory (`~/.funny-dev/<name>`: SQLite database, auth secret, keyring, PTY daemon), and refuses any port of the main funny (read from the main checkout's `.env`). Ports are kept in that directory's `instance.env`, so a restart opens the same URL; `--print` shows the plan without starting anything. Log in as `admin` with the password in `~/.funny-dev/<name>/admin-password.txt` (or `ADMIN_PASSWORD` from `.env` when it passes the password policy), drive it with the `funny_browser` tools, and stop it with `funny_stop_command` when you are done. Its telemetry goes to its own Abbacchio channels (`funny-server-<name>`, `funny-runtime-<name>`, `funny-client-<name>`), so a benchmark there never reads as the main funny being slow: query those.

To verify your changes compile correctly, use build or type-check commands:

```bash
# Check that the client builds without errors
bun run build

# Type-check one project
bun check -p packages/runtime/tsconfig.json

# Type-check the whole project
bun run typecheck
```

## UI Rules

**All UI work in `packages/client` MUST use shadcn/ui components and Tailwind CSS. These rules are mandatory.**

### Always use shadcn/ui first

Before creating any UI element, check if a shadcn/ui component already covers the need. Never build custom buttons, dialogs, dropdowns, inputs, tooltips, or similar primitives from scratch — use the existing shadcn/ui components instead.

### Installed components

The following shadcn/ui components are already installed in `packages/client/src/components/ui/`:

Badge, Breadcrumb, Button, Collapsible, Command, Dialog, DropdownMenu, Input, Popover, ScrollArea, Select, Separator, Sheet, Sidebar, Skeleton, Tooltip.

### Install new shadcn components when needed

If you need a shadcn/ui component that is not yet installed (e.g., Tabs, Accordion, Checkbox, Switch, Toggle, Card, Alert, Toast, etc.), install it first:

```bash
cd packages/client && bunx shadcn@latest add <component>
```

Do NOT create a manual implementation of a component that shadcn/ui provides.

### Use `cn()` for class names

Always use the `cn()` helper from `@/lib/utils` to compose Tailwind classes. Never use raw string concatenation for conditional classes.

### No additional UI libraries

Do not install other component libraries (Material UI, Ant Design, Chakra UI, Mantine, etc.). All UI must be built with shadcn/ui + Tailwind CSS + Radix UI primitives.

### Always add `data-testid` attributes

Every interactive element (buttons, inputs, selects, checkboxes, toggles, clickable areas) MUST include a `data-testid` attribute for Playwright E2E testing. Use kebab-case with an area prefix:

```tsx
// Static IDs
<Button data-testid="sidebar-add-project" />
<Input data-testid="new-thread-prompt" />

// Dynamic IDs (per-entity)
<div data-testid={`project-item-${project.id}`} />
<button data-testid={`thread-item-${thread.id}`} />
```

Naming convention: `{area}-{element}-{qualifier}`. Examples: `sidebar-search`, `review-commit-title`, `kanban-card-{id}`.

### Make new settings findable

The Preferences and Project Settings sidebars have a filter that searches a static index of the settings UI, `components/settings/settings-index.ts` (openspec `settings-filter`), because closed pages are not mounted. When you add a setting row or a section header, add its entry there (i18n key or literal title, description, optional keywords) and render it with the indexed primitives from `components/settings/SettingRow.tsx`: `SettingRow` / `SettingsSection` take a required `settingId` (`null` for an element that is deliberately not indexed), and `SettingAnchor` marks a hand-laid-out setting. Index only static UI, never user data. `fitness:settings-index` (in `bun run lint`) fails on an indexed id that nothing renders and on a raw `settings-section-header` class.

### Control heights

A text field, a select, a search field, a button, a toggle group or a tab list has one of two heights, by where it is. Every control in one row has the same.

| Where                                                                                             | Height | How                                                                                                                             |
| ------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------- |
| A form, a settings page, a dialog, a card's actions, the bar at the top of a view                 | 32px   | the default (`sm`): pass no `size`; an icon button `icon-sm`                                                                    |
| A panel's toolbar (search, filters, the browser's URL), or a control edited in place inside a row | 28px   | `size="xs"`, an icon button `icon-xs`; a `SearchBar` in a toolbar `variant="outline"`; `TabsList` and `TabsTrigger` `size="sm"` |

- Smaller, for an action inside a list row or a card's title line only: `icon-2xs` (24px), `icon-3xs`, `2xs` and `3xs` (20px).
- The text size comes with the height (14px and 12px). Do not set either by hand: `h-*` or `size-*` on one of these controls fails `fitness:client-styling`. The scale is `components/ui/control-size.ts`; examples in Storybook, "UI/Control heights".
- A menu (`DropdownMenu`, `Select`, `ContextMenu`, `Command`) has one size, 32px rows with 14px text, whatever the size of the control that opens it.
- A `Textarea` has 14px text in a form and `size="xs"` (12px) in a panel.
- Outside the rule: the borderless search row that heads a palette or a menu (Ctrl+K, `CommandInput`, `variant="bare"`), a control on a phone (`touch`, `lg`, `icon`), and a terminal tab's name (`inline`).

### Checkboxes and radios

White with a black mark in every theme, light or dark (`--choice`, `--choice-foreground`, `--choice-border` in `globals.css`), never filled with `--primary`: that is black in the light themes, where an unchecked box looked checked. Use `Checkbox` and `RadioGroupItem` and do not recolor them.

### Chip fonts

A chip's font follows what it shows: a literal identifier (branch name, commit SHA, file path) is monospace, a word to read (a GitHub label, a run or thread state) is the normal font. Show a branch with `BranchBadge` and a label or state with `LabelBadge` (`components/ui/label-badge.tsx`), and do not override their font at a call site.

### Import from `@/components/ui/`

All base component imports must come from `@/components/ui/`. Example:

```tsx
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader } from '@/components/ui/dialog';
```

### Respect the global font size setting and theme

All UI text — including code in diffs, terminals, Monaco editors, and chat messages — **MUST** scale with the user's font size setting from Settings > Appearance. Never hardcode pixel font sizes (e.g., `fontSize: 13`, `text-[11px]`). Instead:

- **Diff panels**: use `DIFF_FONT_SIZE_PX[fontSize]` and `DIFF_ROW_HEIGHT_PX[fontSize]` from `@/stores/settings-store`. These are **aligned with the Monaco editor** (`DIFF_FONT_SIZE_PX === EDITOR_FONT_SIZE_PX`, row height ≈ `round(1.5 × fontSize)`) so the diff and the code editor share one baseline — do NOT point the diff back at `CODE_*`.
- **Terminals and Monaco editors**: use `EDITOR_FONT_SIZE_PX[fontSize]` from `@/stores/settings-store`.
- **Code in chat** (the size of the message text, `text-sm` — `WaitingCards`, prose code blocks, the `--code-font-size` var): use `CODE_FONT_SIZE_PX[fontSize]` and `CODE_LINE_HEIGHT_PX[fontSize]`. The diff no longer uses this.
- **Diff panel rendering**: use the CSS variables `--diff-font-size` and `--diff-row-height` (e.g., `text-[length:var(--diff-font-size)]`).
- **Prose / chat messages**: use `PROSE_FONT_SIZE_PX[fontSize]` and `PROSE_LINE_HEIGHT_PX[fontSize]` with the `makeProseFont()` / `makeMonoFont()` helpers from `@/hooks/use-pretext` for pretext layout measurements.
- **Terminals (xterm.js)**: read font size from the store at creation and add a reactive `useEffect` to sync `terminal.options.fontSize` + `fitAddon.fit()` when the setting changes.

- **Small UI text**: use the rem steps `text-4xs` (8px) / `text-3xs` (9px) / `text-2xs` (10px) / `text-compact` (11px) from `globals.css`, never `text-[Npx]`.
- **Monaco**: the dark theme is defined once in `lib/monaco-theme.ts`; every `<Editor>` passes `beforeMount={defineFunnyDarkTheme}` and `theme={monacoThemeFor(resolvedTheme)}`. Monaco themes are global, so a second `defineTheme('funny-dark', …)` recolors every editor.

- **Keyboard focus**: `globals.css` draws one ring for the whole app (`:focus-visible`, the theme's `--ring`, `--focus-ring-width`). Do not write `focus-visible:ring-*` in a component: `focus-ring-outset` moves it out (filled controls, inline chips), `focus-ring-within` draws it on a compound field, `outline-hidden` drops it where focus shows another way.

`fitness:client-styling` (in `bun run lint`) fails on a component's own focus style (`focus-visible:ring-*`), `text-[Npx]`, pixel `fontSize`, Tailwind arbitrary colors (`text-[#…]`), inline color literals, `defineTheme(` outside `lib/monaco-theme.ts`, a height class on a control (see Control heights), and a native `title=` tooltip on an HTML element (use `WithTooltip` / `Tooltip` from `components/ui/tooltip`; `<iframe>` and `<img>` keep theirs). A deliberate exception carries `ui-rules-allow: <reason>` on the line or the line above.

Similarly, all components **MUST** respect the active theme (light/dark). Use CSS variables from the theme (e.g., `hsl(var(--foreground))`, `bg-card`, `text-muted-foreground`) — never hardcode color values like `#1b1b1b` or `rgb(255,255,255)`.

## OpenWiki

Structured documentation for this repository lives in [openwiki/quickstart.md](openwiki/quickstart.md):
repository overview, architecture, agent-execution flow, pipelines/automation, thread & worktree
domain rules, integrations/standalone services, operations/auth, and the development workflow.
Consult it when searching for context about how this codebase works.

<!-- fallow:agent-install v1 claude-import:start -->

@AGENTS.md
<!-- fallow:agent-install v1 claude-import:end -->

## Agent skills

### Landing work on master

`master` is linear. "aterriza" integrates a branch into the local `master` (squash or fast-forward, no push), "publica" pushes it to `origin/master` and watches CI, "abre PR" goes through the merge queue; some paths must go through a pull request. See `docs/agents/landing.md`.

### Issue tracker

Issues live in GitHub Issues of `ironmussa/funny`, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root, alongside `openspec/` for per-change designs. See `docs/agents/domain.md`.
