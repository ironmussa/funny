# CLAUDE.md

Guidance for coding agents working in this repository. This file holds what every task needs. The rules of one area live in that area's own `CLAUDE.md`: see "Before you change X, read Y".

## What This Is

funny is a web UI for orchestrating multiple Claude Code agents in parallel. It uses git worktrees to let each agent work on its own branch simultaneously without conflicts. Think of it as a Codex App clone powered by the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`).

## Commands

```bash
bun install                                    # dependencies (Bun workspaces)
bun run build                                  # build all packages
bun run typecheck                              # the whole repository (baseline diff + proofs)
bun check -p packages/runtime/tsconfig.json    # one project
bun run lint                                   # lint + the fitness:* guardrails
bun fmt <files>                                # format (bun fmt --check to check)
bun run dev:instance --name <name>             # an isolated funny to see a change running
bun run db:push                                # push database schema (Drizzle + SQLite)
bun run db:studio                              # Drizzle Studio
bun start                                      # start from built files
```

`bun run dev`, `dev:server` (Hono, port 3001), `dev:runtime` and `dev:client` (Vite, port 5173, proxies `/api` to the server) are the user's own funny: see "Agent Safety Rules" before starting anything.

## Before you change X, read Y

A nested `CLAUDE.md` loads by itself only when a file of its folder is read. **These files are binding rules, not background:** before you plan or edit in an area below, read its file in full, even when the task looks small.

| Before you change…                                                                                                                                                                                                                                                                                                                                                                      | Read                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Anything the browser shows: React components, UI and styling (shadcn, control heights, font sizes, `data-testid`), settings pages, views, the app toolbar, the workbench and its tools, the data layer and stores, thread titles, the focused thread, Git state in the client, the client half of a live stream                                                                         | [packages/client/CLAUDE.md](packages/client/CLAUDE.md)                                           |
| The server: database schema and migrations, authentication and credentials, automations, workflow runs, GitHub App and connections, sandbox threads and their backup, project secrets, MCP sign-ins, the `funny` MCP tools decided on the server (thread messages, issue tools, stage, queue, settings, spawn), artifacts, runner access proofs, runner scope and the `data:*` channel  | [packages/server/CLAUDE.md](packages/server/CLAUDE.md)                                           |
| The issue factory: runs, flows, gates, triage, review, merge, lanes, the `funny_factory_*` tools                                                                                                                                                                                                                                                                                        | [packages/server/src/services/factory/CLAUDE.md](packages/server/src/services/factory/CLAUDE.md) |
| A tRPC procedure or its port, a REST route, an HTTP contract (`@funny/shared/contracts/*`), the public REST API (`/api/v1`), the client's `trpcCall`                                                                                                                                                                                                                                    | [packages/api/CLAUDE.md](packages/api/CLAUDE.md)                                                 |
| A sandbox provider, a sandbox variant (`base`, `android`, `desktop`, `windows`), what a sandbox machine installs or runs                                                                                                                                                                                                                                                                | [packages/sandbox/CLAUDE.md](packages/sandbox/CLAUDE.md)                                         |
| The runner: starting an agent, agent tools and permissions (tool policy, permission modes, read-only threads, MCP servers offered to an agent), scratch threads, how secrets reach an agent, worktree setup, ports, removing a worktree or folder, storage cleanup, commit hooks, `git gc`, jobs and commands, terminals, browser / desktop / device streams and Android or iOS devices | [packages/runtime/CLAUDE.md](packages/runtime/CLAUDE.md)                                         |
| A git operation, reading a folder's Git state, any call to GitHub's API or `gh`, which Claude Code executable runs, an agent provider                                                                                                                                                                                                                                                   | [packages/core/CLAUDE.md](packages/core/CLAUDE.md)                                               |
| The memory package                                                                                                                                                                                                                                                                                                                                                                      | [packages/memory/CLAUDE.md](packages/memory/CLAUDE.md)                                           |

A change that crosses areas (a new agent tool usually touches the runner and the server; a new setting the client, the API and the server) reads every file it crosses. How a flow works, as opposed to what is forbidden, is in [openwiki/quickstart.md](openwiki/quickstart.md); per-change designs are in `openspec/` under the names these files cite.

## Packages (Bun workspaces)

- **`packages/shared`** — Cross-package kernel: types, errors and models; the DB layer the server uses (`src/db/`); factory-pattern repositories (`src/repositories/*.ts`, `createThreadRepository(db)`, …) that the server calls with its own connection; the runner↔server protocol (`src/runner-protocol.ts`); auth signing helpers (`src/auth/forwarded-identity.ts`); the thread state machine (`src/thread-machine.ts`); HTTP contracts (`src/contracts/*.ts`).
  - `runtime` does NOT import the repositories: it proxies all persistence to the server via `RuntimeServiceProvider`.
  - `client` imports types and browser-safe modules (contracts, zod schemas, `async`) through subpath exports, never the DB layer or repositories.
- **`packages/core`** — Pure logic shared by server and runtime: git operations (`git/`), agent processes (`agents/`), port allocation (`ports/`), the GitHub gateway and App client (`github-api/`, `github-app/`). No HTTP server or database code.
- **`packages/sandbox`** (`@funny/sandbox`) — The sandbox provider layer shared by the server and the issue factory. It has no server dependency: logging and metrics are injected (`SandboxObservability`), and a create request names its sandbox by an `ownerKey` (the server passes the thread id). Hosts reach providers only through the catalog (`productionSandboxProviders`); `@funny/sandbox/providers/fake` and `@funny/sandbox/testing` are for tests. The thread sandbox lifecycle, store, reverse link and routes stay in `packages/server/src/services/thread-sandboxes/`.
- **`packages/runtime`** — The **runner**: Hono routes and services that execute agent work (agent processes, PTY sessions, worktrees, pipelines).
- **`packages/server`** — The application's entry point: authentication (Better Auth), database (Drizzle + SQLite/PostgreSQL), user management, and the proxy to runners. Owns all persistent state.
- **`packages/api`** (`@funny/api`) — The tRPC router of the server-answered groups.
- **`packages/client`** — React 19 + Vite SPA.
- **`packages/desktop`** (`@funny/desktop`) — Electron app. Loads a remote server URL or a bundled local server binary (`bun run build:desktop-server`), manages the local runner (`src/process-manager.ts`), and hosts the embedded browser (`src/embedded-browser/tab-manager.ts`), which the local runner drives over a token-protected loopback CDP relay (`src/relay/cdp-relay.ts`). Build with `bun run --filter @funny/desktop build` / `pack` / `dist`.

## Deployment Architecture

The server and runner are **always separate processes**: the runner is never embedded in the server.

- **Server** (`packages/server`) — The single entry point for all client requests: authenticates, serves the client UI, owns the database, and proxies every agent / filesystem / git request to a runner.
- **Runner** (`packages/runtime`) — Stateless process that executes agent work. It has **no database**: all data is proxied to the server over the gRPC data channel (`data:*` messages). Runners dial out to the server over gRPC (`runner.v2`), so they work behind NAT; server → runner HTTP requests travel inside the same connection as `tunnel` frames.
- **Data flow:** `Browser ⇄ Server` over Socket.IO; `Server ⇄ Runner` over gRPC (direct, or the WebSocket carrier at `/api/runner-grpc/ws`; carrier rules in [packages/runtime/CLAUDE.md](packages/runtime/CLAUDE.md)).
- **Configuration:** `TEAM_SERVER_URL` (required on the runner), `RUNNER_AUTH_SECRET` (required on the server: the root secret of runner ↔ server authentication; a linked runner holds only its own key derived from it), `DATABASE_URL` (optional PostgreSQL on the server; default SQLite at `~/.funny/data.db`).
- **Production runs on Railway** as two services (`funny-server`, `funny-runner`) plus Postgres; runbook in [docs/guides/railway-deploy.md](docs/guides/railway-deploy.md). A new Claude model needs **both** a server deploy (model registry) and a runner deploy (the Claude Code version its build pins).

> **Runners are not sandboxed.** A runner pointed at a remote `TEAM_SERVER_URL` effectively grants that server shell execution in the runner's `$HOME` (git ops, pre-commit hooks, Claude CLI spawn, PTY shells, access to saved GitHub tokens / provider keys). In the Electron desktop app, the embedded browser CDP relay is bound to `127.0.0.1` with a per-launch bearer token and restricted to embedded browser tabs (never the funny UI `WebContents`), while same-user local processes share the runner's OS-user trust boundary. Only connect runners to central servers you trust, and prefer running each runner under a dedicated OS user / VM / container. See the **Machine B — Runner** section in [INSTALL.md](./INSTALL.md) for the full trust-boundary notes.

## Key Patterns

### Runner Isolation (CRITICAL)

**Requests MUST only be routed to the runner that belongs to the requesting user.** Never fall back to a different user's runner, even if that runner is online and connected. This is a hard security boundary: each user's runner has access to their local filesystem, git credentials, and environment. Routing a request to another user's runner would leak data across tenant boundaries. If the user's runner is unavailable, return a 502. Do NOT try another runner.

**The ONE intentional exception — steer-share delegation** (`thread-sharing-steer`). A thread shared at level `steer` lets a non-owner sharee send follow-ups (`POST /:id/message`) and read git (`status`/`diff`/`log`) on the OWNER's runner. This deliberately crosses the isolation boundary, and is allowed ONLY because every condition holds:

1. The route is on a fixed **allow-list**: a steer sharee reaches nothing else (no stop/approve/upload/rewind/convert/fork/tool-calls, no git write, never the owner's GitHub token).
2. The crossing happens in `middleware/proxy.ts` ONLY after `requireThreadSteer` has loaded + authorized the thread. It then certifies a runner FOR THE OWNER (`RunnerFor<Owner, R>` via `withRunnerFor`, never a blind fallback) and sends through `AuthorizedRunnerRequests.sendDelegated`, the one method that signs a different identity (the sharee, with the `steer` claim) than the proof's actor; the fitness check allows it only from `middleware/proxy.ts`.
3. Every crossing emits the `share.steer_delegation` audit record.
4. The runtime re-authorizes via a **signed** `shareLevel`/`onBehalfOfThread` claim in the forwarded identity (it has no DB to look up the grant).

Do NOT widen this allow-list or relax any of those four conditions without revisiting the change's design.md.

**Every server → runner request goes through the proof-gated sink (`runner-request-isolation`).** The two rules above are compile-time obligations (gdp-ts) in `packages/server/src/services/runner-access/`.

- **The sink:** every server → runner request or terminal message goes through `AuthorizedRunnerRequests.send` / `AuthorizedRunnerTerminal.dispatch|listSessions`, which demand a `RunnerFor<A, R>` proof that runner `R` is owned by actor `A` and in scope for the target.
- **The only prover** is `withRunnerFor(actor, target, presence, (actor, runner, proof) => …)` in `runner-for.ts`: the resolver chooses the runner, the prover re-verifies ownership and scope and refuses + audits anything else. A proof is bound to one actor, one runner, one operation, and cannot leave the callback.
- **The sink signs the forwarded identity itself** and drops any identity header a caller supplied: callers never build `X-Forwarded-*` headers.
- **`userId` is REQUIRED** in `findRunnerForProject` / `resolveRunner` / `resolveRunnerDetailed`. The single userless path is the unauthenticated MCP OAuth callback, with its own weaker proof that only `sendOAuthCallback` accepts and no "any runner" fallback.
- **Enforced by** `scripts/fitness/check-runner-request-sinks.ts` (in `bun run lint`: a raw `.request(` / `.dispatch(` / `.listSessions(` outside `services/runner-access/` and `services/grpc/`, `sendDelegated` outside `middleware/proxy.ts`), `bun run lint:proofs` and `bun run typecheck:proofs`.
- Do NOT add a sink, widen the OAuth proof, or re-derive ownership/scope at a call site. The mechanics are in [packages/server/CLAUDE.md](packages/server/CLAUDE.md): read it before touching `runner-access/`, the proxy or a system caller.

**One runner per project, no fallback (`project-runner-binding`).** Inside one user's runners there is a second boundary.

- **Each project runs on exactly ONE of its owner's runners**, the one stored for it (`project_runner_settings.dedicated_runner_id`). When it is offline the request fails with `project-runner-offline`, never a fallback; when it was removed, nobody serves the project until its owner chooses (`runner-not-chosen`).
- **One runner is the user's default** (`user_profiles.general_runner_id`, `defaultRunnerOf`): it does the projectless work (scratch, browse, add-local-project), is given to each new project, and serves a collaborator's own work in a project shared with them. With several runners and none chosen the server never guesses: `runner-not-chosen`.
- **The rule lives in ONE place**, `packages/server/src/services/runner-scope.ts` (`canRunnerAccessProject`, `canRunnerServeProjectless`), enforced in routing, the runner → server data channel and agent events. Never re-derive it at a call site. `runner_project_assignments` is a LOCATION record that runners write themselves; it is never an authorization source.
- **The user's side is the role**, never the existence of a `project_members` row (a viewer has one too): `view` to read the project, `steer` to start a thread in it, decided by `decideProjectAccess`.
- **The project's GitHub token is its owner's credential:** only the owner's runners receive it (`resolveProjectGithubToken`); a collaborator of any role uses their own.
- **Scope writes go through the writers** in `runner-scope.ts` / `runner-manager.ts`, which version the caches (`runner_policy_version`). Never write `runners.role`, `project_runner_settings` or delete runners without going through them. Detail in [packages/server/CLAUDE.md](packages/server/CLAUDE.md).

**A request from a thread's view runs where that thread runs (`thread-context`).** A sandbox thread runs on its own sandbox runner (never a fallback to the local runner), any other thread on its project's runner.

- **Server, one place:** `runner-resolver.ts` takes the thread from a thread route (`/api/threads/:id`, `/api/git/:threadId`) or from the client's thread context (`?threadId=`, or the `X-Funny-Thread-Id` header that `middleware/proxy.ts` folds into the routing query). A context thread only steers requests about its own project (or no project).
- **Client, one place:** API functions about the open thread's workspace (files, search, symbols, skills, raw-file URLs) use `requestInThread` / `urlInThread` / `threadContextHeaders` from `lib/api/_core.ts`, whose open thread comes from `lib/thread-context-source.ts`. Terminals carry `sandboxThreadId` on spawn (`services/socketio/terminal-targets.ts`). Host-only affordances (open in editor / open directory) are gated by `canOpenOnHost(thread)` in `thread-variant.ts`.
- Do NOT pick a runner by project for thread-view data, or branch on `runtime === 'sandbox'` at a call site: add a predicate or route through the thread context.
- **A job or a watcher belongs to the runner that launched or last armed it** (`runner_id`, written by the server from the connection; `runnerOfWork` in `data-scope.ts`): no other runner lists, reads or changes it. When that runner may no longer serve the project, `services/orphaned-work.ts` ends the job as `orphaned` and cancels the wake; nobody inherits them. Do not use `threads.runner_id` for this: it stays the thread's first runner. `threads.runtime` is never written by a runner. The rules for a sandbox thread's jobs and for the runner's own files are in [packages/runtime/CLAUDE.md](packages/runtime/CLAUDE.md).

### Rules that cross packages

- **Thread modes:** `local` runs the agent in the project directory; `worktree` creates a git worktree with an isolated branch. A scratch thread has no project and no git (see "Scratch threads" in [packages/runtime/CLAUDE.md](packages/runtime/CLAUDE.md)); divergence between scratch and normal threads goes behind the named predicates, never a call-site `if (thread.isScratch)` (`fitness:scratch-predicates`).
- **Thread events carry a `threadId`** so the client can associate updates with the right thread.
- **Thread titles:** a stored title is the start of the prompt and can open with a `<referenced-files>` block. Never show `thread.title` raw: draw it with `<ThreadTitle thread={thread} />`, or use `threadDisplayTitle` (`@funny/shared/thread-title`) where a string is needed. The variants and the rename helpers are in [packages/client/CLAUDE.md](packages/client/CLAUDE.md).
- **Files a branch brings are not trusted.** A write into a checkout goes through `resolveInCheckout` (`core/git/checkout-path.ts`), since a tracked link can lead anywhere; a virtual environment git tracks is not activated (`core/env/venv.ts`); a folder in the shared temp directory is made with `ensurePrivateDirectory` (`runtime/lib/private-directory.ts`).
- **Git goes through `packages/core/src/git/`:** `gitRead` / `gitWrite` / `gitNetwork` for git commands and `execute` for other one-shot processes, all from `git/process.ts`.
- **Every request to GitHub's API goes through `githubGateway`** (`@funny/core/github-api`; `fitness:github-gateway`). See "GitHub API gateway" in [packages/core/CLAUDE.md](packages/core/CLAUDE.md).
- **Agent tools and people's access are two vocabularies.** A thread's tool policy is about an AGENT's tools ("Tool policy" in [packages/runtime/CLAUDE.md](packages/runtime/CLAUDE.md)); admin, member, `view` and `steer` are about people.

### State machines

A `status` / `state` / `phase` field is a state machine: declare its transitions in one table, compute each transition from the STORED state with a pure function (`resolveThreadTransition`, `nextSandboxState`), and write it with a compare-and-set (`UPDATE … WHERE state IN (legal from-states)`, row count checked). Do not keep a long-lived actor as a second copy of a stored status, and do not read-check-then-write by id. The rule, the explicit machines and the inventory of lifecycles that are still implicit are in [docs/architecture/state-machines.md](docs/architecture/state-machines.md); read it before adding a status value or a writer.

### Asynchronous orchestration with Effect

Follow the Effect rules of `AGENTS.md`. In addition: preserve `neverthrow` domain results and public service contracts, and use explicit adapters at async boundaries.

### Error Handling with `neverthrow`

Scoped mandate: the policy is narrow on purpose so it can actually be enforced.

- **Required** in `packages/core/**`: all fallible functions MUST return `Result<T, E>` / `ResultAsync<T, E>`. No raw `throw` in new code under `core`.
- **Required at service-method boundaries** in `packages/runtime/src/services/**` and `packages/server/src/services/**`: public methods on service classes MUST return `Result` / `ResultAsync` so callers can compose failure handling.
- **Allowed to `throw`**: Hono route handlers, top-level entry points (`src/index.ts`), test code, and third-party libraries that throw (wrap at the boundary with `Result.fromThrowable` / `ResultAsync.fromPromise`).
- **Client code**: preferred but not required; use whatever fits the call-site.
- Chain results with `.map()`, `.mapErr()`, `.andThen()` instead of nested try/catch; use `ResultAsync` for async operations that can fail.
- A runner route turns a `Result` into an HTTP response with `resultToResponse` (`packages/runtime/src/utils/result-response.ts`); a tRPC port fails with `failure(status, message)` ([packages/api/CLAUDE.md](packages/api/CLAUDE.md)).

## TypeScript

**Use `bun` for type checking, not `tsc`** (`bun check`; the commands are above).

**One exception: the server's gdp-ts proofs stay on `tsc`** (`bun run typecheck:proofs`, which checks `packages/server/type-tests/` and then the whole server). `bun check` does not keep a name from one generic callback (`withRunnerFor`, `withForkInputs`, …) distinct from a name of another call, so using a proof outside its scope type-checks under it. Do not move `typecheck:proofs` to `bun check` while `bun check -p packages/server/tsconfig.proofs.json` reports unused `@ts-expect-error` directives.

## Bug Fixes & Regression Tests

When resolving a bug or problem, always propose adding a test that covers the case (if applicable). The test should fail without the fix and pass with it, so the regression cannot silently come back. If a test is not feasible (e.g., infra-only change, trivial typo, no test harness for that area), say so explicitly instead of skipping silently.

## Agent Safety Rules

**Never start the main dev funny** (`bun run dev`, `dev:server`, `dev:runtime`, `dev:client`, `bun --watch`, `vite`): it uses the main checkout's ports and `~/.funny`, and the runner's `kill-port.ts` kills whatever holds its port, so it would kill the user's own funny. A runner started from an agent's command refuses its host runner's port (`FUNNY_HOST_RUNNER_PORT`, `runtime/lib/host-runner-port.ts`); that is a safety net, not a way to try.

**To see a change running, start an isolated instance:** `bun run dev:instance [--name <name>]` (`scripts/dev-instance.ts`), launched with `funny_run_command` and `service: true`, never with `&` or a plain Bash call.

- **What it is:** the server, runner and client of the current checkout on their own ports, with their own data directory (`~/.funny-dev/<name>`: SQLite database, auth secret, keyring, PTY daemon). It refuses any port of the main funny (read from the main checkout's `.env`).
- **Ports** are kept in that directory's `instance.env`, so a restart opens the same URL; `--print` shows the plan without starting anything.
- **Behind a proxy:** `--public-url https://<host>` makes it work behind a proxy that ends TLS and forwards plain HTTP to the client's port (a Railway domain, a tunnel): sign-in, Secure cookies, allowed origins and live reload then use that origin. Pass it at every start (it is not kept in `instance.env`), and put access control in front, since whoever signs in runs commands on the machine and Vite serves the checkout's files to anyone.
- **Sign in** as `admin` with the password in `~/.funny-dev/<name>/admin-password.txt` (or `ADMIN_PASSWORD` from `.env` when it passes the password policy), drive it with the `funny_browser` tools, and stop it with `funny_stop_command` when you are done.
- **Its telemetry** goes to its own Abbacchio channels (`funny-server-<name>`, `funny-runtime-<name>`, `funny-client-<name>`), so a benchmark there never reads as the main funny being slow: query those.
- **Its session cookies** have their own names too (`funny-<name>.session_token`, `server/lib/auth-cookie-prefix.ts`), since a browser shares the cookies of every port of `localhost`: signing in there does not end the main funny's session.

**To verify that a change compiles**, use `bun run build` (the client builds without errors), `bun check -p <project>/tsconfig.json` or `bun run typecheck`, never a dev server.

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
