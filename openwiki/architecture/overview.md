# Architecture overview

funny is a Bun workspaces monorepo (`workspaces: ["packages/*"]`, root `package.json:17-19`). The five packages the in-repo `CLAUDE.md` documents (`shared`, `core`, `runtime`, `server`, `client`) are still the backbone of the live product, but 15 more packages have been added since that file was last updated. This page is the ground-truth map — every row below was verified against each package's own `package.json`, README, and `src/` tree, not against `CLAUDE.md`.

## The live app (client → server → runner)

```mermaid
flowchart LR
    subgraph Browser
        C["packages/client\n(@funny/client)\nReact 19 + Vite SPA"]
        CC["packages/client-core\n(@funny/client-core)\nrenderer-independent state + transport"]
    end
    subgraph "Central server (Bun.serve, port 3001)"
        P["HTTP + Socket.IO presentation"]
        Ports["RunnerRequestPort · RunnerTerminalPort\nRunnerPresencePort · BrowserEventSink"]
        G["runner.v2 gRPC endpoint\nsession registry · dispatchers"]
    end
    subgraph "Runner (per user/machine)"
        T["GrpcTeamTransport\ncontrol · operations · events\ntunnel · terminal adapters"]
        R["runtime domain services\nagents · worktrees · PTY"]
    end
    Core["packages/core\n(@funny/core)\ngit ops · agent process factory\nno HTTP/DB"]
    Shared["packages/shared\n(@funny/shared)\ntypes · db schema · repositories\nrunner-protocol · thread-machine"]

    C <-->|"HTTP + Socket.IO"| P
    P --> Ports
    Ports --> G
    G <-->|"authenticated runner.v2 gRPC"| T
    T --> R
    R --> Core
    P --> Core
    R --> Shared
    P --> Shared
    C --> Shared
    C --> CC
```

This is the same shape `CLAUDE.md` describes ("Client → Server → Runner", server owns persistent state, runner has no database of its own) — that part is still accurate. The transport is now isolated behind narrow ports: HTTP and Socket.IO handlers do not import gRPC dispatchers, and the runtime composes one adapter per stream class. Browser realtime remains Socket.IO because native `grpc-js` is a server/runner transport, not a browser protocol. See the [runner gRPC runbook](../operations/runner-grpc-runbook.md) for ownership and verification details.

### Client layout: views and the tool workbench

The client window is an app toolbar across the top (organization, views, activity, user) over the active view (openspec `composed-views`). A **composed** view (threads, grid, inbox, kanban, factory) is a navigator, a main dock and, on the right, the **tool workbench** (openspec `unified-tool-workbench`): one Dockview area of ordinary tool tabs (Changes, History, Stash, Worktrees, Pull Requests, Actions, Issues, Files, Browser, Desktop, Comments, Activity, Factory lanes, Terminal) opened from a searchable `+` launcher, the Alt+key shortcuts, `?panel=` and the thread's ⋮ menu, all through one controller (`components/workbench/workbench-controller.ts`). The tools are declared once in `TOOLS` (`lib/tool-panels/registry.ts`); each view lists the tools it accepts and remembers the ones open (`stores/view-workspaces.ts`). The header's toggle (Ctrl+Alt+B) shows and hides the workbench; there is no tool rail. The terminal also keeps its bottom area. The rules a change must respect are in `packages/client/CLAUDE.md` (Window: toolbar, views, workbench).

#### What each part of the window holds

