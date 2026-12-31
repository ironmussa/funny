# Deployment, authentication, and trust boundaries

For Railway service configuration, persistent runner storage, and installing npm tools without root, see [Railway deployment and runner tools](railway.md).

## Local vs. team mode

funny has two deployment shapes (see [README.md](../../README.md) "Usage" and [INSTALL.md](../../INSTALL.md)):

- **Local mode (default)** — everything runs on one machine: UI, database, git operations, browser sessions, and agent processes. `bunx @ironmussa/funny@latest` or `funny`.
- **Team mode** — a central server (`packages/server`, started as `funny-server`) manages users/projects/memberships and coordinates runners; each team member runs `funny --team <url>`, which starts a runner-only process that connects back over a device-link code (approved from **Settings > Runners** on the central server) or a shared secret/token.

```text
Team member A                    Team member B
┌──────────────────┐            ┌──────────────────┐
│ funny --team URL │            │ funny --team URL │
│  local git        │            │  local git        │
│  local agents      │            │  local agents      │
└────────┬─────────┘            └────────┬─────────┘
         └────────►  Central   ◄─────────┘
                    Server (users, projects, teams)
```

Each member's git operations and agent providers run **on their own machine** — the central server only coordinates; it never touches a team member's filesystem directly (that's what `packages/runtime`, running as the runner, is for).

## Project path policy

Local deployments accept repositories outside the process's home directory,
including mounted Windows drives and external disks. Git repository checks,
traversal guards, and system-directory checks (including symlink targets) still
apply to creation and path changes.

`FUNNY_PROJECT_PATH_POLICY` selects the filesystem policy for the process:

- `local`: allow project locations outside `$HOME` without a per-folder allowlist.
- `restricted`: require `$HOME` or an additional root in the comma-separated
  `FUNNY_PROJECT_ROOT` setting. Use this for shared deployments.

Without an explicit policy, only loopback deployments default to `local`.
An existing `FUNNY_PROJECT_ROOT`, a non-loopback `HOST`, a remote
`TEAM_SERVER_URL`, or a non-local `AUTH_MODE` selects `restricted`; unknown policy values also remain restricted. A shared
server behind a loopback proxy or tunnel must explicitly select `restricted`.
A personal installation exposed on the LAN can explicitly select `local`.
Configure the policy on both the server and its filesystem-owning runner;
clients cannot select it in a request. This policy does not sandbox agent
processes or replace project authorization.

## Authentication and the admin bootstrap

The app always uses [Better Auth](https://www.better-auth.com/) with cookie-based sessions (`packages/runtime/src/lib/auth.ts`, initialized by the server at startup).

There is no static default password. Confirmed in `packages/server/src/index.ts` (around the `PORT`/`HOST` setup) and matching [README.md](../../README.md) / [INSTALL.md](../../INSTALL.md):

- On first startup, funny still creates a `admin` user, but the password is **auto-generated per install** and written to `~/.funny/admin-password.txt` (file mode `0600`) — not the static string `admin`.
- The code comment explains why (labeled "Security CR-7"): the auto-generated credentials file is written _after_ the server starts listening, so if the server bound to all interfaces by default, there would be a window where a guessable stock `admin`/`admin` password would be reachable from the LAN/internet. The server now defaults to binding `127.0.0.1` (`resolveHost()` in `packages/server/src/lib/host-default.ts`); operators who want remote exposure must set `HOST=0.0.0.0` explicitly.
- Operators can pick the initial password themselves by setting `ADMIN_PASSWORD` before first startup; it's validated by `packages/server/src/lib/password-policy.ts` (at least 10 characters, with uppercase, lowercase, and numeric characters).

**Takeaway:** don't assume `admin`/`admin` works out of the box — check `~/.funny/admin-password.txt` (or your `ADMIN_PASSWORD` env var) after first startup.

Other auth facts that are still accurate:

- Sessions expire after 7 days.
- The Better Auth secret is auto-generated and stored at `~/.funny/auth-secret`.
- Each user only sees their own projects, threads, and automations; WebSocket events are filtered per user.
- SQLite is the default database (`~/.funny/data.db`); PostgreSQL is optional via `DATABASE_URL`.

Auth code map:

- `packages/runtime/src/lib/auth.ts` — the Better Auth instance.
- `packages/server/src/middleware/auth.ts` — validates sessions, sets user context.
- `packages/runtime/src/middleware/auth.ts` — validates `X-Runner-Auth` and the forwarded-identity HMAC with this runner's own per-runner key (`lib/runner-keys.ts`). It falls back to server session validation, which accepts only the runner's owner.
- `packages/client/src/stores/auth-store.ts`, `packages/client/src/lib/auth-client.ts` — client-side session state and Better Auth client (username + admin plugins).

## Per-user git identity

Each user configures their own git identity and GitHub credentials from **Settings > Profile**:

- **Git Name / Email** — used as `--author` on commits and merges.
- **GitHub Personal Access Token** — used as `GH_TOKEN` for push and PR operations.

Tokens are encrypted at rest with **AES-256-GCM**; the encryption key auto-generates on first use at `~/.funny/encryption.key` (mode `0600`). If that file is deleted, previously saved GitHub tokens become unrecoverable — back it up if you rely on it.

## GitHub access in sandbox threads — the GitHub App

Sandbox threads run on throwaway machines whose agent can read anything the
sandbox holds, so the owner's PAT never goes there (the data channel refuses it
to sandbox runners). Each funny deployment has its own **GitHub App**; for every
sandbox thread the server mints an installation token restricted to that
thread's repository, valid for one hour, with permissions capped by the owner's
own access to the repository (read with the owner's GitHub connection or PAT, server-side only). The
sandbox runner writes it where `gh` reads it and points git at
`gh auth git-credential`, so `git`, `gh` and any mix of them work unchanged; it
renews the token 5 minutes before it expires.

What the code shares, and the exact times:

- **Shared module:** the App JWT, the repository-scoped installation token issuer, the in-workspace token writer and the pull request follow-up (`createPullRequestCi` over `createRepoGithub`: CI state, mark ready, auto-merge / merge when clean, comment, branch deletion, with a caller-supplied repository token) are in `@funny/core/github-app`, shared with the issue factory. The server adds the owner-access cap in `packages/server/src/services/github-app/` (`token-issuer.ts`, `sandbox-tokens.ts`).
- **The writer:** `packages/runtime/src/services/sandbox-github-auth.ts` feeds it. It writes the token to gh's `hosts.yml`, points git at `gh auth git-credential`, and renews the token 5 minutes before it expires, which is inside the server's 10-minute reuse margin (`GITHUB_APP_TOKEN_RENEW_BEFORE_EXPIRY_MS` and `GITHUB_APP_TOKEN_REUSE_MARGIN_MS` in `@funny/shared/github-app-token`).
- **Outside a sandbox:** the writer also takes a caller-chosen gh config directory and git config file, so a worktree run can leave the user's own gh login and git credentials alone.
- **Who may ask:** only the thread's own sandbox runner (`data:get_github_app_token`, declared `sandbox: 'only'` in the data operation catalog, from which `SANDBOX_ONLY_TYPES` is derived).

Setup, once per deployment:

1. **Preferences > GitHub** (admin) → choose an organization or the personal
   account → _Connect GitHub_. GitHub shows a pre-filled App with the
   permissions below; confirm it. The private key and client secret are stored
   encrypted; nobody copies them. Started from a project, funny proposes the
   account that owns its repository.
2. GitHub asks which repositories to install it on → **Only select repositories**
   → _Install & Authorize_. You come back to the page you started from, with the
   App installed and your own account connected.

#### A user's own connection

Each user connects their own account through the App (openspec
`github-app-one-click-connect`), so nobody needs a personal access token for
sandboxes, the factory or the issue tools. _Connect GitHub_ is offered in
Preferences > GitHub, where a project's sandbox and factory are chosen, and
on the thread card that says GitHub is not available. The server decides the one
next step (`githubConnection.status`): create the App, ask an admin, authorize,
choose repositories, wait for an organization owner, or nothing.

- **The trip.** GitHub returns to the page `/github/callback`, which completes it
  in the user's session. A return works only for the user who started it, once,
  within ten minutes, with PKCE. What GitHub adds after an installation (its own
  `code`, `installation_id`) is not used: funny starts its own authorization,
  which GitHub answers at once.
- **The tokens** are encrypted in `github_connections`. An access token lasts 8
  hours and is renewed on use for about 6 months, by one process at a time.
- **What it decides.** The cap on an App token is read with the project's token
  (for the project's owner), else the user's connection, else their PAT. A
  repository the connection cannot see answers `not-reachable`, whether the App
  is not installed there, the user has no access, or it does not exist.
- **It never reaches a runner.** Threads outside a sandbox keep using the
  machine's own `git` / `gh` login or a PAT.
- **It ends** when the user disconnects or revokes the App on GitHub, when their
  account is removed, and when an admin replaces or disconnects the App.

An App connected before this, or by its ID and key, has no client secret: users
keep their PAT until an admin adds it in Preferences > GitHub, whose account card
asks for the secret alone (GitHub: Credentials > New secret), and adds
`<server>/github/callback` as a Redirect URI in the App's settings on GitHub.

An App that already exists (created by hand, or by another funny, e.g. one
already installed on the organization you need) is connected from the same
screen: _Use an existing App_, then its **App ID** and a **private key**
generated in the App's settings (paste the `.pem` or pick the file). The server
asks GitHub as that App (`GET /app`) before storing anything: a key of another
App or a wrong ID is refused, and the slug and owner come from GitHub. The key
is stored encrypted like a created App's.

Alternatively create the App by hand on GitHub (**Settings > Developer settings >
GitHub Apps > New GitHub App**, webhook unchecked, installable only on your account)
and set `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` (PEM; one-line `\n` escapes
accepted) on the server; they take precedence. Add `GITHUB_APP_CLIENT_ID` and
`GITHUB_APP_CLIENT_SECRET` for users to connect their own account.

The App needs exactly these **repository permissions** (`APP_PERMISSIONS` in
`packages/server/src/services/github-app/token-issuer.ts`); every other
repository permission stays at **No access**, with no organization, account or
enterprise permissions and no events to subscribe to:

| Permission      | Access         | Used for                                                                                                              |
| --------------- | -------------- | --------------------------------------------------------------------------------------------------------------------- |
| Contents        | Read and write | cloning, pushing a thread's branch, deleting it after a factory merge                                                 |
| Pull requests   | Read and write | opening pull requests, marking them ready, enabling auto-merge or merging                                             |
| Issues          | Read and write | the issue factory: reading labelled issues, claiming them, labels and comments                                        |
| Workflows       | Read and write | pushing changes under `.github/workflows/` (every write token asks for it)                                            |
| Actions         | Read and write | reading the end of a failed job's log (given to the fix step); writing only to re-run the jobs a GitHub limit blocked |
| Checks          | Read and write | reading a pull request's check runs; writing only the factory's `funny/regression-proof` check                        |
| Commit statuses | Read and write | reading a pull request's commit statuses; writing only the factory's `funny/review` status                            |
| Metadata        | Read-only      | (mandatory)                                                                                                           |

A token is never given all of them: a sandbox token is capped by the owner's own
access and keeps `actions: read`, `checks: read` and `statuses: read`, so an agent
cannot re-run CI, write the regression-proof check or the review status; only the
server's own tokens have `actions: write` (`ACTIONS_RERUN_PERMISSIONS`, to re-run
the failed jobs of a factory run whose checks a GitHub limit kept from running:
Actions budget, artifact storage, billing), `checks: write` or `statuses: write`
(each with `metadata: read` and nothing else). An App created before the factory
used them lacks `actions: write`, `checks: write` or `statuses: write`: add them
in the App's settings (the manifest applies only when an App is created), and have
every installation accept the new permissions (GitHub asks each installation's admin);
Preferences > GitHub lists the installations that have not. Without an App, or
when it is not installed on the thread's repository, sandboxes get no GitHub
access and the thread shows why. A steer sharee can act on the repository
through the agent without the owner's approval; protect important branches with
GitHub rulesets. Code: `packages/server/src/services/github-app/`,
`packages/server/src/routes/github-app-settings.ts`,
`packages/runtime/src/services/sandbox-github-auth.ts`.

## Sandbox variants

A sandbox is one of the kinds of machine in `@funny/shared/sandbox-variant` (openspec `sandbox-variants`, `sandbox-desktop-variants`): `base`, a Linux box with the runner; `desktop`, the same box with a virtual display; `android`, which also runs Android; or `windows`, Windows Server 2025 with its desktop. Each user picks it per project in **Project settings > Sandbox type**; it shows only when the connection's provider has more than one. Today only InstaBox has `android`: its own `android` machine (Android 14 in a container, x86_64 apps only, no Google Play services, 8 GB or larger), and its own `windows` one (8 GB or larger).

- **Providers** declare the variants and the memory each needs (`capabilities().variants`); the provider's own template id stays in its adapter.
- **`desktop` needs no image of the provider.** Its installer (`packages/sandbox/src/desktop-install-script.ts`) runs before the runner's, as a command of its own: Xvfb at 1280x800, a session bus, a window manager, fonts and the GStreamer packages of the live view. Accessibility is turned on for the whole session before any program opens, so Electron and Chromium apps show their contents to `agent-desktop`. The runner starts only once the display answers; without it the sandbox fails and its error names the display. InstaBox and Railway offer it.
- **`windows`** has its own install and start commands (`windows-install-script.ts`, chosen by `runnerCommandsFor` in `runner-commands.ts`). InstaBox runs them in Git Bash, in a session without a desktop, so the runner starts as a scheduled task of the signed-in user (`funny-runner`, at sign-in too, which is how it comes back after a stop). Its files are in `C:/funny` (the checkout) and `C:/funny-sandbox` (start scripts, env file, `runner.log`). The project's POSIX path is a folder of drive `C:` mounted in Git Bash, so git, the shell and the file tools agree. Defender ignores funny's own folder and Bun only while the installer runs: a project's own `bun install` is slower than on Linux.
- **What `windows` leaves out:** live video (the Desktop panel shows the capture after each action) and read-only threads, whose limits need Linux. The agent of a read-only thread does not start there and the thread says why; the factory cannot use a sandbox while the project's variant is `windows`, nor the reverse.
- **The Desktop panel** of a sandbox thread shows that sandbox's screen, always whole, or says it is not available; never the user's own desktop. Watching does not keep a machine on: no `/api/desktop/*` request wakes a stopped sandbox. A sharee does not see it.
- **Templates** are kept per variant and server build. The server records the ones it builds (`sandbox_templates`, `services/thread-sandboxes/template-ledger.ts`) and, once the current one is ready, deletes only its own of other builds: another funny server may use the same provider account. The prewarmer builds `android` only on a connection a project uses with it. Where they are stored, what they hold and how they are made, and how they differ from the image the remote tests use: [sandbox-images.md](../../docs/guides/sandbox-images.md).
- **The thread keeps its variant** (`thread_sandboxes.variant`): a retry or a recovery makes the same kind of machine, whatever the project uses by then.
- **Tools:** the server names the variant to the sandbox's runner (`FUNNY_SANDBOX_VARIANT`). In an `android` sandbox `canUseDevice` offers `funny_device` for that machine's Android, without `device_start` / `device_stop`; the first call waits for it to boot (`runtime/services/device-automation/sandbox-android.ts`). The Device panel does not show it: it lists the devices of the user's own runner.

## Copies of a sandbox thread's work

A sandbox's disk is the only place its uncommitted work exists, and a provider can lose it. The sandbox's runner therefore keeps a copy in the thread's repository, at `refs/funny/backup/<threadId>`: not a branch, and GitHub Actions does not run for it.

- **What it holds:** the working tree (uncommitted and untracked files), the index, and every local branch with its commits. Not the files git ignores (`.env`), untracked files over 5 MB, build folders (the exclusions of rewind checkpoints), nor stashes. Anyone who can read the repository can fetch it by its name.
- **Private repositories only.** Before each copy the runner asks GitHub whether the repository is private. On a public one, or when it cannot tell, it copies nothing and the thread shows the failure card. A member may choose otherwise per project (**Project settings > Copy work to a public repository**, `project_sandbox_settings.public_backup`, off by default); the choice reaches the sandbox's runner in its environment (`FUNNY_SANDBOX_PUBLIC_BACKUP`), so it applies to new sandboxes.
- **When:** at the end of each turn, every 5 minutes while the agent runs or waits, and before an idle machine is stopped (`POST /api/threads/:id/sandbox/backup`, best effort). Unchanged work is not sent again. The copy replaces the previous one.
- **When it fails** (no GitHub App, read-only access, a public repository, GitHub's push protection), the thread shows a `sandbox:error` card with phase `backup`, once until a copy works again.
- **Recovery:** the owner's next message to a thread whose sandbox is `lost` or `failed` provisions a new one, restores the copy before `postCreate`, and starts a new agent session with the conversation rebuilt (`contextRecoveryReason: 'sandbox-lost'`). A `sandbox:recovered` card says from when the files are, or that there was no copy. A `running` machine that vanished is noticed when its runner does not answer (`noticeLoss`). A steer sharee gets 409: a new machine runs on the owner's provider account. Follow-ups the server sends itself (factory steps, messages between threads) do not recover a lost sandbox.
- **Cleanup:** deleting a thread records its repository in the `sandbox.destroy` activity; a daily pass deletes the copy 30 days later and retries for a week. If the owner clears that activity first, the ref stays.
- **Versions:** the runner in a sandbox is the build `FUNNY_BUILD_COMMIT` names. One from before this feature makes no copies and refuses a restore, so set it to a commit that has it together with the server deploy.

## Project secrets

A project can keep named secret values (API keys, a database URL) on the server
and have its agents start with them as environment variables. They are managed in
**Settings > project > Secrets**.

- **Shared** secrets belong to the project; only a project admin changes them.
  **Mine** are personal: only your own threads get them, and one with the name of
  a shared secret takes its place.
- A value is stored encrypted with the server keyring and is never shown again;
  to change it, replace it. The keyring must be backed up: without it the values
  cannot be read, and agents of the project refuse to start until the secret is
  saved again or deleted.
- **Who can read a shared secret:** every member who can start threads on the
  project, through their agent, and anyone a thread is shared with as an editor.
  Use a personal secret for a value only one person should hold.
- **Sandboxes** get a secret only when its switch is on, because whatever a sandbox
  receives is readable by its agent.
- Names that change how processes start (`PATH`, `NODE_OPTIONS`, `LD_*`) or that
  funny, git or the agent provider use (`GH_TOKEN`, `ANTHROPIC_*`, `FUNNY_*`) are
  refused.
- Values an agent prints are replaced with `[secret:NAME]` in what funny stores
  and shows. This is best effort: the model still sees them.
- Secrets reach agents only. The terminal panel and project startup commands do
  not receive them.
- **Upgrading:** deploy the server first, then the runners. A runner from before
  this feature starts agents without secrets.

Code: `packages/server/src/services/project-secrets.ts` (the only reader of
values), `packages/shared/src/project-secrets.ts` (name rules, redactor),
`packages/runtime/src/services/agent-startup/project-secrets.ts`. Design:
`openspec/changes/project-secrets/`.

## The list of active sandboxes

**Preferences > Sandboxes** lists the user's sandboxes that exist at a provider
(`sandboxes.list` over tRPC, `services/thread-sandboxes/sandbox-list.ts`): the ones
that are on, then the ones asleep. Failed and lost ones are left out. It reads this
server's rows, which the reconciler keeps true to the providers, and refreshes every
15 seconds while open. A row opens its thread.

## Trust boundaries — runners are not sandboxed

A runner pointed at a remote `TEAM_SERVER_URL` effectively grants that server shell execution in the runner's `$HOME` — git operations, pre-commit hooks, agent CLI spawning, PTY shells, and access to saved GitHub tokens / provider keys. Only connect runners to central servers you trust, and prefer running each runner under a dedicated OS user, VM, or container. Runner-side required configuration:

- `TEAM_SERVER_URL` — required on the runner to connect it to the server.
- `RUNNER_AUTH_SECRET` — the server's **root** secret (required on the server). Runners do not need it. Device-link enrollment and invite-token registration deliver a per-runner forwarding key, `K_r = HMAC(root, runnerId)`. The server signs forwarded identity, `X-Runner-Auth` and media URLs for runner `r` with `K_r`, so one runner cannot forge requests for another. Only operator-trusted runners should be given the root secret (see `packages/shared/src/auth/runner-keys.ts`).
- `DATABASE_URL` — optional PostgreSQL connection string on the server (default: SQLite).

See the "Machine B — Runner" section of [INSTALL.md](../../INSTALL.md) for the full walkthrough.

### Server → runner requests are proof-gated

Runner isolation is enforced where the server actually sends to a runner. Every
proxied HTTP request, thread creation/fork/delete cleanup, browser-session command,
terminal message and stop-sessions call goes through
`packages/server/src/services/runner-access/` with a `RunnerFor` proof that the
runner belongs to, and is in scope for, the identity signed into the request; the
authorized sink signs that identity itself (HMAC, fresh nonce) and drops any
identity header a caller supplied. The wire format the runtime verifies is
unchanged. Two deliberate exceptions stay explicit: steer-share delegation
(`sendDelegated`, allowed only from `middleware/proxy.ts`, signs the sharee with a
`steer` claim while the runner is certified for the thread owner) and the
unauthenticated MCP OAuth callback (`OAuthCallbackRunner` → `sendOAuthCallback`,
shared secret only, no identity), routed only to the runner its server-signed
`state` is bound to; the server renders the callback page itself. Stop-sessions signs
the project owner read from the DB and refuses a mismatching `userId`. See the
[development workflow](../workflows/development.md#runner-request-isolation-proof-checks)
for the lint, type-test and fitness checks that keep this closed.

## Desktop packaging

`packages/desktop/` (`@funny/desktop`) wraps funny in an Electron desktop shell and bundles a standalone server binary (`scripts/build-server-binary.ts`, invoked via `bun run build:desktop-server`, compiles `@funny/server` + client/protocol/defaults assets into `packages/desktop/resources/server/`), so offline/local mode runs the server as a child process (`packages/desktop/src/process-manager.ts`) without requiring a separately-installed Bun runtime. In remote mode, the desktop app connects to a configured `serverUrl` and can still spawn a local runner wired to the embedded browser's loopback CDP relay (`packages/desktop/src/relay/cdp-relay.ts`, `FUNNY_DESKTOP_RELAY` scrubbed from agent/terminal child processes). Build installers with `bun run --filter @funny/desktop dist` (or `pack` for an unpacked directory; CI workflow in `.github/workflows/desktop-build.yml`).
