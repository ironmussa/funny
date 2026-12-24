# funny — Installation & Configuration Guide

## Prerequisites

- **[Bun](https://bun.sh)** >= 1.3.5
- **[Claude Code](https://claude.ai/code)** installed and authenticated on the machine that runs the runner. funny does not ship its own copy: a runner uses the host's (see [Which Claude Code a runner uses](#which-claude-code-a-runner-uses)). If it is missing, the provider setup dialog can install one into funny's data directory.
- **Git** installed and configured
- **[ripgrep](https://github.com/BurntSushi/ripgrep)** (`rg`) on the machine that runs the runner, for the text search. If bgrep is installed too (`sh scripts/install-bgrep.sh ~/.local/bin`), it answers first and ripgrep takes over when it fails.

### Which Claude Code a runner uses

A runner runs one Claude Code executable for agents, helper generations (commit messages), sign-in and MCP server management. It is the first of these that exists:

1. The path in `CLAUDE_BINARY_PATH`. If the variable names a file that does not exist, Claude is reported as missing; the runner does not fall back to another executable.
2. `claude` beside a standalone `funny` executable (`funny-assets/claude`).
3. Your own install: `claude` on `PATH`, then the usual install locations (`~/.local/bin`, `/usr/local/bin`, …).
4. funny's own install in `<data dir>/provider-tools`, made by the **Install on runner** action of the provider setup dialog.

The copy packaged with `@anthropic-ai/claude-agent-sdk` is not installed and never used.

Without `CLAUDE_BINARY_PATH`, an executable older than the minimum funny supports (`minimum` in `packages/shared/src/claude-code-version.json`) gives way to the next one in the list that meets it. The provider setup dialog shows the path, version and source of the executable in use, a warning when it is older than the minimum, and the models it is too old to run with the version each needs. A read-only thread (the issue factory's reviewer and triage) does not start below the minimum; other threads do.

Server and sandbox runners have no Claude Code of a user's: their build installs the pinned version (`pinned` in the same file, `scripts/install-claude-code.sh`) and points `CLAUDE_BINARY_PATH` at it.

---

## Configuration Scenarios

### 1. Quick Start with `bunx` (no installation)

The simplest way to run funny. No cloning or installing required.

```bash
bunx @ironmussa/funny@latest
```

Open `http://localhost:3001` in your browser.

This command starts in local standalone mode by default. Saved or inherited
team-runner settings are ignored; pass `--team <url>` explicitly to connect this
machine to a central server.

Default credentials on first startup:

- **Username:** `admin`
- **Password:** `admin` _(change immediately)_

**Environment variables (all optional for this mode):**

```env
# .env  (place in your working directory, or pass inline)

# Port and host
PORT=3001
HOST=127.0.0.1

# Database — SQLite by default, no config needed.
# Switch to PostgreSQL if needed:
# DATABASE_URL=postgresql://user:password@host:5432/funny

# Path to the Claude Code executable (the host's own install if omitted)
# CLAUDE_BINARY_PATH=/usr/local/bin/claude
```

Pass inline without a file:

```bash
PORT=8080 DATABASE_URL=postgresql://... bunx @ironmussa/funny@latest
```

**Data is stored at `~/.funny/`:**

```
~/.funny/
├── data.db           # SQLite database (omitted when using PostgreSQL)
├── auth-secret       # Session secret
└── encryption.key    # AES-256-GCM key for token encryption
```

---

### 2. Server + Runner on the Same Machine

This is the standard self-hosted deployment. One machine runs everything: web UI, database, and Claude agent runner.

#### Option A — Install globally

```bash
bun install -g @ironmussa/funny
funny
```

#### Option B — From source

```bash
git clone https://github.com/ironmussa/funny.git
cd funny
bun install
bun run build
bun start
```

#### Option C — Development mode (hot reload)

```bash
git clone https://github.com/ironmussa/funny.git
cd funny
bun install
bun run dev       # starts server (port 3001) + client (port 5173) concurrently
```

**Environment variables:**

```env
# .env  (place at the repo root, or export before running)

# ── Network ──────────────────────────────────────────────
PORT=3001
HOST=127.0.0.1          # Use 0.0.0.0 to expose to the local network

# ── Database ─────────────────────────────────────────────
# SQLite (default — no config needed):
# DB_MODE=sqlite

# PostgreSQL (optional):
# DATABASE_URL=postgresql://user:password@host:5432/funny

# ── Claude CLI ───────────────────────────────────────────
# Auto-detected if omitted:
# CLAUDE_BINARY_PATH=/usr/local/bin/claude

# ── Observability (optional) ─────────────────────────────
# OTLP_ENDPOINT=http://localhost:4000
```

**Architecture:**

```
Your Machine
┌──────────────────────────────────────┐
│  funny (port 3001)                   │
│  ┌────────────┐  ┌────────────────┐  │
│  │  Web UI    │  │  Runner        │  │
│  │  (served   │  │  (Claude CLI   │  │
│  │  by server)│  │  + git ops)    │  │
│  └────────────┘  └────────────────┘  │
│  ┌────────────────────────────────┐  │
│  │  SQLite (~/.funny/data.db)     │  │
│  └────────────────────────────────┘  │
└──────────────────────────────────────┘
```

---

### 3. Client, Server, and Runner on Separate Machines

This topology separates concerns across multiple machines. Useful for teams where a central server coordinates work and individual developers (or dedicated machines) run the Claude agents.

**Architecture:**

```
Developer / Browser
┌──────────────────┐
│  Browser         │
│  http://runner:  │
│  3001            │
└────────┬─────────┘
         │
         ▼
Runner Machine (Machine B)
┌──────────────────────────────┐
│  funny --team <central-url>  │
│  ┌──────────┐ ┌───────────┐  │
│  │ Web UI   │ │ Runner    │  │
│  │          │ │ (Claude   │  │
│  │          │ │ CLI, git) │  │
│  └──────────┘ └─────┬─────┘  │
└────────────────────┼─────────┘
                     │ WebSocket tunnel
                     ▼
Central Server (Machine A)
┌──────────────────────────────┐
│  funny-server --port 3002    │
│  ┌──────────────────────┐    │
│  │ Users, projects,     │    │
│  │ memberships,         │    │
│  │ runner coordination  │    │
│  └──────────────────────┘    │
│  ┌──────────────────────┐    │
│  │ Database (SQLite or  │    │
│  │ PostgreSQL)          │    │
│  └──────────────────────┘    │
└──────────────────────────────┘
```

> **Note:** Runners communicate with the central server over a WebSocket tunnel, so they can be behind NAT. The runner only needs outbound access to the central server — no inbound ports required on the runner machine.

---

#### Machine A — Central coordination server

Handles authentication, user management, and project coordination. Does **not** execute agents.

```bash
bun install -g @ironmussa/funny
funny-server --port 3002
```

**Environment variables for the central server:**

```env
# .env  (on Machine A)

# ── Network ──────────────────────────────────────────────
PORT=3002
HOST=0.0.0.0             # Bind to all interfaces so runners can reach it

# ── CORS ─────────────────────────────────────────────────
# List all runner/client origins that will connect to this server.
# Comma-separated. Required when runners are on different machines.
CORS_ORIGIN=http://runner-a.local:3001,http://runner-b.local:3001

# ── Runner authentication ─────────────────────────────────
# Shared secret used by runners to authenticate with this server.
# Generate with: openssl rand -hex 32
RUNNER_AUTH_SECRET=<generate-with-openssl-rand-hex-32>

# ── Database ─────────────────────────────────────────────
# SQLite (default):
# (no config needed — stored at ~/.funny-server/central.db)

# PostgreSQL (recommended for production):
# DATABASE_URL=postgresql://user:password@host:5432/funny_central

# ── Data directory (optional) ────────────────────────────
# FUNNY_CENTRAL_DATA_DIR=~/.funny-server

# ── Logging ──────────────────────────────────────────────
# LOG_LEVEL=info          # debug | info | warn | error
```

On first start, a default admin account is created (`admin` / `admin`). The admin creates additional user accounts from the admin panel.

---

#### Machine B — Runner (agent executor)

Each runner machine has its own local git repos and Claude CLI installation. Runners connect to the central server and receive tasks from it.

```bash
bun install -g @ironmussa/funny
funny --team http://<central-server-ip>:3002
```

**Connecting a runner — device-link (recommended).** You do **not** need to copy a shared secret or an invite token onto the runner. Start the runner with just the server URL (as above); it prints a short code:

```
┌──────────────────────────────────────────────────────────┐
│  Link this runner to your funny account                   │
│   1. Open http://<central-server-ip>:3002                 │
│   2. Go to Settings ▸ Runners ▸ "Link a runner"           │
│   3. Enter this code:   WXYZ-1234                         │
└──────────────────────────────────────────────────────────┘
```

In the funny UI you're already logged into, open **Settings ▸ Runners**, click **"Link a runner"**, enter the code, confirm the runner's hostname/OS/IP, and approve. The runner then receives its credentials automatically (a per-runner bearer token plus its **own per-runner forwarding key** — never the server's `RUNNER_AUTH_SECRET`) and persists them to `~/.funny`. On a local machine, every team run should pass `funny --team http://<central-server-ip>:3002`; a plain `funny` still starts standalone. This works the same on a PaaS (Railway/Fly/Render) where you can't easily run a command beyond the container's start command, and behind NAT — only outbound access to the server is required.

**Invite-token flow.** A single-use invite token (`--token`, generated in Settings ▸ Profile) also works without any shared secret: registration returns the runner's own forwarding key.

**Classic flow (advanced, operator-trusted runners only).** You may instead give the runner the server's root `RUNNER_AUTH_SECRET` (`--secret`). `RUNNER_AUTH_SECRET` must match the central server's value, or every proxied request fails. The root secret lets its holder derive **every** runner's key and authenticate to the server as a runner, so only use it for runners you operate and fully trust.

**Deploy a runner on Railway (one-click).** Device-link supplies credentials after approval. The runner's service config lives in [`railway.runner.json`](./railway.runner.json) (start command `sh scripts/start-railway-runner.sh`, no HTTP healthcheck). See [Railway deployment and runner tools](openwiki/operations/railway.md) for service layout, persistent storage, and npm/OpenSpec installation. To offer the in-app **"Deploy on Railway"** button (Settings ▸ Runners), publish that config once as a Railway template:

1. In Railway's template composer, add a service sourced from this GitHub repo and set its Railway Config File to `/railway.runner.json`.
2. **Attach a persistent volume** to the service mounted at `/data`, and set these variables:
   - `TEAM_SERVER_URL` = the central server URL (the only auth-related variable — device-link delivers the bearer + the runner's own forwarding key on approval, so **no** `RUNNER_AUTH_SECRET` or invite token).
   - `FUNNY_DATA_DIR` = `/data` (so credentials, worktrees, and scratch state live on the volume).
   - `WS_TUNNEL_ONLY` = `true`.
   - `RUNNER_GRPC_ENDPOINT` = the server's dedicated gRPC endpoint, with TLS settings matching the ingress. Enable the server listener and configure connectivity as described in the [gRPC runbook](openwiki/operations/runner-grpc-runbook.md); the browser HTTP URL alone is insufficient.
3. Publish the template and copy its code.
4. Paste the code into `RAILWAY_RUNNER_TEMPLATE_CODE` in `packages/client/src/components/ConnectRunnerCard.tsx`. The button then appears and prefills `TEAM_SERVER_URL` with the server's origin.

> **The volume is required, not optional.** The runner persists its device-link credentials at `$FUNNY_DATA_DIR/runner-credentials.json`. Without a volume at `/data`, every redeploy wipes them and the runner must be re-approved in Settings ▸ Runners each time.

After the box boots it prints its device-link code (visible in Railway's deploy logs); approve it in Settings ▸ Runners as above. On the **first** deploy you approve once; subsequent redeploys resume silently from the volume.

> ⚠️ **Trust boundary — read before exposing a runner to a remote server.**
>
> A funny runner is **not sandboxed**. By design it spawns the Claude CLI, runs `git`, executes pre-commit hooks, and opens PTY shells on the host. A runner that points at a remote `TEAM_SERVER_URL` effectively grants that server:
>
> - Shell execution in the runner's `$HOME` under the OS user who launched `funny`.
> - Read/write access to every git repo the OS user can reach, including worktrees, branches, and commits made under the git identity configured in **Settings > Profile**.
> - Access to any GitHub Personal Access Tokens or provider API keys the user has saved to their profile (the runner decrypts these locally on demand).
> - Access to files under `$HOME` that the path-scope allowlist permits (project dirs, worktrees, the file picker's `$HOME` scope), subject to the credential-dir blocklist (`.ssh`, `.aws`, `.gnupg`, `.kube`, `.config/gcloud`, `.docker`).
> - Write access to `~/.funny/scratch/<userId>/<threadId>/` for any **scratch thread** the user creates. Scratch threads have no project, no git, and no worktree — they are sandboxed only by being a per-thread directory under `~/.funny/scratch/`, so a malicious central server can ask the runner to write arbitrary files under that path.
>
> Treat `TEAM_SERVER_URL` like an SSH destination: only point runners at a central server you _already trust_ to run arbitrary code on the runner host. Hardening options:
>
> - Run each runner inside a dedicated unprivileged OS user, VM, or container with only the repos it needs mounted in.
> - Use `FUNNY_DATA_DIR` to keep runner state out of the invoking user's main `$HOME`.
> - Firewall the runner so it can only reach the central server and the git remotes it legitimately needs.
> - Rotate `RUNNER_AUTH_SECRET` if a central server is ever decommissioned — any party with that secret and network reach to a runner inherits the same trust level. (Rotating it changes every per-runner key: device-link / invite-token runners must be re-linked.)

> ⚠️ **Cross-runner trust boundary — per-runner keys.**
>
> `RUNNER_AUTH_SECRET` is the central server's **root** secret. Runners do not share it. Each runner gets its own forwarding key, derived on the server as `K_r = HMAC-SHA256(RUNNER_AUTH_SECRET, "funny-runner-forward:v1:" + runnerId)`. The server uses `K_r` for everything it sends to runner `r`: the `X-Runner-Auth` header, the forwarded-identity HMAC (`X-Forwarded-User` + `X-Forwarded-Signature`), and (through a key derived from `K_r`) the signed direct-media URLs (`/api/files/raw-signed`). Runner `r` verifies with its own `K_r` only.
>
> - **Device-link and invite-token runners** receive only `K_r`, never the root secret. A compromised runner can therefore forge requests only against **itself**. It cannot impersonate users on another runner, and it cannot authenticate to the server as a runner: the server's `X-Runner-Auth` check compares against the root secret only. Enrolled runners authenticate to the server with their bearer token.
> - **Classic runners configured with `RUNNER_AUTH_SECRET`** derive `K_r` themselves once they know their `runnerId`. They still hold the root secret, so they can derive every runner's key. Give the root secret only to runners you operate and fully trust.
> - **Direct HTTP session cookies** are accepted only from the runner's **owner** (the user it is registered or approved under). Any other user is refused (`403`), and cookie auth fails closed while the owner is unknown. This includes runners that resumed from credentials stored before owner tracking existed; they regain cookie auth on their next registration. Steer-share sharees reach the owner's runner only through the server's signed delegation.
> - **Child processes** (agents, PTY shells, commands, git hooks) never inherit `RUNNER_AUTH_SECRET`, `RUNNER_INVITE_TOKEN`, `DATABASE_URL`, `BETTER_AUTH_SECRET`, `SCHEDULER_AUTH_SECRET`, or the other funny infrastructure secrets. The runner keeps its key in memory and in the `0600` credentials file, not in its environment.
>
> **Upgrade note.** Server and runners must be upgraded together. A new server signs with `K_r`, while an old runner verifies with the root secret, so proxied requests fail with `401` until both sides run the new version. Runners enrolled through device-link before this change stored the root secret in `runner-credentials.json`. On first start, the new runner converts it to `K_r` and rewrites the file without it. Rotate `RUNNER_AUTH_SECRET` afterwards if any such runner might be untrusted, and then re-link the device-link runners.
>
> Defense in depth still applies. Keep runners on the WS tunnel (`WS_TUNNEL_ONLY`, which binds the direct HTTP port to `127.0.0.1` by default, overridable with `RUNNER_HOST`). Use a strong root secret of at least 32 chars (`openssl rand -hex 32`).

The runner machine needs:

- Claude CLI installed and authenticated
- Git installed and configured
- Access to your project repositories

**Runner command:**

```bash
funny --team http://<central-server-ip>:3002
```

**Optional environment variables for that runner process:**

```env
# .env  (on Machine B)

# ── Runner authentication ─────────────────────────────────
# Device-link (recommended): leave this UNSET. The runner obtains its
# credentials (bearer + its own per-runner forwarding key) when you approve its
# code in Settings ▸ Runners, and persists them to ~/.funny.
#
# Classic flow only (operator-trusted runners): set this to match the
# RUNNER_AUTH_SECRET on the central server. It is the server's ROOT secret —
# the runner derives its own key from it. A mismatch fails every proxied
# request.
# RUNNER_AUTH_SECRET=<same-secret-as-central-server>

# ── Runner HTTP fallback (optional) ──────────────────────
# The runner primarily talks to the central server over an outbound Socket.IO
# tunnel. Keep the direct HTTP listener loopback-only unless the central server
# must call this runner directly.
# RUNNER_PORT=3003
# RUNNER_HOST=127.0.0.1

# ── Claude CLI ───────────────────────────────────────────
# Auto-detected if omitted:
# CLAUDE_BINARY_PATH=/usr/local/bin/claude

# ── Agent providers (optional) ───────────────────────────
# Which built-in ACP providers are active by default, comma-separated.
# Claude is always on. Unset = all built-ins (no change). This is the
# persisted default; the Settings → Providers toggles are session-scoped.
# FUNNY_PROVIDERS=claude,codex

# ── Direct HTTP fallback URL (optional) ──────────────────
# If the runner is reachable directly by the central server (not behind NAT),
# set this so the server can also call it over HTTP instead of the WS tunnel.
# RUNNER_HTTP_URL=http://<runner-ip>:3003
```

---

#### Machine C — Client (browser only)

The web UI is served by the central server. Users open a browser pointing to `http://<central-server-ip>:3002` — no environment variables or installation required on the client machine.

If you are building the client separately and deploying it to a CDN or separate web server, configure the backend URL:

```env
# .env  (packages/client — only for separate client builds)

# Backend server URL (the central server address)
VITE_SERVER_URL=http://<central-server-ip>:3002

# Client dev server settings (development only)
# VITE_PORT=5173
# VITE_HOST=localhost
```

---

#### How runner registration works

When a runner starts with `--team <url>`, it automatically registers with the central server:

1. POSTs to `/api/runners/register` with `{ name, hostname, os }` and the `RUNNER_AUTH_SECRET` as an `X-Runner-Auth` header.
2. The server responds with `{ runnerId, token, ownerUserId, forwardingKey }`. `forwardingKey` is this runner's own key (see the per-runner key note above), and `ownerUserId` is the only user allowed to use direct-HTTP cookie auth. The runner stores this token and uses it for all subsequent requests (heartbeat every 15 s, task polling every 5 s, WebSocket auth).
3. The runner connects to `/ws/runner` on the central server, authenticates with its token, and begins receiving task dispatches.

Runners are **machine-scoped, not user-scoped** — a runner represents a machine. After registration, an admin associates each runner with the appropriate user's projects from the central server admin panel (`/admin/runners`).

#### Multi-runner setup — one runner per user/machine

In this classic setup, each runner is given the server's root `RUNNER_AUTH_SECRET` and gets its own unique `runnerId` (and therefore its own derived forwarding key) on registration. The admin then maps each runner to its owner. Because the root secret can derive every runner's key, prefer device-link or invite tokens for machines you do not fully control.

```bash
# Developer A — their workstation
RUNNER_AUTH_SECRET=shared-secret funny --team http://central:3002

# Developer B — their workstation
RUNNER_AUTH_SECRET=shared-secret funny --team http://central:3002

# Dedicated CI machine
RUNNER_AUTH_SECRET=shared-secret funny --team http://central:3002
```

**Runner data stored on the central server:**

| Field             | Value                                   |
| ----------------- | --------------------------------------- |
| `id`              | Auto-generated unique ID                |
| `name`            | `<hostname>-funny`                      |
| `hostname`        | Machine hostname                        |
| `os`              | `linux` / `darwin` / `win32`            |
| `token`           | Bearer token for authenticated requests |
| `status`          | `online` / `offline` / `busy`           |
| `userId`          | Associated user (assigned by admin)     |
| `registeredAt`    | Registration timestamp                  |
| `lastHeartbeatAt` | Updated every 15 s (offline after 60 s) |

---

### 4. Database Configuration

#### SQLite (default)

No configuration needed. SQLite files are created automatically on first run.

- `funny` (runner): `~/.funny/data.db`
- `funny-server` (central server): `~/.funny-server/central.db`

Recommended for single-machine or small team deployments.

#### PostgreSQL

Recommended for production, high availability, or teams sharing a single database.

**Step 1 — Provision a PostgreSQL database**

```bash
createdb funny_production
```

**Step 2 — Set the connection URL**

```env
# Option 1 — full URL (recommended)
DATABASE_URL=postgresql://user:password@host:5432/funny_production

# Option 2 — individual variables
DB_HOST=localhost
DB_PORT=5432
DB_USER=postgres
DB_PASSWORD=secret
DB_NAME=funny_production

# Option 3 — standard PG* variables (auto-set by Railway, Heroku, Render, etc.)
PGHOST=localhost
PGPORT=5432
PGUSER=postgres
PGPASSWORD=secret
PGDATABASE=funny_production
```

**Step 3 — Start funny**

```bash
# bunx
DATABASE_URL=postgresql://... bunx @ironmussa/funny@latest

# Global install
DATABASE_URL=postgresql://... funny

# From source
DATABASE_URL=postgresql://... bun start
```

**Step 4 — Push the schema** (first time only, from source)

```bash
bun run db:push
```

**Connection string examples:**

```bash
# Local
DATABASE_URL=postgresql://localhost/funny

# With credentials
DATABASE_URL=postgresql://myuser:mypassword@localhost:5432/funny_production

# Remote with TLS (Neon, Supabase, Railway, etc.)
DATABASE_URL=postgresql://user:pass@db.example.com/funny?sslmode=require
```

**SQLite vs PostgreSQL:**

|                    | SQLite                  | PostgreSQL                         |
| ------------------ | ----------------------- | ---------------------------------- |
| Setup              | Zero-config             | Requires a running Postgres server |
| Best for           | Single user, small team | Large teams, production, HA        |
| Data location      | `~/.funny/data.db`      | Your Postgres server               |
| Backup             | Copy the `.db` file     | Standard Postgres backup tools     |
| Concurrent writers | Limited                 | Full concurrent access             |

---

## Environment Variables Reference

### `funny` (runner + UI)

| Variable                          | Description                                                                                                                                   | Default            | Required              |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | --------------------- |
| `PORT`                            | Port to listen on                                                                                                                             | `3001`             | No                    |
| `HOST`                            | Host to bind to                                                                                                                               | `127.0.0.1`        | No                    |
| `RUNNER_AUTH_SECRET`              | Shared secret for classic `--team` authentication                                                                                             | Auto-generated     | Only for classic flow |
| `RUNNER_HTTP_URL`                 | Runner's own HTTP URL (enables direct HTTP fallback)                                                                                          | —                  | No                    |
| `DATABASE_URL`                    | PostgreSQL connection URL                                                                                                                     | SQLite             | No                    |
| `CORS_ORIGIN`                     | Allowed CORS origins (comma-separated)                                                                                                        | Auto               | No                    |
| `CLAUDE_BINARY_PATH`              | Explicit path to the Claude Code executable; wins over every other install                                                                    | The host's install | No                    |
| `FUNNY_DATA_DIR`                  | Data directory for DB, secrets, keys                                                                                                          | `~/.funny`         | No                    |
| `OTLP_ENDPOINT`                   | OpenTelemetry collector endpoint                                                                                                              | —                  | No                    |
| `FUNNY_WORKTREE_ROOT`             | Absolute directory for new worktrees (`<root>/.funny-worktrees/<project>-<hash>`); use a fast local disk                                      | Next to project    | No                    |
| `FUNNY_AGENT_IDLE_REAP_MS`        | Idle window (ms) before a quiescent non-claude agent process tree is reaped to free memory; `0` disables                                      | `600000` (10 min)  | No                    |
| `FUNNY_AGENT_IDLE_REAP_MS_CLAUDE` | Idle window (ms) for claude agents (a steer-mode CLI otherwise stays alive until stopped); the next message resumes the session; `0` disables | `1800000` (30 min) | No                    |
| `FUNNY_AGENT_IDLE_SWEEP_MS`       | How often the idle reaper scans for reapable agents; `0` disables the reaper                                                                  | `60000` (1 min)    | No                    |

### `funny-server` (central server)

| Variable                 | Description                                     | Default           | Required     |
| ------------------------ | ----------------------------------------------- | ----------------- | ------------ |
| `PORT`                   | Port to listen on                               | `3002`            | No           |
| `HOST`                   | Host to bind to                                 | `0.0.0.0`         | No           |
| `RUNNER_AUTH_SECRET`     | Shared secret runners must send to authenticate | —                 | Yes          |
| `DATABASE_URL`           | PostgreSQL connection URL                       | SQLite            | No           |
| `CORS_ORIGIN`            | Allowed CORS origins (comma-separated)          | Auto              | Yes (remote) |
| `FUNNY_CENTRAL_DATA_DIR` | Data directory for auth secrets and keys        | `~/.funny-server` | No           |
| `LOG_LEVEL`              | Log level: `debug` / `info` / `warn` / `error`  | `info`            | No           |

### `packages/client` (separate client build only)

| Variable          | Description                              | Default                 |
| ----------------- | ---------------------------------------- | ----------------------- |
| `VITE_SERVER_URL` | Backend server URL (overrides dev proxy) | `http://localhost:3001` |
| `VITE_PORT`       | Dev server port                          | `5173`                  |
| `VITE_HOST`       | Dev server host                          | `localhost`             |

---

## CLI Reference

### `funny`

```
Usage: funny [options]

Options:
  -p, --port <port>    Server port (default: 3001)
  -h, --host <host>    Server host (default: 127.0.0.1)
  --team <url>         Connect this machine as a runner to a central server
  --help               Show help message
```

### `funny-server`

```
Usage: funny-server [options]

Options:
  -p, --port <port>    Port to listen on (default: 3002)
  -h, --host <host>    Host to bind to (default: 0.0.0.0)
  --help               Show help message
```

---

## Security Notes

- Change the default `admin` / `admin` password immediately after first startup.
- Generate `RUNNER_AUTH_SECRET` with `openssl rand -hex 32` and keep it secret.
- The `encryption.key` file at `~/.funny/encryption.key` encrypts stored GitHub tokens using AES-256-GCM. **Back it up** — if lost, saved tokens become unrecoverable.
- When exposing the central server to the internet, use a reverse proxy (nginx, Caddy) with TLS.
- **Runners are not sandboxed.** Pointing a runner at a remote `TEAM_SERVER_URL` gives that server shell access to the runner's `$HOME` under the OS user who launched `funny` — including every repo that user can read/write, saved GitHub tokens, and any provider API keys stored in **Settings > Profile**. Only connect runners to central servers you trust, and prefer running each runner in an isolated OS user, VM, or container. See the **Machine B — Runner** section above for the full trust boundary and hardening options.
- **Desktop embedded browser relay.** The Electron desktop app (`packages/desktop`) exposes a loopback-only (`127.0.0.1`) CDP relay guarded by a random per-launch token passed only to the desktop-managed local runner (`FUNNY_DESKTOP_RELAY`, scrubbed from agent/terminal child processes). The relay isolates embedded browser `WebContentsView` tabs from the funny UI window, so the runner cannot inspect or script the funny session, but any same-user local process with access to the runner's environment shares the same OS-user trust boundary as an unsandboxed runner.