- **App toolbar (`components/app-toolbar/`, `AppToolbar`).** One row of icons across the top of the window in every view. On the left: the organization, new thread, add project, the views (threads, kanban, factory, automation inbox, workflows), the project filter, the activity panel and **More**, which holds the views opened now and then (analytics, artifacts, code tours). On the right: the live figures and the user's menu (preferences, **Project settings**, a searchable list of projects whose choice opens that project's settings, shortcuts and logout).
- **Live figures (`LiveStats`).** Threads waiting for the user, threads at work, pull requests in the merge queue and Actions runs not ended. Each opens its list.
- **Indicators.** `ButtonIndicator` is the dot on the inbox and the activity panel, and also the count over pull, push and downloads.
- **Thread list header (`ThreadListTools`).** The thread search (also Ctrl+Shift+L), the sort and, while a grid is shown, the grid size.
- **Sidebar.** The Inbox (`selectInboxThreads`: the pinned threads, done ones included, the ones at work or waiting for the user, and the last 8 that ended, read or not); **Projects**, an accordion per project of the scope with its latest threads but the pinned ones, those in the Inbox included, shown also when it has none; thread rows with status badges, scratch and shared threads, and search.
- **Workflows picker.** `/workflows` without exactly one project picked shows `WorkflowsProjectPicker`, the picked projects first.
- **Views (`lib/views/registry.ts`).** Single: workflows, analytics, artifacts, code tours, all-threads, external session, add project. Composed: threads and grid, which accept every tool but Factory lanes, and the board views inbox, kanban and factory, which share their tools and drop Stash, Worktrees and the test runner. The factory alone also accepts Factory lanes, beside a thread; its board shows them in a popup from its header (`FactoryLanesDialog`). No view has `defaultTools` now.
- **Boards.** A board view's board fills the navigator and the center. A thread opened from the kanban board or the factory queue shows in a popup over the board (`components/BoardThreadPopup.tsx`); the inbox narrows to a column beside its thread.
- **Workbench.** The tab bar's `+` opens a New tab, the searchable launcher (`ToolLauncher`, grouped, filtered by the view and the open thread); an empty workbench shows one. A tool's catalog entry (`TOOLS`) holds its group, icon, title, keywords, Alt key, `?panel=` values, singleton or multi-instance, default area and availability. The test runner is a center view the launcher also lists.
- **Key components.** `NewThreadDialog` (mode, model, branch, prompt), `ThreadView` (messages, tool call cards, input and stop button under the thread's own header, `ProjectHeader`: breadcrumb, title, preview, share, ⋮), `ToolCallCard`, `PromptInput`, and `ReviewPane` (the diff viewer the mobile layout keeps).
- **Realtime after a gap.** `resyncThread` / `resyncLoadedThreads` refetch the visible threads, the focused one first, and mark the other loaded ones stale; a grid column refetches when it comes back on screen (`refreshIfStale`). A column downloads and mounts its thread the first time it comes on screen, or at once when it is the selected one, and then stays mounted (`components/live-columns/use-has-appeared.ts`).
- **Scratch compose.** `/scratch/new` is entered with `startNewScratchThread()` and left with `cancelNewThread()` (`ui-store.ts`); `ThreadView` reads `newThreadIsScratch` to render the compose UI without a `ProjectHeader`. Templates and automations are allowed for scratch threads at the type level but not surfaced there.
- **Device panel.** The toolbar's rotate, network profiles and snapshots go through `GET`/`POST /api/device/emulator`. The menu beside Start keeps no-window and save-state on the device (`stores/emulator-start-store.ts`) and offers cold boot and wipe data; for an AVD listed in `coldBootAvds` it disables save state and says how to change it.

### Server feature module pilot: `modules/threads`

Thread creation (`POST /api/threads`, `POST /api/threads/idle`) and thread forking (`POST /api/threads/:id/fork`, `POST /api/threads/:id/fork-and-rewind`) are the first server flows organized as a feature module with ports and adapters. The route handlers in `packages/server/src/routes/threads.ts` only parse or read the body and map results to HTTP. Orchestration lives in `packages/server/src/modules/threads/`:

```text
route (HTTP parse/map) → composeCreateThread(env) → makeCreateThread(ports)
                                                   ├─ domain/creation-target.ts  (pure scratch/project normalization)
                                                   └─ ports: runner resolution · remote creation · registry · routing cache
route (HTTP read/map)  → composeForkThread(env)   → makeForkThread(ports)   [variant: fork | fork-and-rewind]
                                                   └─ ports: source runner resolution · remote fork · registry · routing cache
                                                           ↑ infrastructure/ adapters over runner-forwarding, runner-resolver, thread-registry
```

Both use cases share the registry and routing-cache ports, the `__default__` bypass, and the actor-scoped runner resolution. The fork use case takes a `variant`; the only variant-specific step inside it is where the runner's response carries the new thread (top-level for `fork`, nested under `thread` for `fork-and-rewind`). The runner path and the two error-message formats are transport details in `infrastructure/runner-adapters.ts`, and the HTTP failure strings stay in the route.

`scripts/fitness/check-module-boundaries.ts` (part of `bun run lint`) enforces the layering. `domain/` and `application/` must not import Hono, Drizzle, gRPC, the DB, server services, or `infrastructure/`. Code outside the module imports only `index.ts` or `composition.ts`. This is a scoped pilot. Other routes (`rewind`, delete cleanup, the proxied endpoints), list/detail queries, and the runtime are unchanged. It is not a CQRS or repository-wide folder migration. See [threads domain](../domain/threads-and-worktrees.md#thread-creation-flow) and [thread fork flow](../domain/threads-and-worktrees.md#thread-fork-flow).

**Message search** (`server/services/search-repository.ts`) matches the folded text of `message_search_text`. On SQLite, `message_search_index` (FTS5, `trigram`, `detail=none`, migration `202612242110_message_search_index`) finds the candidates and triggers on `message_search_text` keep it in step; the index covers every user, so the query on it always carries the searching user's `threadScope`. Searches it cannot answer (under three characters, or before the backfill of the folded text has run) go through the user's own messages. PostgreSQL has no trigram index. `INSERT INTO message_search_index (message_search_index) VALUES ('rebuild')` builds it again.

### Runner data operations (`@funny/shared/runner-data-operations`)

A runner has no database: it asks the server for every read and write through 77 **data
operations** (`data:get_thread`, `data:insert_message`, …) on the gRPC `operations` stream. Each one
is declared once, as an entry of the catalog in `packages/shared/src/runner-data-operations/` (one
file per group: threads, messages, permissions, projects, queue, profile, watchers and jobs,
activities, factory, automations):

| Field of an entry      | What reads it                                                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name` (`data:x`)      | runner callers (`sendRemoteData` takes a `DataOperationName`), the server's guards and handlers                                                         |
| `kind`                 | the `OperationsRequest` oneof case it travels in (checked against the Buf-generated type)                                                               |
| `scope`, `sandbox`     | `data-scope.ts`: `DATA_SCOPE_RULES`, `SANDBOX_ONLY_TYPES` and `NEVER_FROM_SANDBOX_TYPES` are derived from them                                          |
| `persistent`           | the runner's outbox and the server's idempotency store                                                                                                  |
| `notFound`             | which empty lookups the server answers NOT_FOUND, and what the runner reads that as                                                                     |
| `toWire`, `wireFields` | the runner's `grpc-operations-adapter.ts` (caller's body → protobuf value)                                                                              |
| `fromWire`             | the server's `grpc/operations-handler.ts` (decoded value → the `data:x` request; the user id comes from the authenticated runner, never from the value) |
| `input`                | the request's fields: the server checks every request against it (below), and the handler reads the typed result as `ctx.input`                         |
| `output`               | the handler's answer (`DataOperationHandlers` in `data-message-handler-types.ts`)                                                                       |

The two adapters keep only transport (pending operations, deadlines, outbox, idempotency,
failure codes). What needs the database stays on the server, keyed by the catalog's names: the
ownership checks (`data-ownership.ts`), the indirect thread references and the response filters of
the `list` operations (`data-scope.ts`).

**Inputs are checked before anything runs.** `grpc/operations-handler.ts` builds the request with
the entry's `fromWire` and parses it with the entry's `input` schema (`checkDataRequest`) before
the idempotency store, the ownership and scope guards and the handler. A request that does not
match is answered `INVALID_ARGUMENT` ("operation request does not match data:x", not retryable): it
is not authorized, not executed and not recorded as an accepted mutation, the stream keeps serving,
and the runner fails the caller and drops the write from its outbox. The refusal is logged with the
operation and the field paths (`payload.role: invalid_type`), never a value. The guards and the
handler read the same checked object. What the check does to an accepted request:

- fields the schema does not name are dropped (among them the `_field: 'field'` markers
  proto-loader adds for a present `optional` field);
- a non-`optional` proto string that proto3 left out because it was empty is read as `''`
  (`text` in `fields.ts`), so a lookup by an empty id still answers "none";
- an identifier an operation cannot work without (`id` in `fields.ts`: the row a write targets,
  the thread a command runs for) must be present and not empty;
- a `google.protobuf.Struct` (`struct`: a thread or watcher row, a patch, a queue entry) is checked
  to be a JSON record; its fields are not described yet, and its handler stores or filters it as
  before.

**To add an operation:** add its message and oneof case to `protocol/runner/v2/operations.proto`
(and regenerate), its entry to a group file, its handler in `data-message-handlers*.ts`, a sample in
`runner-data-operations/__tests__/samples.ts`, and a row in `data-scope-operations.test.ts`. The
compiler refuses an entry without `scope` or `sandbox`, a `kind` the proto does not have, a proto
case without an entry, an operation without a handler, a handler for a name that is not an
operation, and a `list` operation without a response filter. The samples and the scope table are
literal (written from the code before the catalog existed): never regenerate them from the catalog.

## Full package map

| Package                     | npm name                         | Role                                                                                                                                                                                                                       | Wired into the live app?                                                                                                                                                                                                                                         |
| --------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared`           | `@funny/shared`                  | Types, Drizzle DB schema, repositories, runner protocol, thread state machine, auth/roles.                                                                                                                                 | Yes — imported by nearly every other package                                                                                                                                                                                                                     |
| `packages/core`             | `@funny/core`                    | Pure logic: git ops (`git/`), agent process factories (`agents/`). No HTTP/DB code.                                                                                                                                        | Yes — consumed by `agent`, `harness`, `reviewbot`, `runtime`, `scheduler`, `server`                                                                                                                                                                              |
| `packages/runtime`          | `@ironmussa/funny-runtime`       | The "runner": Hono routes + services that spawn agent processes, manage worktrees/PTY sessions, and stream operations/events over gRPC. Published independently (`bunx @ironmussa/funny-runtime`).                         | Yes — this is the runner half of the server+runner split                                                                                                                                                                                                         |
| `packages/server`           | `@funny/server`                  | The central coordinator: Better Auth, Drizzle/Postgres or SQLite, users/projects/memberships, proxies agent/git/filesystem requests to runners.                                                                            | Yes — the app's single entry point (`bin/funny.js`)                                                                                                                                                                                                              |
| `packages/client`           | `@funny/client`                  | React 19 + Vite SPA: chat UI, review pane, terminal, kanban, analytics, visualizer host.                                                                                                                                   | Yes — the UI                                                                                                                                                                                                                                                     |
| `packages/client-core`      | `@funny/client-core`             | DOM-free client platform contracts, portable state factories, endpoint/API policy, realtime action/effect interpretation, and resync decisions.                                                                            | Yes — consumed by `packages/client`; designed for future non-DOM renderers                                                                                                                                                                                       |
| `packages/api`              | `@funny/api`                     | tRPC router (`AppRouter`) for the HTTP operations the server answers itself (automations, pipelines, server-answered thread reads/updates). Procedures call ports the server implements, so clients import only its types. | Yes — mounted by `packages/server` at `/api/trpc`; `packages/client` imports `type AppRouter`                                                                                                                                                                    |
| `packages/pipelines`        | `@funny/pipelines`               | Generic DAG/workflow execution engine (JSONata expressions + Mustache templating).                                                                                                                                         | Yes — `packages/runtime/src/services/pipeline-manager.ts` delegates its `runPipeline` calls here                                                                                                                                                                 |
| `packages/workflows`        | `@funny/workflows`               | YAML-based workflow/pipeline definitions, graph builder, Zod schema.                                                                                                                                                       | Yes — `packages/workflows/src/compiler/` (the YAML compiler, used by `packages/runtime`), `packages/client/src/components/WorkflowsSettings.tsx`, `packages/scheduler/src/dispatcher.ts`                                                                         |
| `packages/native-git`       | `@funny/native-git`              | Rust/NAPI-RS module (built on `gitoxide`/`gix`) accelerating git status/diff/log/blame/stash.                                                                                                                              | Yes, optionally — `packages/core/src/git/native.ts` loads it and falls back to the CLI-based implementation when unavailable                                                                                                                                     |
| `packages/plugin-sdk`       | `@funny/plugin-sdk`              | Stable public contract for visualizer plugins (peer-dep `react>=19`).                                                                                                                                                      | Yes — the client's built-in Mermaid/CSV visualizers and third-party plugins both compile against this contract                                                                                                                                                   |
| `packages/evflow`           | `@funny/evflow`                  | In-house TypeScript DSL for Event Modeling (commands/events/aggregates/sagas as code).                                                                                                                                     | Yes, as an "architecture as code" artifact — `packages/evflow/models/funny-runtime.model.ts` encodes the funny domain with it and `packages/runtime/src/__tests__/services/evflow-model.test.ts` checks it in CI; not a runtime dependency of the running server |
| `packages/ingest-client`    | `@funny/ingest-client`           | Thin typed client for funny's ingest webhook API (`FunnyClient`).                                                                                                                                                          | Used by `reviewbot` to report back into funny — not imported by client/server/runtime itself                                                                                                                                                                     |
| `packages/harness`          | `@funny/harness`                 | Experimental public SDK/facade for authoring agents/sessions/tools/workflows without importing the full server/runtime app. Wraps `@funny/pipelines` + `@funny/core`.                                                      | **No** — no other package imports it yet; explicitly "experimental" per its own README                                                                                                                                                                           |
| `packages/reviewbot`        | `@funny/reviewbot`               | Standalone service: fetches a GitHub PR diff, sends it to the Anthropic API, posts a structured review via `gh pr review`. Reports results into funny's ingest API via `@funny/ingest-client`.                             | **No** in-repo consumers; distinct from the in-pipeline reviewer/corrector stages described in [pipelines-and-automation.md](./pipelines-and-automation.md)                                                                                                      |
| `packages/memory`           | `@funny/memory` ("Paisley Park") | Standalone project-memory system (semantic search, temporal decay, LLM consolidation) with its own REST API and MCP server.                                                                                                | **No** — no consumers found anywhere in client/server/runtime/core                                                                                                                                                                                               |
| `packages/chrome-extension` | `@funny/chrome-extension`        | Chrome MV3 "UI Annotator" extension — select/annotate DOM elements on any page and send them to funny.                                                                                                                     | Standalone browser extension; shares only `packages/shared/src/dom/extract.ts` with the in-app Browser Annotator Panel                                                                                                                                           |
| `packages/design-client`    | `@funny/design-client`           | "Open Design" — planned open-source clone of Claude Design for AI-driven visual prototyping.                                                                                                                               | **No** — standalone static status page; generation/editor functionality remains planned (`docs/open-design.md`, `docs/decisions.md`)                                                                                                                             |

## Other top-level components

- **`bin/funny.js`** — the all-in-one CLI. Parses `--port`, `--host`, `--team`, `--token`, `--secret`, `--local`, `--no-open`; runs either a standalone local app or a runner that enrolls with a central `@funny/server` via `--team <url>`. Also dispatches `funny ext …` subcommands for managing visualizer extensions.
- **`packages/desktop/`** (`@funny/desktop`) — an Electron desktop shell. Loads either a remote server URL or a bundled standalone server binary (`scripts/build-server-binary.ts`, `bun run build:desktop-server`) and spawns a local runner when needed (`src/process-manager.ts`). Also hosts the embedded browser: `WebContentsView` tabs (`src/embedded-browser/tab-manager.ts`) controlled by the local runner's `EmbeddedBrowserHost` over a token-protected loopback CDP relay (`src/relay/cdp-relay.ts`) while the funny UI `WebContents` stays isolated from CDP.
- **`scripts/fitness/`** — automated architecture guardrails run in `bun run lint`/CI: layering (`server` can't import `runtime`; `core` can't import `hono`/`drizzle-orm`; `shared` can't import `core`/`runtime`), circular-import detection, file-size ceilings, and baseline-diff checks for TypeScript errors and unvalidated HTTP/JSON/query/socket boundaries (`scripts/fitness/check-*.ts`).
- **`docker/docker-compose.hatchet.yml`** — spins up a self-hosted Hatchet stack (Postgres, RabbitMQ, engine, dashboard). No package in the repo uses it today — **not** `packages/scheduler` or `packages/workflows`, which are separate, in-house engines.

## Orphaned artifacts (do not regenerate blindly)

`domain.yaml`, `context-map.mmd`, and `graph.json` at the repo root are generated DDD artifacts whose header comments reference a `packages/domain-map` CLI tool. That package no longer exists — it was removed in commit `a0184e723` ("refactor: remove domain-map package (superseded by evflow)"). The three files are still git-tracked but nothing in the current repo (no script, package, or doc) regenerates or reads them; they predate the `packages/evflow` "architecture as code" approach described above. Don't treat them as current documentation.
