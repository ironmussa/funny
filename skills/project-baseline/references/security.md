# Security

## Secrets: betterleaks

Betterleaks (github.com/betterleaks/betterleaks) scans for committed credentials. It runs in two places: on the staged changes in `pre-commit`, so a secret never enters history, and in CI on the whole checkout plus the commits of a pull request, which catches a clone without hooks and a secret that a later commit removed again.

The project runs it through `scripts/betterleaks.sh` (from `assets/betterleaks.sh`). The script downloads one pinned release into the user's cache directory, checks it against a SHA-256 written in the script, and runs it with the project's config. Nobody installs anything by hand, and the hook and CI use the same binary: `--staged` for the hook, no argument for the whole checkout, `--since <ref>` for a pull request's commits, `--history` for every commit.

**The pin is 1.10.1, and that is deliberate.** Version 2.0.2 (released December 2026) rewrote the command line and has no way to scan only the staged changes: `--pre-commit` and `--staged` are gone, and `dir` became `fs`. Before moving the pin, download the candidate, read `betterleaks git --help`, and confirm a staged-only scan exists. To change the version, update `VERSION` and the four checksums from that release's `checksums.txt` (`gh release download v<version> -R betterleaks/betterleaks -p checksums.txt`).

The script passes `--config` explicitly, because betterleaks does not load a config from the scanned repository on its own, and `--redact`, which keeps the secret itself out of terminal and CI logs.

Create `.betterleaks.toml`:

```toml
# betterleaks configuration. The built-in rules apply.
# Before allowing a path or a value, make sure the finding is not a real secret.
[extend]
useDefault = true
```

Then scan the whole repository once, including history. Triage every finding with the user:

- **A real secret**: it is compromised from the moment it was pushed. The fix is to revoke and rotate it; removing it from the file does not help, and rewriting history is a separate decision for the user. Do not print the value.
- **A placeholder or test fixture**: allow it narrowly, by rule and path or by exact value, in `.betterleaks.toml`, or with an inline `betterleaks:allow` comment on that line. Never allow a whole directory for all rules.

To prove the hook, stage a file holding a syntactically valid but fake provider token (a made-up AWS access key id works: `AKIA` followed by sixteen uppercase letters and digits, with a fake secret key beside it), try to commit, see the refusal, and delete the file. If the generic example is not caught, try another provider's format before concluding the hook is broken, and never use a real credential for the test.

## Vulnerable dependencies

| Stack                         | Tool                                                                         | Where                      |
| ----------------------------- | ---------------------------------------------------------------------------- | -------------------------- |
| Go                            | `govulncheck ./...` (reports only vulnerabilities the code actually reaches) | CI, and pre-push when fast |
| Node                          | the audit of the package manager that owns the lockfile                      | CI                         |
| Python                        | `pip-audit`                                                                  | CI                         |
| Rust                          | `cargo audit`                                                                | CI                         |
| Several, or none of the above | `osv-scanner` on the lockfiles                                               | CI                         |

These run in CI on every push and on a weekly schedule, because a dependency becomes vulnerable without any commit. They do not belong in pre-commit: they need the network and their result does not depend on the staged change. When a finding has no fixed release yet, record the exception with its advisory id and the reason next to the command, so it gets removed later.

Dependabot (in `github.md`) is the other half: it opens the pull requests that fix what these report.

## Code review

The `code-review` skill (Matt Pocock) is the code review, before "land" and before "open PR" (`docs/agents/landing.md`). In `assets/landing.md`, fill the placeholders for the case without a review bot:

- `__PR_BOT_STEP__`: empty.
- `__REVIEW_NOTE__`: the sentence below, as it is.

  > The `code-review` skill is the only code review in this repository, in "land" and in "open PR" alike; no bot reviews pull requests.

## Optional, on request

- **CodeRabbit** (a GitHub app that reviews pull requests). Not part of the baseline: offer it in the plan as a question. Before adding it, check the organization's plan: on the free plan it only writes pull request summaries and never reviews code (found in December 2026, when a pull request showed "on CodeRabbit Free, which includes PR summaries. Ask your admin to upgrade for code reviews."), and its check still turns green. If the user wants it and the plan reviews code:
  1. The app is installed on the organization or account by an owner (github.com/apps/coderabbitai); this skill does not install it. Check with `gh api 'orgs/<org>/installations' --jq '.installations[].app_slug'` (needs org admin; for a personal account, `gh api user/installations`).
  2. `.coderabbit.yaml` at the repository root, from `assets/coderabbit.yaml`: set `language`, extend `path_filters` with generated and vendored paths, and add `path_instructions` for rules a reviewer could not guess.
  3. In `assets/landing.md`, `__PR_BOT_STEP__` becomes ` Also wait for the CodeRabbit review and address it.`, and `__REVIEW_NOTE__` says that CodeRabbit reviews pull requests only, so "land" relies on the `code-review` skill alone.

  Prove it on the first pull request: the review must contain comments on the code, not only a summary.

## Optional, on request

- **Static analysis** beyond the linters: CodeQL (free on public repositories) or Semgrep in CI.
- **Containers and infrastructure files**: `trivy config .` and `trivy image <image>` in CI when the project ships images.
