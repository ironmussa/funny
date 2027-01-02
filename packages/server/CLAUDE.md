# packages/server — CLAUDE.md

The server authenticates users, owns the database, serves the client and proxies every agent / filesystem / git request to runners. The issue factory has its own file (`src/services/factory/CLAUDE.md`). Paths below are relative to `packages/server/src/` unless they name a package.

## Processes and the runner connection

- **Server and runner are always separate processes.** The runner (`packages/runtime`) is never embedded in the server and has no database: all its data goes through the gRPC data channel (`data:*`).
- **Entry point:** `index.ts` starts the Bun host (`hosts/bun/main.ts`). The HTTP composition (middleware, routes, runner proxy) is host-independent in `app.ts` (`createServerApp`); host-specific assets (client bundle, extensions) are mounted by `hosts/bun/assets.ts`.
- **Server secrets** go through `lib/server-secrets.ts`.
- **Runners dial out over gRPC** (`runner.v2`; server `services/grpc/`, runtime `services/grpc-runner-client.ts`), so they work behind NAT. Server → runner HTTP requests travel inside the same connection as `tunnel` frames. Browser ⇄ server is Socket.IO (`/socket.io/`, one multiplexed stream, `services/socketio/`), filtered per user.
- **Direct carrier:** `RUNNER_GRPC_ENDPOINT`. A bare `host:port` has no TLS and is refused outside a private network: write `https://` (or `http://` to accept cleartext).
- **WebSocket carrier** (default when `RUNNER_GRPC_ENDPOINT` is unset): the runner derives `wss://<TEAM_SERVER_URL host>/api/runner-grpc/ws` (`RUNNER_GRPC_WS_PATH`; `services/grpc/websocket-carrier.ts`, runtime `services/grpc-websocket-bridge.ts`). It only moves bytes: the protocol and per-stream authentication stay in gRPC.
  - It authenticates the upgrade itself: the runner sends its token as `Authorization: Bearer`, and a bad token gets 401.
  - A runner from before that check sends no token and gets a separate pool (64 sockets, 4 per address, closed if silent for 10 s), so it cannot crowd out authenticated runners. `RUNNER_GRPC_WS_ALLOW_UNAUTHENTICATED=false` refuses them.
- **Configuration:** `TEAM_SERVER_URL` is required on the runner. `RUNNER_AUTH_SECRET` is required on the server: it is the ROOT secret, and a linked runner holds only its own key derived from it (`packages/shared/src/auth/runner-keys.ts`), so one runner cannot forge requests for another.
- **Runners are not sandboxed:** a runner grants its server shell execution in the runner's `$HOME`, with its saved GitHub tokens and provider keys. See [INSTALL.md](../../INSTALL.md), "Machine B — Runner".
- **Production** is on Railway: [docs/guides/railway-deploy.md](../../docs/guides/railway-deploy.md). A new Claude model needs BOTH a server deploy (model registry) and a runner deploy (the Claude Code version its build pins).

## Database and migrations

- **SQLite** (`bun:sqlite` + Drizzle, `~/.funny/data.db`) by default; PostgreSQL when `DATABASE_URL` is set. Tables are created on startup by `db/migrate.ts` (raw SQL, not Drizzle migrations); the schema is in `packages/shared/src/db/`.
- **Name a new migration by the UTC minute you write it**, `YYYYMMDDHHMM_what_it_does` (`date -u +%Y%m%d%H%M`), never by the next number: two branches would take the same one.
- **Append it to the end of the array**, whose order is the order they run in.
- **Never rename a migration that has run somewhere:** its name is how a database knows it was applied.

## Authentication and accounts

Better Auth with cookie sessions, always (`lib/auth.ts`). Self-registration is disabled: an admin creates users. Sessions expire after 7 days. The auth secret is generated into `~/.funny/auth-secret`. Each user sees only their own projects, threads and automations.

