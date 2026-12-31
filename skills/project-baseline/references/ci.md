# CI

One GitHub Actions workflow, `.github/workflows/ci.yml`, that runs the same commands as the hooks on the whole project. The hooks are a convenience that any clone can skip; CI is the check that always runs. Keeping the commands identical (ideally by calling the same scripts or package scripts) is what stops "passes locally, fails in CI".

When the repository already has workflows, add the missing jobs to them instead of creating a parallel one.

## Shape

```yaml
name: CI
on:
  push:
    branches: [<default-branch>]
  pull_request:
  schedule:
    - cron: '17 6 * * 1' # weekly: dependencies become vulnerable without a commit
permissions:
  contents: read
concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
jobs:
  checks: # format check (no rewrite), lint, types
  test: # the full suite
  security: # betterleaks, dependency vulnerabilities
  fallow: # TypeScript only: fallow audit, new findings only
```

The `fallow` job (and React Doctor's step, when the project uses React) audits against the base of the change, so it needs `fetch-depth: 0` and the base SHA through `env:`:

```yaml
env:
  BASE_SHA: ${{ github.event_name == 'pull_request' && github.event.pull_request.base.sha || github.event.before }}
run: ./node_modules/.bin/fallow audit --quiet --explain --base "$BASE_SHA"
```

Here a runtime error of fallow fails the job, unlike in the hooks. The typecheck runs the same `scripts/typecheck-baseline.sh` as the hook.

- **Format in check mode.** CI never rewrites files: `gofmt -l` must print nothing, `biome ci`, `ruff format --check`.
- **Secrets job**: check out with `fetch-depth: 0`, scan the whole checkout, and on pull requests also the commits since the base (`github.event.pull_request.base.sha`), so a secret added and removed inside the branch is still found.
- **Least privilege**: `permissions: contents: read` at the top, more only on the job that needs it. Pass event data to scripts through `env:`, never by interpolating `${{ github.event... }}` into a `run:` line, which is how workflow injection happens.
- **Pin actions to a commit SHA** with the version in a comment (`uses: actions/checkout@<sha> # vX.Y.Z`). Look the SHA up now: `gh api repos/actions/checkout/git/ref/tags/<tag> --jq .object.sha` (for an annotated tag, resolve the tag object to its commit). A tag can be moved to different code; a SHA cannot. Dependabot's `github-actions` entry keeps them current.
- **No Docker Hub pulls.** Runners fail anonymous Docker Hub pulls at times. Call tools through the repository's scripts, which download pinned release binaries from GitHub with a checked SHA-256 (`assets/tools/pinned-tool.sh`); pull test images from Amazon ECR Public or GHCR; disable testcontainers' Ryuk in CI. CI steps call the same scripts as the hooks, so commands and versions live in one place.
- **Cache** through the setup action of the stack (`actions/setup-go`, `actions/setup-node` with `cache`, `astral-sh/setup-uv`).
- Set `timeout-minutes` on every job so a hung test does not burn an hour.

Run `actionlint` and `zizmor` on the result before committing it. Without installing anything: `uvx --from actionlint-py actionlint`, `uvx zizmor --offline .github/workflows`, and `uvx --from shellcheck-py shellcheck <scripts>`. In the workflow itself, `pipx run <package>==<version>` does the same on GitHub's runners, where `shellcheck` is already installed.

## After the first run

Watch the first run (`gh run watch`) and fix what fails; a baseline that lands with a red CI teaches the team to ignore it. Then return to "Required checks" in `github.md` with the real job names.
