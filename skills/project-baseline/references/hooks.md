# Lefthook

One `lefthook.yml` at the repository root declares every hook. Start from `assets/lefthook.yml` and fill the three placeholders (`__FORMAT_JOBS__`, `__LINT_JOBS__`, `__TEST_JOBS__`) from `references/stacks.md`; delete a placeholder comment that ends up with nothing under it.

## Installing lefthook

Lefthook is a single Go binary and does not need Node. Pick the method that matches how the project already installs its tools, so a new contributor does not need a second package manager. Checked against lefthook.dev/install in December 2026 (current major: 2); confirm the version there.

| Project                       | Install                                                                                                                                                             | Per-clone activation              |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| Go                            | `go install github.com/evilmartians/lefthook/v2@vX.Y.Z` (needs a recent Go; or `go get -tool github.com/evilmartians/lefthook/v2`)                                  | `sh scripts/git-hooks/install.sh` |
| Node (npm, pnpm, bun, yarn)   | dev dependency `lefthook`; add `"prepare": "sh scripts/git-hooks/install.sh"` so installs activate the hooks. pnpm also needs `lefthook` in `onlyBuiltDependencies` | automatic on install              |
| Python                        | `uv add --dev lefthook` or `pipx install lefthook`                                                                                                                  | `sh scripts/git-hooks/install.sh` |
| Anything else, or no code yet | `uv tool install lefthook==X.Y.Z`, `brew install lefthook`, `snap install --classic lefthook`, `mise use lefthook@latest`, or the release binary                    | `sh scripts/git-hooks/install.sh` |

Put the chosen command in `scripts/git-hooks/install.sh` in place of `__LEFTHOOK_INSTALL__`, and in the README's setup section.

A `lefthook` found on PATH may belong to another project (a `node_modules/.bin` that leaked into the shell). Check `which lefthook` and install a real one when it does.

Lefthook skips a pre-commit job that has no staged files to work on, so guards cannot be tested with `git commit --allow-empty`; stage a real file.

`lefthook install` writes small launcher scripts into `.git/hooks`. A `core.hooksPath` left over from an older setup makes git ignore them; `install.sh` unsets the known ones. If the repo used another path, add it to that `case`.

## How the template is laid out

- **`pre-commit`**: the merge guard, then formatters (each `stage_fixed: true`), then a parallel `checks` group with the secret scan, conflict markers, linters and type checks. Formatters run first and alone because they rewrite files the checks then read.
- **`pre-merge-commit`** and **`commit-msg`**: the merge guard and the conventional-commit check.
- **`pre-push`**: `piped: true` stops at the first failure, so order the jobs fast to slow: the instant guard, then audits (fallow), then the affected tests. Each is a `script` job in `.lefthook/pre-push/` with `use_stdin: true`, because git hands the pushed refs on stdin.
- **`post-merge`**: reinstall dependencies when a pull changed a lockfile (`install-on-lockfile-change.sh` knows the usual lockfiles), so nobody runs the hooks or the app against stale dependencies.

## Writing jobs

```yaml
- name: format-go
  glob: '**/*.go'
  run: gofmt -w {staged_files}
  stage_fixed: true
```

- `glob` limits a job to the staged files that match; with none staged, the job is skipped. `exclude` takes a list of globs to leave out.
- `{staged_files}` in pre-commit, `{push_files}` in pre-push, `{1}` for a hook's first argument (the message file in `commit-msg`).
- Keep each job fast enough that nobody reaches for `--no-verify`: seconds in pre-commit, and in pre-push only the tests the change can affect when the full suite takes minutes. CI runs everything.
- Put anything longer than one command in a script file under `scripts/git-hooks/`. Inline multi-line `run: |` blocks break on Windows.
- Tools that cannot take a file list (a type checker, `go vet`) run on the affected package or the project and use `glob` only to decide whether to run.

Prefer "new problems only" for every check that can run on existing code: fallow's audit gate, the typecheck baseline, `golangci-lint --new-from-rev`, React Doctor's `--scope lines`. A check that blocks on the backlog gets switched off.

Validate the file before relying on it: `lefthook validate`, then `lefthook run pre-commit` with something staged.