- **First admin:** created only when no user exists. Username `admin` (`ADMIN_USERNAME`), email `admin@local.host` (`ADMIN_EMAIL`).
- **No static default password.** `ADMIN_PASSWORD` is used when it passes the policy. Otherwise a random one is written to `<data dir>/admin-password.txt` (mode `0600`); only the file path is printed to stderr, never the password. A weak `ADMIN_PASSWORD` is rejected (audited) and falls back to a generated one.
- **Password policy** (`lib/password-policy.ts`): at least 10 characters with uppercase, lowercase and a digit. Every Better Auth endpoint that sets a password (change, reset, admin create / set) runs it in a `before` hook (`validateAuthRequestPassword`).
- **Removing or banning a user ends every credential of the account**, not only its sessions. `isActiveAccount` (`services/account-state.ts`) is asked by runner bearer authentication, invite tokens, provisioning tokens and enrollment polling. Better Auth's `databaseHooks` run `services/account-revocation.ts`: removal deletes the runners, registration tokens and memberships; a ban ends the open runner sessions and keeps the rows. A new kind of credential must ask `isActiveAccount` too.
- **A bearer the server issues and must show again** (a runner's token, a runner invite token, an organization invite link) is stored as its hash plus a copy encrypted with the keyring (`lib/stored-token.ts`), never in clear. Look a presented one up with `hashToken`. One that is shown only once keeps its hash alone.
- **An invite link lasts as long as its creator could make it:** `routes/invite-links.ts` asks on every use that the creator is an active org admin with at least the link's role, and lists a link's token only to a member who may grant its role.
- **A session that says `admin`** is read from the store, not from Better Auth's cookie cache (`middleware/auth.ts`).
- **Work that starts with nobody asking** (an automation's tick, the factory's) asks `mayStartWork` (`services/work-access.ts`): an active account that still holds `steer` on the project. Otherwise the automation or factory is turned off, audited.
- **Sign-in lockout** (`middleware/login-throttle.ts`) counts by the user Better Auth will check: the field the path reads, from an `application/json` body, resolved to the user's id. Any other body is refused.
- **A local path is not a membership:** `setMemberLocalPath` keeps a non-member's path (someone who reaches the project through an organization) in `project_local_paths`, which no access decision reads.
- **The runner's side:** `packages/runtime/src/middleware/auth.ts` accepts `X-Runner-Auth` plus the signed forwarded identity.
- **In the client:** a browser keeps the interface state of one account (`funny:state-owner`, `lib/logout-cleanup.ts`). Put a signed-in user in with `useAuthStore.getState().adoptUser`, never `setState`: another account's state is removed and the page reloads first.

## Keyring and per-user git identity

- **Per user:** git name / email, used as `--author` on commits and merges, and a GitHub personal access token, used as `GH_TOKEN` for push and pull request operations.
- **Tokens are encrypted at rest** with AES-256-GCM and a rotatable keyring (`packages/shared/src/lib/crypto.ts`), generated on first use at `~/.funny/encryption.keys.json`. The legacy `~/.funny/encryption.key` is still read as keyId `legacy`. The files are created `0600` and refused if readable by others.
- **`FUNNY_ENCRYPTION_KEYS`** (JSON `{"active":"k1","keys":{"k1":"<hex-64>"}}`) replaces those files on the server and is read-only. It must contain every key that encrypted existing rows. The source is chosen in `lib/server-secrets.ts`.
- **A lost keyring makes every saved token unrecoverable.**

## Runner access: the proofs (`runner-request-isolation`)

The core rule, the steer-share exception with its four conditions and the project ↔ runner binding are in the root `CLAUDE.md`, "Runner Isolation (CRITICAL)". They are enforced at the SINK, as compile-time obligations (gdp-ts), in `services/runner-access/`. Detail: [openwiki](../../openwiki/operations/deployment-and-auth.md), "Server → runner requests are proof-gated".

- **Every server → runner request or terminal message** goes through `AuthorizedRunnerRequests.send` / `AuthorizedRunnerTerminal.dispatch|listSessions`, which demand a `RunnerFor<A, R>` proof that runner `R` is owned by actor `A` and in scope for the target.
- **The ONLY prover is `runner-for.ts`:** `withRunnerFor(actor, target, presence, (actor, runner, proof) => …)`. It lets the resolver CHOOSE the runner, then independently re-verifies ownership (`runners.user_id`, or presence) and scope (`runner-scope`), and refuses and audits anything else.
- **The sink signs the forwarded identity itself** from the certified actor (fresh nonce per send) and drops any identity header a caller supplied. Callers never build `X-Forwarded-*` headers.
- **Names and proofs cannot leave the callback**, so a proof is bound to one actor, one runner, one operation.
- **`userId` is REQUIRED** in `findRunnerForProject` / `resolveRunner` / `resolveRunnerDetailed`.
- **System callers** (project-runner-settings stop-sessions) derive the actor from the PROJECT OWNER in the DB, never from the request body. A mismatching `userId` is refused and audited.
- **The single userless path is the unauthenticated MCP OAuth callback.** It uses the weaker `OAuthCallbackRunner<R>` proof, which only `sendOAuthCallback` accepts and which signs no identity.
  - Its prover, `withOAuthCallbackRunner(state, …)`, routes ONLY to the runner a server-signed `state` is bound to, and re-verifies that runner's owner and presence. There is no "any runner" fallback.
  - The `state` is minted by the proxy with `mintOAuthCallbackState(actor, runner, RunnerFor proof)` when it forwards the owner's `POST /api/mcp/oauth/start`.
  - The server renders the callback page itself.
- **Runner responses are neutralized by the proxy** unless their content type is a passive one (JSON, text, media, PDF): HTML / JS / XML become `text/plain` + `attachment` + `CSP: sandbox`; SVG keeps its type but is sandboxed.
- **Guards:** `scripts/fitness/check-runner-request-sinks.ts` (in `bun run lint`) fails on a raw `.request(` / `.dispatch(` / `.listSessions(` outside `services/runner-access/` and `services/grpc/`, on `sendDelegated` outside `middleware/proxy.ts`, and on `createRunnerAccess` (test-only DI) outside `services/runner-access/`. `bun run lint:proofs` and `bun run typecheck:proofs` (`type-tests/runner-isolation.ts`) guard forging, minting outside the prover, and proof / name escapes.
- **Do NOT** add a sink, widen the OAuth proof, or re-derive ownership or scope at a call site.

## Project ↔ runner binding (`project-runner-binding`)

- **The rule itself is in the root file:** one runner per project (`project_runner_settings.dedicated_runner_id`), `project-runner-offline` when it is offline, `runner-not-chosen` when it was removed (nobody serves the project until its owner chooses) or when a user has several runners and chose no default. Never a fallback, never a guess.
- **The default runner** (`user_profiles.general_runner_id`, `defaultRunnerOf`) does the projectless work (scratch, browse, add-local-project), is given to each new project (`giveDefaultRunner`), and serves a collaborator's own work in a project shared with them. The first runner linked is the default and stays it when others follow (`keepOnlyRunnerAsDefault`).
- **Choosing another default** (`setDefaultRunner`) gives it to the projects without a runner, or whose runner was removed, leaves the others where they are, and first stops the agents the old one may no longer run (`stopDefaultWorkElsewhere`).
- **Not authorization sources:** `runner_project_assignments` is a LOCATION record that runners write themselves. The `dedicated` role is from before (such a runner is the default only when chosen as such), and `project_runner_grants` is no longer read.
- **The rule lives in ONE place:** `services/runner-scope.ts` (`canRunnerAccessProject`, `canRunnerServeProjectless`). Never re-derive it at a call site. It is enforced in three layers:
  1. routing: `services/runner-resolver.ts`, `runner-manager.findRunnerForProject`;
  2. the runner → server data channel: `services/data-scope.ts` (next section);
  3. agent events: `services/grpc/events-handler.ts`. Every thread an event names, a browser session's included, must be one the runner may act on. A thread event has a type of `isRunnerThreadEventType`. A sandbox sends no desktop, device or clone event.
- **The user's side is the role**, never the existence of a `project_members` row, since a viewer has one too: `view` to read the project, `steer` to start a thread in it, decided by `decideProjectAccess` (`services/data-ownership.ts`, thread creation in `modules/threads`).
- **The project's GitHub token is its owner's credential:** only the owner's runners receive it (`resolveProjectGithubToken`). A collaborator of any role uses their own.
- **Scope writes go through the writers** in `runner-scope.ts` / `runner-manager.ts` (role, default runner, project runner, sandbox binding, runner deletion), which bump `runner_policy_version`. Never write `runners.role` or `project_runner_settings`, or delete a runner, any other way.
- **The caches are versioned:** every read syncs that version first (one query shared by the reads within a second, `versionSyncWindowMs`), so a revocation applies at once on the instance that made it and within that second on every other instance.

## The data channel (`data:*`)

- **Every operation is declared once** in `@funny/shared/runner-data-operations`, with its scope rule and whether a sandbox runner may send it. `DATA_SCOPE_RULES` and `SANDBOX_ONLY_TYPES` are derived from those entries.
- **What does not compile:** an operation without a rule, and a `list` operation without a response filter.
- **What is refused:** a type that is not a declared operation; and a request that does not match its entry's `input` schema, checked before the guards and the handler, answered `INVALID_ARGUMENT`.
- **GitHub secrets are refused to sandbox runners** (`touchesGithubSecret` in `services/data-scope.ts`).
- **No path from the data channel to an approval.** A member's browser session approves; an agent asks. This holds for `approveMerge` (factory), `spawnRequests.approve` and `secretRequests.approveDeletion`.

## Where a thread's work runs (`thread-context`)

- **A job or a watcher belongs to the runner that launched or last armed it** (`runner_id`, written by the server from the connection; `runnerOfWork` in `data-scope.ts`). No other runner lists, reads or changes it, so none takes a command of another machine for a killed one or wakes its agent there.
- **Do not use `threads.runner_id` for this:** it stays the thread's first runner.
- **Orphaned work:** when that runner may no longer serve the project, `services/orphaned-work.ts` ends the job as `orphaned` and cancels the wake. Nobody inherits them.
- **A sandbox thread's jobs and watchers** (`data:job_*`, `data:watcher_*`) are its sandbox runner's alone: `data-scope.ts` neither lists them to the owner's other runners nor lets them act on one (messages stay readable). `threads.runtime` is never written by a runner. The runtime refuses to start a sandbox thread's agent on any other machine (`agent-lifecycle.ts`).
- **`/api/jobs/:id/*` is routed by the stored job:** its runner, or its sandbox thread. A runner never uses the paths or pid of a job's row: `runtime/services/job-files.ts` (`localJob`) finds its files from the job's id and its pid from its own record.
- **A request made from a thread's view runs where that thread runs:** a sandbox thread on its own sandbox runner (never a fallback to the local runner), any other thread on its project's runner.
- **Server side, one place:** `services/runner-resolver.ts` takes the thread from a thread route (`/api/threads/:id`, `/api/git/:threadId`) or from the client's thread context (`?threadId=`, or the `X-Funny-Thread-Id` header that `middleware/proxy.ts` folds into the routing query). A context thread only steers requests about its own project (or no project).
- **Client side, one place:** API functions about the open thread's workspace (files, search, symbols, skills, raw-file URLs) use `requestInThread` / `urlInThread` / `threadContextHeaders` (`lib/api/_core.ts`; the open thread comes from `lib/thread-context-source.ts`). Host-only affordances (open in editor / directory) are gated by `canOpenOnHost(thread)`.
- **Terminals** carry `sandboxThreadId` on spawn (`services/socketio/terminal-targets.ts`).
- **Do NOT** pick a runner by project for thread-view data, or branch on `runtime === 'sandbox'` at a call site. Add a predicate or route through the thread context.

## GitHub access in sandbox threads (GitHub App)

- **A sandbox never receives the owner's PAT:** anything in a sandbox can be read by the agent, a steer sharee or a prompt injection.
- **Instead the server mints, per sandbox thread, an installation token** of the deployment's GitHub App: restricted to the thread's repository, valid for an hour, with permissions capped by the owner's own access (checked on the server with the owner's GitHub connection or PAT). The cap is in `services/github-app/` (`token-issuer.ts`, `sandbox-tokens.ts`).
- **Only the thread's own sandbox runner can ask** (`data:get_github_app_token`, declared `sandbox: 'only'`).
- **`@funny/core/github-app` is shared with the factory:** the App JWT, the token issuer, the in-workspace token writer, the pull request follow-up (`createPullRequestCi`). The writer's files and renewal times: [openwiki](../../openwiki/operations/deployment-and-auth.md), "GitHub access in sandbox threads".
- **One App per deployment:** its key mints tokens for every installed repository, so it cannot be shared. An admin connects it in Preferences > GitHub (the manifest flow, or an existing App by ID and private key, `githubApp.connectExisting`, checked with GitHub's `GET /app` as that App before it is stored), or sets `GITHUB_APP_ID` / `GITHUB_APP_PRIVATE_KEY`, which win. The key is stored encrypted in `instance_settings`. Install it on selected repositories only.
- **No App, not installed, or no owner access:** no token, and the thread shows a `sandbox:error` card (phase `github`).
- **A steer sharee can act on the repository through a sandbox agent** without the owner's approval (the share dialog says so). Protect important branches with GitHub rulesets.

### A user's own connection (`github-app-one-click-connect`)

- **ONE next step, decided by the server** (`services/github-app/connect.ts`): the `githubConnection` tRPC group answers it, and the settings page, the sandbox choice, the factory and the thread's card render it (`components/github-connect/`). Never derive it again in the client.
- **The return trip** lands on the client page `/github/callback`, which completes it in the user's session. A return is only good for the user who started it, once, within ten minutes (`trips.ts`, with PKCE). An installation's own `code` or `installation_id` is never used.
- **Tokens live encrypted in `github_connections`**, written only by `connections.ts`, and are renewed under a lease (`user-connection.ts`).
- **`accessCapToken` is the one place that picks the credential that caps a user:** the project's token for its owner, their connection, their PAT.
- **A connection's token never goes to a runner** (a renewal ends the copy it holds).
- **A repository the connection cannot see is `not-reachable`**, never "not installed" or "no access".
- **It needs the App's client ID and secret** (kept from the manifest, or `GITHUB_APP_CLIENT_ID` / `GITHUB_APP_CLIENT_SECRET`).

## Sandbox work backup

Details: [openwiki](../../openwiki/operations/deployment-and-auth.md), "Copies of a sandbox thread's work". Variants, and what the server takes from a sandbox with a desktop: `packages/sandbox/CLAUDE.md`.

- **The copy:** the sandbox's runner pushes one commit to the hidden ref `refs/funny/backup/<threadId>` (`runtime/services/sandbox-backup-git.ts`, `sandbox-backup.ts`) at each turn's end, every 5 minutes while the agent runs or waits, and before the idle sweeper stops the machine.
- **Private repositories only.** The runner asks GitHub before each copy, since anyone who can read the repository can fetch the ref. A member may allow a public one per project (`project_sandbox_settings.public_backup`, off).
- **Recovery:** when the machine is gone (`lost` / `failed`), the owner's next message opens a new one with the copy (`middleware/sandbox-recovery.ts` → the launcher's `recover`).
- **A copy that exists and cannot be restored fails the setup.** Never start an agent, whose work would replace the copy, after a failed restore.
- **Cleanup:** copies are deleted 30 days after their thread (`services/thread-sandboxes/sandbox-backup-cleanup.ts`), only from this server's own record of the deletion.

