# Factory Definition File (`.funny/factory.yaml`)

An optional `.funny/factory.yaml` file on the repository's **default branch** declares team-wide defaults for every member's issue factory on that repository.

## Precedence

For every definable key, the server resolves the effective value in this order:

1. **Member override** — a value the member explicitly saved in their factory settings.
2. **Repository default** — the value declared in `.funny/factory.yaml` on the default branch.
3. **Built-in default** — funny's built-in fallback.

A member can drop any explicit override from the factory settings screen (**Use repository value**) so the repository default takes effect from the next admitted run.

## Member-only settings (never allowed in the file)

A push to the repository must never turn a member's factory on, switch it to automatic intake, or enable pull request comment watching. The following keys are always rejected:

- `enabled`
- `mode`
- `pr_comments`, `pr_comments_since`, `pr_comment_bots`
- `usage_hold_percent` (it is about the member's own provider login)

## Extension keys

Unknown keys fail validation and block new admissions (runs already in flight continue on their recorded settings), **except** top-level keys prefixed with `x-` (for example `x-team: platform`), which are ignored.

## Example `.funny/factory.yaml`

```yaml
label: ready-for-agent
flow: issue-to-merge
max_concurrent: 4
auto_merge: low_risk
sensitive_paths:
  - db/migrations/**
  - .github/workflows/**
size_gate_enabled: true
max_low_risk_lines: 400
size_ignored_paths:
  - '**/*.snap'
approval_adjust_max_lines: 20
stage_limits:
  implement: 3
batch:
  size: 5
  wait_seconds: 60
dependencies: stack
too_big: ask
hold_paths_awaiting_approval: false
lane_label_prefix: 'lane:'
lane_branch_prefix: 'lane/'
stage_agents:
  triage:
    provider: claude
    model: sonnet
  review:
    provider: claude
    model: sonnet
    effort: high
step_overrides:
  implement:
    provider: claude
    model: sonnet
stages:
  implement:
    secrets:
      - NPM_TOKEN
    network:
      allow:
        - github.com
        - registry.npmjs.org
intake:
  - label: ready-for-agent
    flow: issue-to-merge
  - label: docs
    flow: issue-to-pr
x-owner: platform
```

## Declared intake labels (`intake`)

Instead of a single label and flow, `.funny/factory.yaml` may declare an ordered `intake` list mapping labels to flows:

- Entries are matched in file order: if an issue carries multiple matching labels, the first entry wins.
- Duplicate labels fail validation.
- Every referenced flow must be available and proof-ready before the factory can enable.

## GitHub webhooks

Public deployments receive GitHub App webhooks at `POST /api/webhooks/github` for the four events `issues`, `pull_request`, `check_suite`, and `issue_comment`:

- Configure the secret via the GitHub App manifest flow (stored encrypted) or set `GITHUB_APP_WEBHOOK_SECRET` (environment wins; rotate by updating both GitHub and the environment variable).
- Deliveries are authenticated with constant-time `X-Hub-Signature-256` verification over the raw body and deduplicated by `X-GitHub-Delivery` (7-day retention).
- A webhook only wakes the repository's factories (coalesced per repository per second); all issue, PR, and check state is read fresh from GitHub.
- Polling remains active as a fallback: repositories that delivered a webhook within the last 10 minutes poll every 5 minutes; all others poll every minute.

## Stage environment (`stages.<step>`)

Each writable flow step may declare:

- **`secrets`** — allow-list of project secret names delivered to that step's agent. Omitting `secrets` delivers all project secrets visible to the run; `[]` delivers none. Missing secret names surface as a warning in the factory settings screen.
- **`network.allow`** — outbound host allow-list enforced by the runner's sandbox:
  - **Claude:** enforces any host allow-list via the SDK OS sandbox (`strictAllowlist: true`) while keeping the checkout writable.
  - **Codex:** enforces an empty list (`[]`) with a permission profile without network; non-empty host lists fail closed.
  - **Other providers / older runners:** fail closed and refuse to start the step rather than running with open network access.
  - **A refused connection** shows on the run: when the step ends, the factory reads the hosts the Claude sandbox refused its commands (the `<sandbox_violations>` block Claude Code adds to a command's result) and records them on the step (`refusedHosts`). The run panel's Flow tab and `funny_factory_run` name them, and a failed step's reason ends with them.

The limits are read when a run starts and kept on the run's thread, so every start of its agent has them: a later step the file does not name, a retry's fix step (which has the limits of its step), a restart, or your own message in that thread. An agent held to `network.allow` gets no web fetch or search, no MCP server, no browser and none of funny's command tools, since those run outside its sandbox. The repository's own Claude settings, hooks and instructions are not loaded either; the agent is told to read `CLAUDE.md` or `AGENTS.md` itself. A runner too old to keep the limits is refused.

Read-only stages (`triage`, `review`, `sentinel`, `scorer`, etc.) always run with no project secrets and no network; declaring `stages.<role>.secrets` or `stages.<role>.network` fails validation.

## Findings of the implementing agent

Every implementing step's agent is told to report what it notices outside its task with `funny_factory_report_finding` instead of fixing it. A flow does not configure this, and a finding never changes its run: no gate reads one, and a run with open findings merges as it would without them. A member dismisses one on the board, or an orchestrator thread opens an issue from it (`funny_issue_create` with `findingId`).

## Security

Changes to `.funny/**` are treated as sensitive paths (high risk) and require a member's merge approval before landing on the default branch. Non-default branches are never read. So are the files whose commands run on the next machine that opens the repository: git hooks (`lefthook`, `.husky`, `.githooks`, `.pre-commit-config`), `.envrc`, agent settings and hooks (`.claude`, `.cursor`, `.gemini`), VS Code tasks and settings, and install scripts added to a `package.json` (the list is `test-guard/factory-risk.ts`).

A network limit keeps an ordinary agent off the network; it does not contain one that tries to get out. The agent writes the checkout, and funny then runs git, the checks and the proof on it outside the sandbox. A nested repository with its own `.git/config`, for example, can name a program that git runs. Use a sandbox runner or a dedicated machine for code you do not trust.

Guided flow setup publishes only the files the member confirmed. Update the server and its runners together: a server and a runner on different sides of that change refuse each other's publication.
