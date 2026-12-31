# Development workflow

## Setup and running

```bash
bun install

# Everything at once: server (3001) + runner/runtime (dev-watch) + client (5173, Vite)
bun run dev

# Individually
bun run dev:server       # cd packages/server && bun --watch src/index.ts
bun run dev:runtime       # packages/runtime/src/dev-watch.ts
bun run dev:client        # cd packages/client && npx vite
```

**Agent safety rule — do not violate this in an automated session:** never run `bun run dev`, any `--watch` command, or `vite` directly. These are long-running dev servers; running them headlessly hangs the session and can interfere with the human's own dev server via `kill-port.ts`. To verify a change compiles, use:

```bash
bun run build         # builds client, then runtime, then server
bun run typecheck      # baseline-diff type check (see below) — not raw tsc
bun --check packages/runtime/src/index.ts   # type-check a single file
```

Production start: `bun start` (runs `bin/funny.js` against built `dist/` output). Database: `bun run db:push` / `bun run db:studio` (Drizzle, proxied to `packages/runtime`).

An end user needs no checkout: `bunx funny` runs it without installing, `bun install -g funny` installs the `funny` command, `funny --port 8080` picks the port and `funny --help` lists every option.

To see a change running, an agent starts an isolated instance (`bun run dev:instance`, see "Agent Safety Rules" in the root `CLAUDE.md`), never the commands above.

## TypeScript

Workspace typecheck and client build scripts use Bun 1.5.0 or newer. Type checks use `bun check`, and client builds run it before Vite. The exception is `typecheck:proofs`, which stays on `tsc` and checks the proof type tests and then the whole server. TypeScript remains a development dependency of `evflow` for its `tsserverlibrary` editor plugin, and the runtime retains the TypeScript 5 alias required by its ESLint tooling. `bun check` (1.4.4 to 1.4.6 canary) reports seven unused `@ts-expect-error` directives in the proof tests: it lets a name from one generic callback stand for a name from another call, so a proof used outside its scope would type-check. That is why `typecheck:proofs` runs `tsc`, on the server code too. The canonical repository check is:

```bash
bun run typecheck
```

This runs `scripts/fitness/check-typecheck.ts`, which invokes `bun check` for each configured project, followed by the server proof typecheck. The TypeScript fitness check is a **baseline-diff** check: it compares current type errors against a committed baseline (`.fitness/typecheck-baseline.txt`) so pre-existing debt doesn't block CI while new violations do. Use `bun run typecheck:refresh` only when you've deliberately reduced (never increased) the baseline.

## Lint, format, and architecture guardrails

```bash
bun run lint            # bun lint . + all fitness:*-validation checks below
bun run lint:fix        # bun lint --fix .
bun run format           # bun fmt .            (NOT prettier — no config here, wrong defaults)
bun run format:check     # bun fmt --check .
```

`bun run lint` also runs four baseline-diff "boundary validation" fitness checks (unvalidated HTTP/JSON/query/socket boundaries), each with matching `:refresh` and `:self-test` variants: `fitness:boundary-validation`, `fitness:query-validation`, `fitness:socket-validation`, `fitness:json-validation` (`scripts/fitness/check-*-boundary-validation.ts`).

It also runs `fitness:trpc-api` (`scripts/fitness/check-trpc-api.ts`, tested by `check-trpc-api.test.ts`) for the browser API over tRPC: `packages/api` (`@funny/api`) may import only `@trpc/server`, `zod`, `neverthrow` and browser-safe `@funny/shared` entries; the web client may import the `@funny/api` entry only with `import type` (`TRPC_PATH` comes from `@funny/api/path`, because a value import would run `initTRPC` in the browser); and it may not call a migrated group over REST (`MIGRATED_GROUPS`, with REST-only sub-paths in `restOnly`). A server-answered group is added as a router in `packages/api/src/routers/`, a port in `packages/server/src/trpc/ports/` shared with its REST routes, and a client module calling `trpcCall(() => trpc.<group>.<proc>.query(...))` (see CLAUDE.md, "tRPC for server-answered groups").