## Project secrets (`project-secrets`)

The runner's half (delivery at agent start, the environment's layer order, command logs, redaction) is in `packages/runtime/CLAUDE.md`.

- **Two scopes:** shared (`scope = 'project'`, changed with `manage`) or personal (`scope = 'user'`, changed with `steer`, only its owner sees it). A personal one takes the place of the shared one of the same name.
- **Values never reach a browser.** They are encrypted with the keyring in `project_secrets.ciphertext`; the `projectSecrets` tRPC group (`trpc/ports/project-secrets.ts`) lists names and settings only.
- **One reader of values:** `resolveThreadSecrets` in `services/project-secrets.ts`, behind `data:get_project_secrets` (declared with `scope: 'refs'`).
  - It answers the THREAD OWNER's runner in the project scope, or the thread's own sandbox runner.
  - Only while the thread owner holds `steer` on the project, checked on each call: owning an old thread is not enough.
  - It uses the thread owner's personal secrets, so a steer sharee's follow-up, an automation and a factory run get what the owner's own message would.
  - A sandbox runner gets only the secrets with `allow_in_sandbox`, decided after the personal override.
  - A value that cannot be decrypted fails the whole call, and the agent does not start.
- **Names:** `validateSecretName` in `@funny/shared/project-secrets` refuses names that change how a process starts (`PATH`, `NODE_OPTIONS`, `LD_*`, …) and the ones funny, git or the agent provider use (`GH_TOKEN`, `ANTHROPIC_*`, `FUNNY_*`, the provider keys). It runs on write and again on delivery. Add a name there, never at a call site.
- **A shared secret is readable** by every member with `steer`, and by a steer sharee through the agent. The settings screen and the share dialog say so.
- **Secret requests (`agent-secret-requests`):** the agent sees names, never a value: a `[PROJECT SECRETS]` block of the system prompt (names and one-line descriptions) and the `funny_list_secrets` tool (the project secrets the thread receives and its live secret files).
  - `funny_request_secret` asks the thread owner on a private card (`SecretRequestCard`, `secretRequests` tRPC group, `services/secret-requests/`). The answer becomes a project secret (`delivery: secret`, which the tool steers a reusable credential to) or a 24-hour file under `$FUNNY_SECRET_FILES_DIR` (`file`, which belongs to its thread only). The agent learns only the outcome.
  - `funny_delete_secret` asks the owner on the same card (`services/agent-secret-deletion.ts`). Only their browser session deletes it (`secretRequests.approveDeletion`). It is never offered to a sandbox, read-only, factory, automation or steer-shared thread.

