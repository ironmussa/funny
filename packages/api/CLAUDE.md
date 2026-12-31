# packages/api — CLAUDE.md

`@funny/api` is the tRPC router of every group the SERVER answers (openspec `adopt-trpc-browser-api`); the browser calls it at `/api/trpc/*`. What a runner answers stays on REST and the proxy; gRPC and Socket.IO are not part of it. This file also holds the rules of the contracts the router takes as inputs and of the public REST API (`/api/v1`), which the server builds on a tRPC instance of its own.

## The router

- **`appRouter` / `type AppRouter`** live here. A procedure calls `ctx.ports.<group>` (the `ApiPorts` interface) and nothing else. The server implements the ports in `packages/server/src/trpc/ports/`.
- **Allowed imports:** `@trpc/server`, `zod`, `neverthrow` and browser-safe `@funny/shared` entries. `fitness:trpc-api` (in `bun run lint`) fails on anything else. This is what keeps server code out of the client typecheck: Hono RPC (`hono/client`) was rejected because importing the server's route types pulls Bun-only modules into it.
- **The public REST API (`/api/v1`) is not built here:** see the last section.

## HTTP contracts (`@funny/shared/contracts/*`)

- **`packages/shared/src/contracts/<group>.ts`** holds the zod schemas of a group's inputs (and the response types that are not plain entities). They are browser-safe: the `@funny/api` procedures use them as inputs, and the clients import their types.
- **Every server-answered group is a tRPC procedure.** Do not bring back a hand-built endpoint layer (`endpointGroup`, `serveEndpoint`, `callEndpoint`).
- **Request types come from the schemas** (`z.input<typeof schema>`), not from a separate interface, so they cannot claim fields the server does not accept.
- **Map DB rows to the shared type in the server port (`packages/server/src/trpc/ports/`)** (integers to booleans, `null` to absent); never return a raw drizzle row. Thread rows are mapped by `server/src/lib/thread-response.ts`.
- **Thread creation and fork** answer with the row the runner persisted, read back from the server DB (`createdThreadResponse` in `server/src/routes/threads.ts`). The other runner-proxied thread routes are not on contracts, since their responses come from the runner; the client reads them with `request<T>(path)`, whose `T` is unchecked. Move a group over when you touch it.
- **A message's images** come as URLs when the read sets `imageRefs` (openspec `message-image-references`), served by `GET /api/threads/:id/messages/:messageId/images/:index` under the thread's view access on every request. An `idle` thread's, and what the runner reads over the data channel, stay base64 (`server/src/lib/message-images.ts`).

## Choosing the procedure

Every builder authorizes BEFORE the input is validated, so a missing or forbidden target answers 404 / 403 before a bad payload answers 400, as the REST middlewares do.

| Builder                                         | Use it for                                                                     | Refusal                                        |
| ----------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------- |
| `protectedProcedure`                            | any signed-in user                                                             | 401 without a user                             |
| `threadProcedure('view' \| 'owner' \| 'steer')` | an operation on one thread; input carries `id`; the handler reads `ctx.thread` | 404                                            |
| `projectProcedure(capability)`                  | one project; input carries `projectId`                                         | 404 without a role, 403 without the capability |
| `adminProcedure`                                | instance admins                                                                | 403, plus the `requireAdmin` audit record      |
| `resourceProcedure(authorize)`                  | one resource whose port decides from its `id` (designs)                        | the port's 404 / 403                           |

- **`threadProcedure` uses the same decision as the REST `requireThread*` middlewares** (`createThreadAccess` in `server/src/middleware/thread-access.ts`).
- **`projectProcedure` uses the `requireProjectAccess` decision** (`decideProjectAccess` in `server/src/middleware/project-access.ts`).

## The server side (`packages/server/src/trpc/`)

- **Mount order:** `mountTrpc(app)` (`trpc/mount.ts`) serves `/api/trpc/*` after the session middleware and before the runner proxy.
- **Failures:** a port fails with `failure(status, message)`, the status the REST route answers, plus a `code` when the client must tell refusals apart. The procedure ends with `unwrap(await port.x(...))`.
- **A port built per request** takes what belongs to the request: `threads` broadcasts its writes through the request's `browserEvents`; `githubApp` returns the manifest flow to the request's origin; `projects` reads the active organization's name; `projectRunners` stops the agents of a runner that loses access through the request's runner ports, signed as the project owner, through the `runner-scope` writers.
- **A REST route kept for a consumer outside the web client** delegates to the same port through `answerJson(c, port.x(...))` (`trpc/reply.ts`) and says who calls it. Today: the Chrome extension (`GET /api/projects`, `/api/projects/resolve`), client-gpuix (`GET /api/profile`), the e2e fixtures and soak script (`PUT /api/profile`, `DELETE /api/projects/:id`).
- **A removed REST path must be refused on the server** with 404 (`routes/retired-rest.ts`; for threads `REMOVED_THREAD_ROUTES` in `routes/threads.ts`). Never leave it to fall through to the runner proxy, where the user's runner would decide what it may do.
- **Calling a procedure without the tRPC client** (client-gpuix, the e2e fixtures): `GET /api/trpc/<group>.<name>?input=<json>`, `POST` for mutations.

