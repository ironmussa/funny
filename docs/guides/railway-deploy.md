# Deploying funny to Railway (agent guide)

How an agent connects to Railway and deploys the production funny stack. Written
from a real deploy session — follow it verbatim; the gotchas below are the ones
that actually bit us.

## TL;DR

```bash
cd <repo root>
set -a; . ./.env.railway-token.local; set +a   # load RAILWAY_TOKEN — SOURCE it, do not cat it
railway status                                  # confirms you're pointed at the funny project
railway up --service funny-runner --detach      # deploy the runner  (spawns the Claude Code CLI)
railway up --service funny-server --detach      # deploy the server  (model registry + UI + API)
```

Then verify (see [Verify a deploy](#verify-a-deploy)).

## The project

| Field       | Value                                                 |
| ----------- | ----------------------------------------------------- |
| Project     | `funny`                                               |
| Project ID  | `373f9d06-a436-4292-b20c-9f0b2096a588`                |
| Workspace   | `Argenis Leon's Projects`                             |
| Environment | `production` (`f9b2196c-7ce6-4045-976e-fdf8763b911f`) |

Services in the environment:

| Service        | Role                                                                                                                                                   | Public URL                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| `funny-server` | Auth, DB owner, serves the client UI, proxies to runners. Uses `packages/shared` model registry to validate/offer models.                              | https://funny-server-production.up.railway.app |
| `funny-runner` | Executes agent work — **spawns the Claude Code CLI** its build pins (`scripts/install-claude-code.sh`). Connects out to the server over a gRPC tunnel. | https://funny-runner-production.up.railway.app |
| `Postgres`     | Database                                                                                                                                               | —                                              |

## Credentials — the token gotcha

The Railway **project token** lives in `.env.railway-token.local` (git-ignored;
never commit it, never paste its value into a doc/PR/log). The file is a
shell-sourceable line:

```bash
export RAILWAY_TOKEN='<token>'
```

- **SOURCE it, never `cat` it.** `RAILWAY_TOKEN="$(cat .env.railway-token.local)"`
  captures the whole `export RAILWAY_TOKEN='...'` line (incl. quotes) as the value
  → every call returns `Invalid RAILWAY_TOKEN`. Correct:
  ```bash
  set -a; . ./.env.railway-token.local; set +a
  ```
- **`railway whoami` fails with a project token** (`Unauthorized`). That is
  expected — project tokens are not account tokens. Use `railway status` to
  confirm access instead; it prints the project, environment, and services.
- The MCP Railway integration in this environment may be authenticated as a
  **different account** that does NOT have the funny project. Don't rely on the
  `mcp__railway__*` tools for funny — use the CLI with the project token.
- The bash sandbox blocks outbound network. Run every `railway`/`curl` command
  with the sandbox disabled (`dangerouslyDisableSandbox: true`).

## Deploying

`railway up` uploads the **current working tree** (respecting `.gitignore`) — it
does NOT go through git, so uncommitted changes are included. Commit first if you
want the deployed state to match a commit.

```bash
set -a; . ./.env.railway-token.local; set +a
railway up --service funny-runner --detach
railway up --service funny-server --detach
```

- `--service` is **required** — the project has multiple services and no linked
  default (`Linked service: None`).
- `--detach` returns after upload; the build runs async on Railway (Railpack →
  `bun run build`). Without it the command streams build logs and blocks.
- The runner build (`build:runner-deploy` → `scripts/build-runner-deploy.sh`)
  compiles `@funny/native-git` (gitoxide) before bundling the runtime, installing
  Rust with rustup when `cargo` is missing (about a minute cold). A failed native
  build fails the deploy; set `FUNNY_NATIVE_GIT_OPTIONAL=1` on the service to
  ship with the git CLI fallback instead (the git watcher then follows nothing,
  so git changes made outside funny show only at the next window focus or, with
  Changes or History visible, within 45 seconds). After deploying, the runner logs
  `Native git (gitoxide) loaded`, or a `native-git` warning with the load error.
- The same build then compiles weave's merge driver (`weave-driver`, tag
  `FUNNY_WEAVE_VERSION`, default `v0.7.1`) into `packages/runtime/dist/tools/bin`,
  and `scripts/start-railway-runner.sh` puts it on `PATH` (the runner's boot log
  prints `weave-driver <version>`). The issue factory's `integrate` step uses it
  to settle conflicts between separate edits of one file without an agent. It is
  optional: a failed build only warns, and integrations use git's own driver
  (Settings > Factory then advises installing weave).
- **Deploy both services** when your change touches models/agents:
  - server → the model registry (`packages/shared/src/models.ts`), so the UI
    offers the model and the API doesn't reject it.
  - runner → the pinned Claude Code CLI. The build (`build-runner-deploy.sh`)
    installs the version in `pinned` of
    `packages/shared/src/claude-code-version.json` into
    `packages/runtime/dist/tools/claude-code` and fails if that install fails;
    `start-railway-runner.sh` points `CLAUDE_BINARY_PATH` at it, so the provider
    setup dialog shows that version with source `CLAUDE_BINARY_PATH`. The
    packages of `@anthropic-ai/claude-agent-sdk` no longer bring a CLI.
    A new Claude model can require a newer CLI (e.g. Opus 5.5 needs Claude Code
    ≥ 2.1.280): give the model its `minClaudeCode` in the registry and **bump
    `pinned` before the runner deploy** (a test fails while a model needs more
    than `pinned`). Bump `minimum` too when the read-only sandbox options funny
    passes need a newer CLI. **Only a runner redeploy picks up a new CLI.**

### Deploy order for project-runner-binding

The project ↔ runner binding (the runner of a project, per-project GitHub token)
ships migration `079_project_runner_binding`, applied automatically on server
boot (verified on PostgreSQL 16). Deploy the **server first**: it owns routing,
the data-channel scope checks and the new tables. The runner change is only the
optional `project_id` on `GetGithubToken` — an additive protobuf field, so an
old runner keeps working against a new server (it just gets the user's
personal token instead of a project's own token until it is redeployed).

### One runner per project

Migration `202612290552_one_runner_per_project` gives each project without a runner its
owner's default one. A user with one runner has it as their default. **A user with
several runners and none chosen must choose one**: until then their scratch threads and
their projects without a runner are refused (`runner-not-chosen`). Choose it before the
deploy, in Project settings > Runner.

### GitHub App for sandboxes

Sandboxes get GitHub access only through the deployment's GitHub App (never
the owner's PAT). Each deployment has its own App, created by the manifest flow
(or connected by its ID and key) and shown in Preferences > GitHub: a local
funny shows its own App there (for example `funny-localhost-1`), not the one
below. The Railway deployment of the `ironmussa` account uses
`funny-sandboxes-ironmussa` (App ID `5690396`, installed on `ironmussa`); that
name and ID belong to that deployment only. Set on **funny-server**:

- `GITHUB_APP_ID=<your App's ID>` (`5690396` on the `ironmussa` Railway
  deployment)
- `GITHUB_APP_PRIVATE_KEY` = the App's `.pem` (paste it in the Railway UI; one
  line with `\n` escapes works too). Never put it in git, the runner or the
  template.
- `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_CLIENT_SECRET` (optional, always
  together): the App's OAuth client. With them each user connects their own
  GitHub account with one click and needs no personal access token.
- `GITHUB_APP_SLUG` = the name in the App's URL, needed to send users to install
  it.

For users to connect through an App you made by hand, set in its GitHub settings:

- **Callback URL:** `https://<your server>/github/callback`.
- **Request user authorization (OAuth) during installation:** on. GitHub then
  ignores the setup URL.
- **Public:** on, when users install it on their own accounts (Advanced > Make
  public). Strangers can then install it too, which gives them nothing here: a
  token is only made for a funny user, capped by that user's own access.

Do not give this App's private key to another funny server: it opens every
repository the App is installed on. A self-hosted funny creates its own App.

The App's permissions are listed in
[deployment and auth](../../openwiki/operations/deployment-and-auth.md#github-access-in-sandbox-threads--the-github-app).
It needs **Checks: Read and write** for the factory's regression-proof check; an App
created before that check existed must have it added in its settings on GitHub and
accepted on the `ironmussa` installation.

Server variables win over an App connected in Preferences > GitHub. To
rotate the key, generate a new one in the App's settings on GitHub, update the
variable, redeploy the server, then delete the old key on GitHub.

## Verify a deploy

Watch build status until both reach `SUCCESS`:

```bash
set -a; . ./.env.railway-token.local; set +a
railway status --json | python3 - <<'PY'
import sys, json
d = json.load(sys.stdin)
for e in d.get("environments", {}).get("edges", []):
    for si in e["node"].get("serviceInstances", {}).get("edges", []):
        n = si["node"]
        name = n.get("serviceName") or n.get("serviceId", "?")
        for dep in n.get("activeDeployments", []) or []:
            print(f'{name:16} status={dep.get("status")} id={(dep.get("id") or "")[:8]}')
PY
```

Statuses go `BUILDING → DEPLOYING → SUCCESS` (or `FAILED`/`CRASHED`). Then:

```bash
curl -s -o /dev/null -w "server /api/health -> %{http_code}\n" \
  https://funny-server-production.up.railway.app/api/health   # expect 200

railway logs --service funny-runner --lines 40                # expect the runner boot lines
```

Healthy runner logs look like:

```
Connecting to server at https://funny-server-production.up.railway.app
Runner gRPC session activated  (protocol runner.v2.0)
Runner listening on http://0.0.0.0:3003  version=0.1.x
Provider claude: available
```

**A `502` on the runner's public root (`/`) is normal** — the runner doesn't
serve its root publicly; the server reaches it over the internal gRPC tunnel
(port 3003). Judge the runner by `railway status` + its logs, not by `curl /`.

## Notes

- **Service settings live in `.railway/railway.ts`** (Railway infrastructure as
  code; Config as Code, `railway.json`, stops working on 2026-12-01). It holds
  each service's build and start commands, healthcheck, restart policy,
  replicas and volumes, and the Postgres database. Variables are **unmanaged**:
  the file never reads or writes them, so secrets stay in Railway. To change a
  setting, edit the file, then from the repository root (the `railway` SDK is a
  dev dependency):

  ```bash
  ( unset RAILWAY_API_TOKEN RAILWAY_TOKEN; . ./.env.railway-token.local
    railway config plan --environment production      # read-only diff
    railway config apply --environment production )   # writes the settings, redeploys
  ```

  Read the plan before applying: it must say `0 to destroy`. `apply` redeploys
  the changed services from their last source. Railway stores its defaults
  (`restartPolicyType: ON_FAILURE`, 10 retries) as unset, so the file leaves
  them out; writing them makes `plan` report a change forever.

- The development machine, `funny-dev`, has its own guide:
  [railway-dev-machine.md](railway-dev-machine.md).
- `railway.runner.json` stays: it is the source of the published runner
  template, and the `funny-runner` service's Railway Config File still points at
  it with the same values as `.railway/railway.ts`. Change both together.
- Start commands (in `.railway/railway.ts`):
  `start:railway` = `cd packages/server && bun run start`. The runner service
  runs the runtime entry from the same build.