## MCP sign-ins (`mcp-sign-in-for-every-agent`)

Details: [openwiki](../../openwiki/architecture/agent-execution.md).

- **The server stores the sign-in** (`services/mcp-connections/`, `mcp_connections`, per member, project and server name) and decides which runner renews it (a lease). The runner calls the token endpoint and serves the agents through a loopback relay (`runtime/services/mcp-relay/`, `/mcp-remote/<connectionId>`), which adds the token.
- **Never** give an agent the token as a header, write it to a configuration file or a log, keep it on the runner, or send it to another address than the one signed in to.
- **The relay never answers `401`.**
- **The four `data:*_mcp_*` operations refuse sandbox runners and read-only threads.**

## Tools an agent uses as its owner

Every decision is the server's, from the stored rows. Details: [openwiki](../../openwiki/architecture/agent-execution.md).

- **`funny_send_to_thread`** (`services/thread-messages/`, openspec `thread-to-thread-messages`):
  - Owner-only: another user's thread, shared or not, is not found. Never to itself or an archived, read-only or external thread.
  - Limits: the owner's (`user_profiles.thread_message_limits`, Preferences > General), read at each message. By default 10 messages deep in a chain, 5 held per receiver, 20 per sender per hour, 20,000 characters.
  - A message is **held** until the owner sends or discards it from the receiving thread, unless the owner turned on direct messages for that thread or the two threads are a `funny_spawn_thread` parent and child (`isSpawnPair`, both directions). A sandbox sender is always held, and so is a parent's message to a child on a runner its own runner does not reach. Held threads: `threadMessages.listHeldThreads`.
  - Delivery: a follow-up signed as the owner on the receiver's own runner (`postThreadFollowUp`, never another runner), saved with `author = thread:<id>`, prefixed for the agent as another agent's request, queued while the agent runs unless its mode says otherwise. It is never a shell escape, a slash command or an answer to a pending question.
  - Modes (openspec `thread-message-steer`): `queue` (default), `steer`, `interrupt`. The last two only for an `isSpawnPair`, never by the direct messages setting. A message the owner releases is always `queue`. What the mode does is the runner's (`runtime/services/thread-service/thread-message-plan.ts`): it never answers a question or plan, never cuts a Claude turn at `xhigh` / `max`, and queues what it cannot steer.
  - The sender is told the real outcome, waited for at most 8 s (`deliverAndConfirm`). Never report a message as read when it is queued or not confirmed.
  - Only the server attributes a message to a thread: the browser route refuses a `threadMessage` field. Do not add another way to send a follow-up as another thread.