It also runs `fitness:runner-transport`, which prevents presentation handlers from importing concrete gRPC code, prevents a global transport locator or a second presence registry, and blocks new runtime consumers of the old monolithic `team-client` facade. The permitted direction is presentation → runner ports → gRPC adapters.

Separately, `bun run fitness` runs the architecture-shape guardrails described in `scripts/fitness/README.md` and enforced against `ARCHITECTURE_EVAL.md`-style rules:

- `fitness:layering` — package dependency direction (e.g. `server` cannot import `runtime`; `core` cannot import `hono`/`drizzle-orm`; `shared` cannot import `core`/`runtime`).
- `fitness:circular` — no file-level circular imports.
- `fitness:size` — per-file line-count ceiling, with tracked waivers.
- `fitness:growth` — blocks PRs that grow already-oversized files further.

All of these are baseline-diff style (compare against `.fitness/*-baseline.txt`), following the project convention: freeze existing debt, block new violations. `AGENTS.md` in this repo requires `bun run lint` and `bun run typecheck` before considering any change complete.

## Testing

- **Unit/integration:** `bun test` (`bun:test`) in every package. Packages whose files need their own global and module registry (module mocks, jsdom) run `bun test --parallel` (`core`, `harness`, `runtime`, `client`; the server uses `--isolate`). The client preloads a jsdom window per file (`packages/client/src/__tests__/dom-environment.ts`, then `setup.ts`). What `bun:test` lacks from vitest (`stubGlobal`, `stubEnv`, `waitFor`, async fake-timer helpers, `mocked`) lives in `@funny/test-kit`. Storybook interaction tests stay on vitest's browser mode (`bun run --cwd packages/client test:storybook`). How mocks, timers and matchers differ from vitest: [`docs/guides/bun-test.md`](../../docs/guides/bun-test.md). Run via each package's own `package.json` `test` script, or `bun scripts/run-tests.ts` from the root. The pre-push hook (`scripts/pre-push.ts`) runs only the suites a push can affect, and inside a `bun test` suite with a test-impact map (currently `server`) only the test files that executed a changed source. CI builds the map on every push to `master`; download it with `bun scripts/test-impact.ts fetch` (needs `gh`). Without a map the suite runs whole. See `scripts/test-impact.ts`.
- **Off your computer:** `bun scripts/remote-test.ts` runs a suite on an InstaBox machine of its own, with your uncommitted changes, and deletes the machine at the end. With the project secret `INSTABOX_API_KEY`, `scripts/run-tests.ts` and the pre-push hook send the heavy suites there by themselves (`scripts/remote-suites.ts`) and run them here when InstaBox cannot. Who gets the key and the image a machine starts from: [sandbox-images.md](../../docs/guides/sandbox-images.md).
- **End-to-end:** Playwright, driven by `bun run test:e2e` (`bunx playwright test`) / `bun run test:e2e:ui`. The full data-testid reference and per-feature test checklist lives in [`e2e/TEST-PLAN.md`](../../e2e/TEST-PLAN.md); spec files live in `e2e/*.spec.ts` (auth, sidebar, kanban, browser-panel, automation-inbox, i18n, dark-mode, accessibility, multi-tab, and more).
- **Regression rule:** when fixing a bug, add a test that fails without the fix and passes with it (per `CLAUDE.md` "Bug Fixes & Regression Tests"). If a test genuinely isn't feasible, say so explicitly rather than skipping silently.
- **UI testid convention:** every interactive element needs a `data-testid` in kebab-case, `{area}-{element}-{qualifier}` (e.g. `sidebar-add-project`, `thread-item-{id}`) — this is what the E2E suite above depends on.

## CI

