#!/bin/sh
# Prints the facts the project-baseline skill plans from. Read-only: it changes
# nothing, locally or on GitHub. Run from anywhere inside the repository.
say() { printf '%s\n' "$*"; }
has() { command -v "$1" >/dev/null 2>&1; }
present() { for f in "$@"; do [ -e "$f" ] && printf ' %s' "$f"; done; }

if ! git rev-parse --git-dir >/dev/null 2>&1; then
  say "git: NOT a repository (run git init first)"; exit 0
fi
cd "$(git rev-parse --show-toplevel)" || exit 1

say "## git"
default=$(git symbolic-ref -q --short refs/remotes/origin/HEAD 2>/dev/null | sed 's|^origin/||')
[ -n "$default" ] || default=$(git branch --show-current)
say "root: $(pwd)"
say "default branch: ${default:-unknown} (current: $(git branch --show-current))"
say "commits: $(git rev-list --count HEAD 2>/dev/null || echo 0)"
say "remote origin: $(git remote get-url origin 2>/dev/null || echo none)"
say "core.hooksPath: $(git config --get core.hooksPath || echo unset)"
say "pull.rebase: $(git config --get pull.rebase || echo unset)  fetch.prune: $(git config --get fetch.prune || echo unset)"
say "dirty files: $(git status --porcelain | wc -l | tr -d ' ')"

say; say "## github"
if has gh && gh auth status >/dev/null 2>&1; then
  gh repo view --json nameWithOwner,visibility,viewerPermission,isInOrganization,mergeCommitAllowed,rebaseMergeAllowed,squashMergeAllowed,deleteBranchOnMerge 2>/dev/null \
    || say "gh: authenticated, but this repository is not on GitHub or not visible"
  say "rulesets:"; gh api 'repos/{owner}/{repo}/rulesets' --jq '.[] | "  \(.id) \(.name) [\(.enforcement)]"' 2>/dev/null || say "  (cannot read)"
  say "workflows:$(present .github/workflows/*.yml .github/workflows/*.yaml)"
else
  say "gh: missing or not authenticated"
fi

say; say "## stack markers"
say "go:$(present go.mod go.work)"
say "node:$(present package.json bun.lock bun.lockb pnpm-lock.yaml yarn.lock package-lock.json tsconfig.json)"
say "python:$(present pyproject.toml requirements.txt uv.lock poetry.lock Pipfile setup.py)"
say "rust:$(present Cargo.toml)"
say "php:$(present composer.json)"
say "other:$(present Gemfile pom.xml build.gradle build.gradle.kts mix.exs wrangler.toml wrangler.jsonc)"
if [ -f package.json ]; then
  react=$(git ls-files '*package.json' | xargs grep -lE '"(react|react-dom)"[[:space:]]*:' 2>/dev/null | tr '\n' ' ')
  say "react: ${react:-no}"
  say "shadcn: $(git ls-files '*components.json' | tr '\n' ' ')"
  if has bun; then
    if bun lint --help 2>/dev/null | grep -q '^Usage: bun lint'; then say "bun $(bun --revision): has bun lint"; else say "bun $(bun --revision): no bun lint"; fi
  fi
  say "tsconfigs: $(git ls-files '*tsconfig*.json' | tr '\n' ' ')"
fi
say "docker:$(git ls-files | grep -iE '(^|/)(Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|compose\.ya?ml)$' | head -5 | tr '\n' ' ')"
say "shell scripts: $(git ls-files '*.sh' | wc -l | tr -d ' ')   tracked files: $(git ls-files | wc -l | tr -d ' ')"

say; say "## existing configuration"
say "hooks:$(present lefthook.yml lefthook.yaml .lefthook.yml .husky .pre-commit-config.yaml scripts/git-hooks)"
say "repo hygiene:$(present .gitignore .gitattributes .editorconfig)"
say "linters:$(present .golangci.yml .golangci.yaml .golangci.toml biome.json biome.jsonc eslint.config.js eslint.config.mjs eslint.config.ts .eslintrc .eslintrc.json .eslintrc.js .oxlintrc.json oxlint.config.ts .oxfmtrc.json .oxfmtrc.jsonc .fallowrc.json .fallowrc.jsonc fallow.toml .prettierrc .prettierrc.json prettier.config.js ruff.toml .ruff.toml .shellcheckrc .hadolint.yaml .markdownlint.json .markdownlint-cli2.yaml .yamllint)"
say "security:$(present .betterleaks.toml betterleaks.toml .gitleaks.toml .github/dependabot.yml renovate.json .coderabbit.yaml osv-scanner.toml)"
say "agent docs:$(present AGENTS.md CLAUDE.md GLOSSARY.md GLOSSARY-MAP.md docs/adr docs/agents/issue-tracker.md docs/agents/triage-labels.md docs/agents/domain.md docs/agents/landing.md openspec)"
say "funny:$(present .funny.json)$(git worktree list 2>/dev/null | grep -c '/.funny-worktrees/' | sed 's/^/  funny worktrees: /')"
say "github files:$(present .github/pull_request_template.md .github/PULL_REQUEST_TEMPLATE.md CODEOWNERS .github/CODEOWNERS)"

say; say "## tools on PATH"
for t in lefthook betterleaks gitleaks go golangci-lint govulncheck node bun pnpm npm python3 uv ruff shellcheck shfmt hadolint actionlint zizmor osv-scanner docker; do
  if has "$t"; then say "  $t: yes"; else say "  $t: -"; fi
done
has lefthook && say "  lefthook path: $(command -v lefthook) ($(lefthook version 2>/dev/null))"
for t in lefthook fallow oxlint oxfmt react-doctor eslint prettier biome tsc; do
  [ -x "node_modules/.bin/$t" ] && say "  $t (node_modules): yes"
done

say; say "## agent tooling (per user)"
if has claude; then
  if claude mcp get chrome-devtools >/dev/null 2>&1; then say "  chrome-devtools MCP: yes"; else say "  chrome-devtools MCP: -"; fi
else
  say "  claude CLI: - (cannot check MCP servers)"
fi
exit 0