- **`funny_spawn_thread` for a project another of the owner's runners serves** starts nothing until the owner approves it on a card (`services/spawn-requests/`, openspec `spawn-thread-on-another-runner`). The approval replaces only the check of the asking runner's scope; every other check runs again.
- **The model an agent names in `funny_spawn_thread`** is the key of an entry its owner offers: provider, model and thinking level (`user_profiles.agent_thread_models`, Preferences > Models; `chosenThreadModel`, `@funny/shared/contracts/agent-thread-models`), by default the newest of each Claude family. The runner lists them with the owner's notes in the tool; the server looks up the ones it starts, and an approved one again at the approval. A sandbox takes only a Claude entry. No model named: the project's default.
- **An orchestrator is woken with what happened to the threads it started** (`services/thread-crews/`, openspec `orchestrator-crew-wake`): one grouped follow-up when one ends, fails, is stopped or waits for a person, never mid-turn nor after its owner stopped it, at most `MAX_CREW_WAKES` (50) in a row without its owner's message. `crew-store.ts` is the only writer of `thread_crews`. Every path that starts a child calls `noteCrewChild`. The text has thread links and states only, never a title or a child's words. A wake of the server's own is sent with `services/server-wakes.ts` (claim, deliver, put back), which the factory's run wake uses too.
- **Issue tools** (`funny_issue_list` / `_read` / `_create` / `_comment` / `_update`; `services/agent-issues/`, openspec `project-orchestrator-tools`):
  - Every call is decided from the stored thread with the factory tools' `ownerToolAccess`: never a sandbox, read-only, scratch or factory thread; no write from a steer-shared thread.
  - They act on the project's own repository through the factory host's `IssueTracker`, with the GitHub App token capped by the owner.
  - Only the text of accounts with write access reaches the agent, between nonce markers. A member's or collaborator's permission is asked of GitHub: `author_association` does not say it.
  - Refused: the ready, on-hold and lane labels of every factory of the project, and closing an issue whose run has not ended (the `funny_factory_*` tools do those).
  - Writes carry funny's marker line, one `agent.issue_*` activity each, and are bounded per thread and hour.
  - An orchestrator thread is offered them (`funny_issue_` prefix). Do not give an agent another path to GitHub issues.