## The client side

- **Call** `trpcCall(() => trpc.<group>.<proc>.query(input))` from `packages/client/src/lib/api/_trpc.ts`. It goes through `request()`, so auth, telemetry and the circuit breaker apply, and it returns `ResultAsync<T, DomainError>`.
- **The session probe** (`profile.get`, like REST `GET /profile`) is exempt from the 401 → `onUnauthorized` handler in `client-core/src/api-client.ts` (`isSessionProbe`).
- **Once a group migrates**, add it to `MIGRATED_GROUPS` in `scripts/fitness/check-trpc-api.ts`, with any sub-paths that stay REST in `restOnly` (or `exact: true` when only the bare path moved). After that, a REST call or a contract use for that group from the client fails lint.
- **`projects` (and the runner settings under it) has no `MIGRATED_GROUPS` entry**, since server-answered and runner-answered routes share its paths.

## What stays REST, and why

Each of these is answered by a runner, called by a runner, or reached by a redirect.

- **Runner-proxied thread operations** (create, message, stop, fork, delete, …). The server-answered thread operations (lists, detail, messages, search, field updates) are tRPC only.
- **Project creation** (proxied to the user's runner when one is connected) and the project's filesystem / git routes (branches, checkout, hooks, config, weave, running commands).
- **Pipeline approval gates:** the server may proxy them to a runner. Pipeline CRUD and run history are tRPC.
- **Job cancel and log reads:** the runner owns the process. The `jobs` list and `watchers` are tRPC.
- **Workflow definitions:** the runner owns the files. `workflowRuns` (the caller's own runs: list, read, start, cancel, resume, answer an approval) is tRPC only.
- **A design's folder on disk** is the runner's; `designs` moves rows only.
- **GitHub's manifest callback** `GET /api/settings/github-app/callback`: GitHub redirects the browser there.
- **What a runner calls with its own credential:** register, enrollment start / poll, heartbeat, tasks. The user-facing `runners` routes (list, remove, project assignment, enrollment lookup and approval) are tRPC.

## Rules of single groups

- **`mcpConnections`** lists and signs out the caller's own MCP sign-ins in a project. It never returns a token.
- **`personalTokens`** (the caller's own tokens for the public REST API, Settings > API tokens; `trpc/ports/personal-tokens.ts`): `create` answers the plaintext once.
- **`projectSecrets`** lists names and settings only, never a value.
- **`factory`:** saving settings needs `steer`. See `packages/server/src/services/factory/CLAUDE.md`.
- **`settings`:** SMTP is admin-only.
- **`activities`** (list, dismiss, clear) holds rows the runner writes over the data channel (`services/activities/activity-service.ts`) and rows the server writes with no runner (`services/activities/server-activities.ts`). See [openwiki/architecture/background-activities.md](../../openwiki/architecture/background-activities.md).

## Public REST API v1 (`/api/v1`)

For clients outside the web app (openspec `public-rest-api-v1`; guide: [docs/guides/public-api.md](../../docs/guides/public-api.md)). `trpc-to-openapi` serves it from the `publicV1Router` in `packages/server/src/public-api/` (its own tRPC instance typed with `OpenApiMeta`, not `@funny/api`, whose import rule forbids the library's node modules); the document is `GET /api/v1/openapi.json`.

- **Every procedure declares `meta.openapi` and an `.output()` schema** in `@funny/shared/contracts/public-v1.ts`. Output parsing strips undeclared fields, so a response never carries more than the published contract (a project's path on disk never leaves). A test walks every procedure to keep it so. Procedures call the same ports as the web client.
- **Authentication is a personal API token only** (`Authorization: Bearer funny_pat_…`, `server/src/services/personal-access-tokens.ts`: SHA-256 hash stored, expiry, revocation, `pat.*` audit records).
- **`/api/v1` is mounted before the session middleware and never reads a session.** Anywhere else a token gets 401 from its own step in `server/src/middleware/auth.ts`.
- **Limits:** 120 requests a minute per token owner, plus a per-IP limit.
- **`POST /api/v1/threads`** creates and starts a thread through `startThreadOnRunner`, on the caller's runner via `withRunnerFor` and the certified sink: 404 for a project the caller cannot see, 403 without `steer`, 502 when their runner is offline, never another user's runner. It refuses permission modes that approve tool calls unattended (`autoEdit`, `auto`, `bypassPermissions`).
- **Adding an endpoint is a public-contract decision:** add the schema to `contracts/public-v1.ts`, the procedure to `server/src/public-api/router.ts`, and document it in the guide.
