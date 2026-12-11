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
x-owner: platform
```

## Security

Changes to `.funny/**` are treated as sensitive paths (high risk) and require a member's merge approval before landing on the default branch. Non-default branches are never read.