`.github/workflows/`: `ci.yml` (lint + format-check + test, on push/PR to `master`, Bun **canary** channel is intentional while validating Bun 1.4/Rust builds), plus `e2e.yml`, `security.yml`, `build.yml`, `docs.yml` (VitePress docs at `docs/`, via `bun run docs:dev`/`docs:build`), `link-check.yml`, and `native-git.yml` (builds/tests the Rust `packages/native-git` addon across platforms).

`runner-grpc.yml` adds transport-specific assurance. Relevant pull requests run architecture fitness, runtime adapter contracts, the production vertical/failure matrix, and the Rust Tonic compatibility harness. A scheduled and manually dispatchable 15–30 minute chaos soak exercises reconnects, stalled streams, slow consumers, backlog cleanup, and RSS bounds. See the [runner gRPC runbook](../operations/runner-grpc-runbook.md).

## Error handling convention (`neverthrow`)

- **Required** in `packages/core/**` — every fallible function returns `Result<T, E>` / `ResultAsync<T, E>`; no raw `throw` in new core code.
- **Required at service-method boundaries** in `packages/runtime/src/services/**` and `packages/server/src/services/**` — public methods return `Result`/`ResultAsync` so callers can compose failure handling.
- **Allowed to throw:** Hono route handlers, top-level entry points (`src/index.ts`), test code, and third-party libraries (wrap at the boundary with `Result.fromThrowable`/`ResultAsync.fromPromise`).
- **Client code:** preferred, not required.
- On the server, `result-response.ts` converts `Result` values into HTTP responses.

## UI conventions (packages/client only)

All UI work must use shadcn/ui + Tailwind (Radix primitives) — never hand-roll buttons/dialogs/dropdowns that shadcn already provides, and never pull in another component library. Compose classes with the `cn()` helper (`@/lib/utils`), never raw string concatenation. Text sizing must scale with the user's Settings > Appearance font-size setting via the `*_FONT_SIZE_PX` maps in `@/stores/settings-store` (diffs/editor share one scale, prose/chat and inline code use denser scales) — never hardcode pixel font sizes. Components must use theme CSS variables (`hsl(var(--foreground))`, `bg-card`, etc.), never hardcoded colors, so light/dark both work. See "UI Rules" in `packages/client/CLAUDE.md` for the rest, the `data-testid` naming convention included.

## Project search

Content search keeps no index: each query starts a program that reads the files
then (`packages/runtime/src/services/content-search.ts`). It prefers **bgrep** and
gives the same query to **ripgrep** (`rg`) when bgrep is missing, crashes, hangs for
five seconds, refuses the query or answers something that is not ripgrep's JSON. A
bgrep failure that ripgrep made up for is logged as a warning (`content-search`).

Both are looked up in `PATH`, then `~/.local/bin`, `/usr/local/bin` and
`/opt/homebrew/bin`. One of them must be installed; the runner never downloads
either. ripgrep comes from the system's packages, and
`sh scripts/install-bgrep.sh ~/.local/bin` installs the pinned bgrep. Railway and
sandbox runners get both from their build.

File search uses Git's tracked and untracked, nonignored paths and Funny's shared
smart-case fuzzy path ranking. Scratch directories use a directory walk that
excludes heavy dependency/build directories. File lists refresh every two seconds
and after Git operations. The `@` picker of the prompt uses the same ranking
(`rankFilePaths`, `packages/shared/src/lib/file-search.ts`) over its own list, which
also has the folders and the files Git ignores (`.env`), without the heavy ones.

Results default to 1,000 rows and are capped at 10,000 rows or 8 MiB of engine
output, with truncation metadata. An include glob wins over `.gitignore` in ripgrep,
so a search with one also excludes by name the paths git ignores. Hidden files are
not searched. Rescan and disposal end a running search and reject its result.

The tests in `content-search.test.ts` run with each engine the machine has, so
install both before you change that file. `GET /api/search/health` names the engine
that answered the last search of each project.

## Fork ownership proof checks

