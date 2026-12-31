# Format, lint, types and tests, by stack

For each stack present: the default tools, the lefthook jobs, and what CI runs. Defaults apply only where the project has not chosen already. Tool names are stable; **flags and versions are not**, so confirm each command with `--help` and pin the version you tested. Stacks not listed here follow the same pattern: one formatter that rewrites, one linter that blocks, the compiler or type checker, tests on push.

In every stack the hook checks staged files or the affected package, and CI checks everything.

## Go

| Purpose         | Tool                                    | Notes                                                                                                 |
| --------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Format          | `golangci-lint fmt` (gofmt, goimports)  | rewrites; `stage_fixed: true`                                                                         |
| Lint            | `golangci-lint` v2 with `.golangci.yml` | standard set plus `gosec`, `revive`, `errorlint`, `bodyclose`, `noctx`, `dupl`, `gocyclo`, `misspell` |
| Types           | the compiler                            | covered by lint and tests                                                                             |
| Tests           | `go test -race ./...`                   | pre-push and CI                                                                                       |
| Vulnerabilities | `govulncheck ./...`                     | pre-push and CI, see `security.md`                                                                    |
| Generated code  | `go generate` + `git diff --quiet`      | when code is generated (an OpenAPI server, for example)                                               |

**One Go version, exact, in one place.** Pin it with a `toolchain goX.Y.Z` line in `go.mod`; every other place reads it from there:

- `actions/setup-go` with `go-version-file: go.mod` honours the `toolchain` line.
- The official `golang` images set `GOTOOLCHAIN=local` and **ignore** the `toolchain` line, so a `Dockerfile` must use the full version (`ARG GO_VERSION=X.Y.Z`, `FROM golang:${GO_VERSION}-...`). Add a CI step that fails when the Dockerfile's `GO_VERSION` or the CI's own `go env GOVERSION` differs from that line.
- Found in December 2026: a `go 1.26.0` line alone made CI install 1.26.0, and `govulncheck` failed on standard library fixes that shipped in 1.26.12.

**One linter version.** Pin `golangci-lint` to an exact version, the same in the hooks and in CI. Look up the current one before you write it.

Hooks:

- pre-commit: `golangci-lint fmt {staged_files}` with `stage_fixed: true`; `golangci-lint run --new-from-rev=HEAD ./...` in the `checks` group (new issues only); the generated-code check when there is generated code.
- pre-push (script jobs, so CI can call the same files): `go-test.sh` (`go test -race ./...`) and `govulncheck.sh` (`go run golang.org/x/vuln/cmd/govulncheck@vX.Y.Z ./...`).

**Tests that need a service** (Valkey, Postgres): testcontainers, started once in `TestMain` and terminated there (call `TerminateContainer` even when `Run` returned an error, since it can return a container with the error). Pull the image from outside Docker Hub. In CI set `TESTCONTAINERS_RYUK_DISABLED=true`: Ryuk, testcontainers' cleanup container, comes from Docker Hub, and the runner is discarded anyway.

## TypeScript / JavaScript

Read `references/typescript.md`. In short: oxlint and oxfmt proposed as the linter and formatter (or `bun lint` and `bun fmt` on Bun), with the anti-slop rules and `@shadcn/lint` with shadcn, fallow always (dead code, duplication, complexity, cycles, architecture boundaries), React Doctor always when the project uses React, `tsc` with a baseline, affected tests on pre-push.

## Python

| Purpose         | Tool                                                                   |
| --------------- | ---------------------------------------------------------------------- |
| Format          | `ruff format`                                                          |
| Lint            | `ruff check --fix` (select at least `E`, `F`, `I`, `B`, `UP`, `S`)     |
| Types           | `pyright` or `mypy`, whichever the project has; `pyright` when neither |
| Tests           | `pytest`                                                               |
| Vulnerabilities | `pip-audit` or `osv-scanner`                                           |

Configuration goes in `pyproject.toml`. Use `uv run` when the project uses uv.

## Rust

`cargo fmt` (format), `cargo clippy --all-targets -- -D warnings` (lint), `cargo test` (tests), `cargo audit` or `cargo deny check` (vulnerabilities).

## PHP

`pint` or `php-cs-fixer` (format), `phpstan` (lint and types), the project's `phpunit` or `pest` (tests), `composer audit` (vulnerabilities).

## Present in most repositories

| Files                    | Tool                                                                                       | Job                                               |
| ------------------------ | ------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| Shell scripts            | `shellcheck`, and `shfmt -w` for format                                                    | `glob: '**/*.sh'`                                 |
| Dockerfiles              | `hadolint`, as the pinned binary (`assets/tools/hadolint.sh`)                              | `glob: '**/Dockerfile*'`; CI runs the same script |
| GitHub Actions workflows | `actionlint` (syntax, expressions) and `zizmor` (injection, permissions, unpinned actions) | `glob: '.github/workflows/*.{yml,yaml}'`          |
| Markdown, YAML, JSON     | the project's formatter (oxfmt, Prettier or Biome) when one exists                         | do not add a formatter only for docs              |

`shellcheck` and `actionlint` are worth adding to any repository that got hook scripts and a workflow from this skill, since those are now code the project owns.

## Tests in pre-push

Create `.lefthook/pre-push/affected-tests.sh` with the project's test command and add it as a `script` job with `use_stdin: true`, last in pre-push (after the guard and any audit), so the slowest step runs only when the fast ones passed. For Go, map the changed files to their packages and run `go test` on those. When the suite takes more than about a minute, run only what the pushed commits can affect and leave the full suite to CI; a slow pre-push gets skipped, and then it protects nothing. When the project has no tests yet, leave the job out and say so in the report.