- **`funny_thread_set_stage`** (`services/agent-thread-stage.ts`, `data:set_thread_stage`, never from a sandbox): the owner comes from the sending thread's row; another user's thread or a missing id is not found; the sender must pass `ownerToolAccess` as a write; an archived, read-only or external thread and the `archived` stage are refused; a `done` never deletes an unmerged branch. The move goes through the board's writer (`ThreadsPort.setStage`: stage, stage history, `thread:stage-changed`). Never write a thread's stage directly from an agent path.
- **`funny_remove_queued_message`** (`services/agent-thread-queue.ts`, `data:remove_queued_message`, never from a sandbox) takes a message out of a thread's queue, which `funny_read_thread` lists.
- **Which thread an agent's tool may change** is decided once, for the stage and queue tools, in `services/agent-thread-target.ts`. Use it for a new tool that changes another thread.
- **`funny_settings_get`** (`services/agent-settings/`, `data:get_settings`, never from a sandbox; refused like an owner tool's write, so also from a thread line shared for steering) is read only. Its answer is parsed through the allowlist `agentSettingsSchema` (`@funny/shared/contracts/agent-settings`): a credential is only configured or not. Add a setting there by name; never return a row, a value, an account label or an email.

## Artifacts (forms) (`form-artifacts`)

- **One table for every type.** Add an artifact type to `ARTIFACT_TYPES` with its content schema; do not add a second table per type. The first type is `form`: a `to-questionnaire` Markdown file parsed without a model (`@funny/shared/contracts/questionnaire-markdown`).
- **An artifact is its owner's only** (`services/artifacts/`, the `artifacts` tRPC group).
- **A link is per respondent**, stored as a hash, shown once, revocable. The respondent has no account: `/f/<token>` and `/api/public/forms/:token` are mounted before the session middleware.
- **An agent makes one with the `funny-artifact` command** (`$FUNNY_ARTIFACT`, `runtime/services/agent-artifact-command.ts`, skill `skills/to-form/`), never an MCP tool. The server acts as the thread's owner and refuses read-only and sandbox threads (`artifactAgentRefusal`); `canUseArtifactCommand` in the runner's `thread-context.ts` keeps the token out of their environment.

## The automatic model (`auto-model-routing`)

A thread set to `funny-auto` (`AUTO_MODEL`) gets a real provider and model per turn from `services/model-router/` (the runner asks with `data:route_model`, which carries what its judge, the user's utility model, said of the message: `runtime/services/agent-startup/auto-model-judge.ts`). Guide: [docs/guides/auto-model.md](../../docs/guides/auto-model.md).

- **The engine is the local classifier, asked only without a verdict.** It runs in a child process (`worker.ts`, built as its own file): never import it, or its native packages, into the server.
- **funny ships no binary or model of it**, and its packages are not dependencies of the server. Without them a turn keeps its level, or gets the strongest one.
- **It never fails a turn and never moves a thread down.** The judge says the level; the owner's `autoModelLevels` say the model.
- **It answers only a provider the runner sent** (`modelOfLevel`): those are the ones that hold the thread's limits.
- **`turn-log.ts` is the only writer of `auto_model_turns`** (one row per routed turn, `running` to an end state). Never store a prompt there. Raise `RUBRIC_VERSION` or `CLASSIFIER_VERSION` when what judges changes: the record is training data.
- **`funny-auto` is not in `MODEL_REGISTRY`.** Keep it out, so automations and factory steps refuse it.

## Automations

Flow and tables: [openwiki](../../openwiki/architecture/pipelines-and-automation.md).

- **A run is a read-only thread on the automation OWNER's runner**, started by `services/automation-scheduler.ts` through `startThreadOnRunner` (`runner-thread-launcher.ts`), which delegates to the `modules/threads` creation use case: the same code as `POST /api/threads`. Runs complete in `automation-runs.ts` from the persisted terminal thread status.
- **One run per occurrence:** each scheduled occurrence is taken with a compare-and-set on `next_run_at` before its run starts (`claimOccurrence`, `services/schedules.ts`), so several server processes start one run.
- **A scheduled tick is skipped** while the previous run is still `running` (for under `STALE_RUN_MS`, a day). Manual runs are not.
- **A tick whose job was made from another pattern than the stored `schedule`** (edited in another process) starts no run and replaces its own job, without writing `next_run_at` (`replaceStaleJob`).
- **Checks (`repo-automations`):** a command the owner's runner runs first (`automation-check-run.ts`; runtime `automation-checks.ts`), whose new output lines start the agent. With nothing new the run's thread is deleted.
- **Every run works in its own workspace** (`automation-workspace.ts`, openspec `automation-workspace`), never the member's checkout: a new worktree of the remote's default branch (`fromDefaultBranch`), made with the agent held while the check runs in it, and removed when the run ends (`automation_runs.workspace_cleared_at`, retried by the hourly sweep).
- **`runs_in` names the place, and a run never moves to the other.** `sandbox` makes a thread in the owner's own sandbox for the project (`sandboxServerLauncher`, always read-only, last in line for a machine), asked for again at each run (`automation-sandbox.ts`). Its machine is destroyed at the end (`retireThreadSandbox`); a later message opens a new one.
- **With `issues` set, the agent only proposes issues** in a validated answer and the server opens them (`automation-issues.ts`): at most one per finding, and none while the run's thread is shared for steering.
- **A failed run stores its cause** (`failure_cause`, required by `endRun`), from which the client's one `RunRecoveryCard` picks what to offer. Running it again or opening its issues again is decided in `automation-recovery.ts`.
- **Repository automations** (`.funny/automations/*.yaml` of the default branch, `services/repo-automations/`): one member at a time has one on, and a changed check waits for that member's approval. The repository is always the project OWNER's, read with the owner's access, never one resolved from a member's checkout.
- **Only a member sets a check or its issues**, never an agent's tool.

## Workflow runs (`durable-workflow-runs`)

`services/workflow-runs/`: the workflow runs of ordinary threads (`>> name`), stored and driven by the server.

- **A second host of the `@funny/pipelines` engine** beside the factory, which it never imports. Shared: `workflow-engine/` (journal, leases) and `thread-waits/`.
- **Writers:** `run-store.ts` and `approval-store.ts` are the only writers of `workflow_runs` and `workflow_run_approvals`, by compare-and-set. `run-driver.ts` holds a run by a lease and takes over those a stopped server left.
- **A step stores the identity of its side effect before starting it** (the thread id of an agent step, the key of a runner step), so a restart never repeats one. Keep that order in a new kind of step.
- **A run starts only from a definition whose digest the member was shown**, belongs to who started it (404 for anyone else), and runs commands only on the owner's runner (`POST /api/threads/:id/workflow-steps`).
- **The runner has no workflow executor** but the post-commit pipeline.

## Browser API, contracts and the public REST API

Read `packages/api/CLAUDE.md` before adding or changing a browser-facing route, a contract in `@funny/shared/contracts/*`, a tRPC port in `trpc/ports/`, or anything in `public-api/` (`/api/v1`, personal API tokens). Their rules are there, not here.

## Logging & Telemetry

**Always send logs to Abbacchio**, with the utilities below.

- **Logs:** `log` from `lib/logger.ts`, always with a `namespace` field. Never bare `console.log` / `console.error`. New log messages are constant, with their values as fields.
- **Metrics / traces:** `metric()`, `startSpan()` and related helpers from `lib/telemetry.ts`. A new service or route handler adds its spans and metrics (request duration, error counts).
- **Trace links are automatic inside a request.** `middleware/tracing.ts` continues the browser's `traceparent` and runs the handlers inside its span (`@funny/shared/lib/trace-context`): logs and `startSpan()` join it, and `GrpcRunnerRequestAdapter` sends it to the runner. Work that is not part of a request (sweeps, timers) wraps itself in `runWithTrace(span, …)`.
- **`process.event_loop.lag`** (gauge, ms; `@funny/shared/lib/event-loop-lag`) has one point per block of the event loop of 100 ms or more. None during a slow spell means the process was free and the time went to what it waited for.
- **`process.event_loop.sync_call`** (gauge, ms, attribute `operation`; `@funny/shared/lib/slow-sync-call`) names a synchronous call of 100 ms or more: a SQLite statement, transaction or commit, a WAL checkpoint. Nested calls each have a point, so do not add them up. Wrap other synchronous work that can be slow in `timeSyncCall`, with a name that carries no data.
- **Lint** (`abbacchio/*`, `tools/oxlint/abbacchio`): a unit on every metric, no ids in its attributes, spans ended, the caught error in the log.
