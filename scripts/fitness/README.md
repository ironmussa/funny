# Architecture Fitness Functions

Automated checks that guard the architectural properties called out in `ARCHITECTURE_EVAL.md`. Run them in CI on every PR and locally with `bun run fitness`.

| Script                                | Enforces                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check-layering.ts`                   | `server` does not import `runtime`; `core` does not import `hono` or `drizzle-orm`; `shared` does not import `core` or `runtime`.                                                                                                                                                                                                   |
| `check-runner-transport.ts`           | gRPC remains the only runner data plane: no runner Socket.IO namespace, removed transport configuration, runtime Socket.IO dependency, or direct runner HTTP routing may return.                                                                                                                                                    |
| `check-agent-neutral-tools.ts`        | funny's agent tools reach every provider: no `createSdkMcpServer` (Claude-only, in-process) in `runtime/src` or `core/src`. Define `AgentToolDefinition`s and serve them with `grantAgentMcpHttp` (`runtime/src/services/agent-mcp-http.ts`).                                                                                       |
| `check-circular.ts`                   | No file-level circular imports within `core/src`, `runtime/src`, `server/src`, `client/src`.                                                                                                                                                                                                                                        |
| `check-file-size.ts`                  | No source file over 1500 lines, except files on the explicit waiver list (each with a decomposition target).                                                                                                                                                                                                                        |
| `check-file-growth.ts`                | No file already over 1500 lines may grow by more than 100 net lines in a single PR. Compares HEAD against `origin/master` (or `$BASE_REF`).                                                                                                                                                                                         |
| `check-boundary-validation.ts`        | No unvalidated Hono request-body read, `c.req.json()` or `c.req.json<T>()` (a type argument checks nothing at run time), in `packages/server/src/routes` or `packages/runtime/src/routes`. Every body read must pass through a Zod validator such as `parseJsonBody(c, schema)` / `schema.safeParse(raw)`; the baseline is empty.   |
| `check-query-boundary-validation.ts`  | No NEW typed Hono `c.req.query()` reads in route files without `parseQuery(c, schema)`. The check only targets number, boolean, enum/cast, and list coercions; plain string query reads are intentionally out of scope. Existing debt is frozen in `.fitness/query-boundary-validation-baseline.txt`.                               |
| `check-socket-boundary-validation.ts` | No NEW inbound Socket.IO payload handlers in server socket services or the runtime team client without a nearby Zod parse signal. Existing socket debt is frozen in `.fitness/socket-boundary-validation-baseline.txt`.                                                                                                             |
| `check-json-boundary-validation.ts`   | No NEW direct `JSON.parse` calls in server/runtime/shared/core/memory source without explicit baseline refresh. New persisted or external JSON consumers should use `parseStoredJson` or `parseExternalPayload`.                                                                                                                    |
| `check-status-writers.ts`             | A table whose `status` follows a state machine (watchers, jobs, thread sandboxes, runner enrollments and tasks, automation and scheduler runs, pending permission requests) is updated only by its owner, which checks the transition with a compare-and-set. See `docs/architecture/state-machines.md`.                            |
| `check-workspace-removal.ts`          | `removeWorktree`, `removeBranch` and `pruneOrphanWorktrees` are called only from `packages/runtime/src/services/workspace-cleanup.ts`, which stops processes, validates the target and records the removal as an activity; the server never calls them. See openspec `track-funny-actions` (design D10).                            |
| `check-settings-index.ts`             | Every id in the client settings index (`packages/client/src/components/settings/settings-index.ts`, searched by the settings sidebar filter) is unique and rendered as a `settingId="…"` somewhere, and `settings-section-header` is used only by the `SettingsSection` primitive.                                                  |
| `check-client-styling.ts`             | `packages/client/src` follows the font size setting and the theme: no `text-[Npx]`, no pixel `fontSize`, no Tailwind arbitrary colors (`text-[#…]`) or inline color literals, and Monaco themes are defined only in `lib/monaco-theme.ts`. A deliberate exception carries `ui-rules-allow: <reason>` on the line or the line above. |
| `check-typecheck.ts`                  | No NEW `bun check` errors vs the frozen baseline at `.fitness/typecheck-baseline.txt`. Pre-existing errors stay tracked but don't block commits. Refresh the baseline with `bun run typecheck:refresh`. Wired into the pre-commit hook for any commit that touches `.ts`/`.tsx`.                                                    |

## Refreshing the typecheck baseline

When you fix a baseline error (or add a new file with intentional errors flagged for follow-up), refresh the baseline:

```bash
bun run typecheck:refresh
git add .fitness/typecheck-baseline.txt
```

Goal is for the baseline to shrink over time. PR reviewers should reject baseline growth without a stated reason.

## Refreshing the boundary validation baseline

The baseline is empty and should stay so. If a new unvalidated body read is truly intentional temporary debt, refresh the boundary baseline:

```bash
bun run fitness:boundary-validation:refresh
git add .fitness/boundary-validation-baseline.txt
```

Prefer adding a Zod schema and validating the parsed body near the `c.req.json()` or `c.req.json<T>()` call. Accepted patterns are:

- `parseJsonBody(c, schema)` for new route code.
- `validate(schema, raw)` after assigning `raw = await c.req.json()`.
- `schema.safeParse(raw)` after assigning `raw = await c.req.json()`.

The body checker intentionally focuses on HTTP JSON request bodies. Query params, Socket.IO payloads, persisted JSON, and external provider responses are separate boundary checks.

The checker has fixture coverage for duplicate occurrences, typed reads (on one line and on several), accepted validation patterns, and new-debt detection:

```bash
bun run fitness:boundary-validation:test
```

## Refreshing the query validation baseline

Typed query parameters should use `parseQuery(c, schema)` with Zod coercion helpers where needed:

- Use `z.coerce.number()` for numeric query params.
- Use `queryBoolean` for booleans so `"false"` parses to `false`.
- Use `z.enum([...])` for enum-like query params.
- Use `queryList(schema)` for repeated or comma-separated list params.

When migrating typed query reads to `parseQuery`, the baseline should shrink. If a new typed query read is intentional temporary debt, refresh the query baseline:

```bash
bun run fitness:query-validation:refresh
git add .fitness/query-boundary-validation-baseline.txt
```

The checker has fixture coverage for string-read exemptions, numeric/boolean/enum/list detection, and new-debt detection:

```bash
bun run fitness:query-validation:test
```

## Refreshing the socket validation baseline

Inbound Socket.IO payloads should use a shared parser or schema at the socket boundary:

- Use `parseSocketPayload(schema, data)` or a specific `parse*` helper for direct `socket.on(...)` handlers.
- Use `registerSocketHandlersWithSchema(..., { payloadSchema })` for grouped fire-and-forget handlers.
- Use `registerSocketRpc(..., { payloadSchema })` for ack-based RPC handlers that consume payload data.

When migrating socket handlers to explicit payload schemas, refresh the socket baseline:

```bash
bun run fitness:socket-validation:refresh
git add .fitness/socket-boundary-validation-baseline.txt
```

The checker has fixture coverage for accepted parse helpers, RPC schemas, and new-debt detection:

```bash
bun run fitness:socket-validation:test
```

## Refreshing the JSON validation baseline

Persisted JSON and external payloads should be parsed with a Zod schema:

- Use `parseStoredJson(schema, raw, label)` for DB/storage/file JSON text.
- Use `parseExternalPayload(schema, value, source)` for already-decoded provider/API payloads.
- Keep one-off direct `JSON.parse` behind a narrowly scoped parser and tests, or refresh the baseline with a reason.

When migrating direct `JSON.parse` call sites, refresh the JSON baseline:

```bash
bun run fitness:json-validation:refresh
git add .fitness/json-boundary-validation-baseline.txt
```

The checker has fixture coverage for helper exemptions and new-debt detection:

```bash
bun run fitness:json-validation:test
```

## Adding a waiver

Edit `check-file-size.ts` and add an entry to `WAIVERS` with `{ current, target, note }`. The PR description MUST link to a decomposition plan. Waivers are expected to shrink — `target < current` is the norm.

## CI wiring

Add to your PR workflow:

```yaml
- run: bun run fitness
```

Or individual checks:

```yaml
- run: bun run fitness:layering
- run: bun run fitness:size
- run: bun run fitness:circular
- run: BASE_REF=origin/${{ github.base_ref }} bun run fitness:growth
```