Fork uses `@gdp-ts/core` to bind ownership evidence to named, immutable actor and
source snapshots. Only `packages/server/src/modules/threads/domain/proofs/thread-owned-by.ts`
is trusted to mint evidence; its prover stays private. Consumers import the checker
and proof interface from the threads module entry point. Never assert a proof or
use `any` to satisfy one. Keep the operation inside `withForkInputs`.

`oxlint.config.ts` composes the existing rules with GDP's basic rules globally,
recognizes proof imports through the public threads barrel, and enforces no assertions
or `any` in the fork use case and snapshot helper. `bun run lint:proofs` checks
expected failures using a temporary mirror of production paths and the real config.
It runs as part of `bun run lint`.

`bun run typecheck:proofs` checks `packages/server/type-tests/fork-ownership.ts`
without emitting code or accepting baseline diagnostics, including missing/mismatched
proofs and scope escapes. It runs as part of `bun run typecheck`. These examples
never run as runtime tests. Add an `@ts-expect-error` example for each new misuse.

## Runner-request isolation proof checks

Every server → runner request and terminal message carries a `RunnerFor<A, R>`
proof (gdp-ts) that the target runner `R` is owned by, and in scope for, the
actor `A` whose identity is signed into it. The only prover is
`packages/server/src/services/runner-access/runner-for.ts`:
`withRunnerFor(actor, target, presence, (actor, runner, proof) => …)` lets the
resolvers choose a runner, re-verifies ownership (`runners.user_id` or presence)
and scope (`runner-scope`) itself, and refuses + audits anything else
(`authz.cross_tenant_refused` / `runner.scope_denied`). The only sinks are
`AuthorizedRunnerRequests` (`send`; `sendDelegated` for steer-share delegation,
allowed from `middleware/proxy.ts` only; `sendOAuthCallback` for the identity-free
MCP OAuth callback) and `AuthorizedRunnerTerminal`, both in
`services/runner-access/authorized-runner-requests.ts`. The sink signs the
forwarded identity from the certified actor with a fresh nonce per send and drops
every caller-supplied identity header, so handlers never build `X-Forwarded-*`
headers. `userId` is required in `findRunnerForProject`, `resolveRunner` and
`resolveRunnerDetailed`. The `OAuthCallbackRunner` proof is minted only for the
runner a server-signed MCP OAuth `state` is bound to (`mintOAuthCallbackState`,
which itself demands a `RunnerFor` proof); there is no "any runner" path. System routes derive the signed identity from the thread or project owner
in the DB and refuse a mismatching body `userId`.

Checks:

- `bun run fitness:runner-request-sinks` (part of `bun run lint`) fails on a raw
  `.request(` / `.dispatch(` / `.listSessions(` outside `services/runner-access/`
  and `services/grpc/`, on `sendDelegated(` outside `middleware/proxy.ts`, and on
  `createRunnerAccess(` (test-only dependency injection) outside
  `services/runner-access/`. Its allow-list of unmigrated files is empty and must
  stay empty; `--self-test` checks the fixtures.
- `bun run lint:proofs` includes fixtures for a forged `RunnerFor` /
  `OAuthCallbackRunner` cast, minting in the sink file or a route, and an exported
  prover in `runner-for.ts`.
- `bun run typecheck:proofs` checks `packages/server/type-tests/runner-isolation.ts`:
  a missing proof, a proof about another actor or runner, reversed names, an OAuth
  proof passed to `send`, a user proof passed to `sendOAuthCallback`, and a proof or
  named runner escaping its callback.
- `packages/server/src/__tests__/services/runner-access.test.ts` runs the prover
  against the real resolvers, `runners` table and scope rules (owner's runner,
  another user's runner, a runner of another project, the reason when the project's runner is offline,
  ownership-only cleanup) and verifies signed requests with `verifyForwardedIdentity`.

In tests, inject `fakeRunnerAccess(...)` from
`packages/server/src/__tests__/helpers/runner-access-fakes.ts` (selection and
ownership without a database) through the handler or proxy dependencies instead of
mocking resolvers.
