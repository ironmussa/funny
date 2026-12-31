---
name: project-baseline
description: Set up or audit the baseline engineering configuration of a repository - linear git history with squash-only merges on GitHub, the "land" / "publish" / "open PR" workflow, lefthook git hooks, formatters and linters for the project's stack (oxlint and oxfmt, or bun lint and bun fmt, with the anti-slop rules for TypeScript), fallow codebase and architecture checks, React Doctor for React, type checking with a baseline, betterleaks secret scanning, dependency vulnerability scanning, the code-review skill as the review step (CodeRabbit only on request), a CI workflow, the agent docs the Matt Pocock skills expect, the Chrome DevTools MCP agents use to drive the user's browser, and the funny `.funny.json` that makes each agent worktree usable (env files, ports, setup commands, sparse checkout). Use this whenever the user wants to bootstrap, configure, harden or standardize a project or repo ("set up this project", "configure the repo", "add linters / hooks / lefthook / secret scanning", "make main linear", "squash only", "same setup as my other projects"), starts a new repository, or asks what a repo is missing - even if they only name one of these pieces.
---

# Project baseline

Bring a repository to a known-good baseline: history that stays linear, checks that run before code leaves the machine, and the same checks again in CI. The work is mostly configuration that already exists as templates in this skill; the judgment is in fitting it to the project in front of you without breaking what is already there.

The flow is **detect, plan, confirm, apply, prove**. Do not skip the last step: a hook that was never triggered is a hook nobody knows works.

## 1. Detect

Run the detector from inside the repository. It is read-only.

```sh
sh <skill-dir>/scripts/detect.sh
```

It reports the default branch, the GitHub settings and your permission on the repo, which stacks are present, what is already configured, and which tools are installed. Read the configuration files it lists before planning: the project may already have a linter, a hook manager or a CI job that does part of this.

Two principles come from that:

- **Adopt what the project already uses**, with one exception. Never run two tools for the same job side by side. The exception is TypeScript, where the plan always proposes the oxc linter and formatter (`oxlint`/`oxfmt`, or `bun lint`/`bun fmt` on Bun); when the project has ESLint or Prettier, that switch is a line in the plan the user decides on (see `references/typescript.md`).
- **Some checks are not a choice.** fallow on every TypeScript or JavaScript project, and React Doctor on every project that uses React, go in the plan as **add**, not as a question.
- **Make it safe to run twice.** Everything already in place is left alone and reported as "already done". This is also what makes the skill useful as an audit of an existing repo.

A repository with no code yet gets the stack-independent parts only (sections A to D of the plan below, plus H when the user works with funny). Say that the linters come when the first code does, and do not guess a stack.

## 2. Plan and confirm

Show the plan as one checklist grouped as below, each line marked **add**, **change** or **already done**, and name every tool you intend to install. Then ask once whether to proceed. Separate the GitHub group visibly and ask about it explicitly: those settings apply to everyone with access to the repository, and the ruleset cannot be bypassed afterwards, even by an admin. If the user is not an admin of the repo, list the GitHub changes as something to hand to an admin and carry on with the rest.

| Group                                          | What                                                                                                              | Reference                                          |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| A. Agent docs                                  | `AGENTS.md` landing section, `docs/agents/landing.md`; check the Matt Pocock setup and the Chrome DevTools MCP    | below                                              |
| B. Local git                                   | `.gitattributes`, `.editorconfig`, `.gitignore` for the stack, hook scripts, `install.sh`                         | below                                              |
| C. Lefthook                                    | `lefthook.yml` with the hooks of groups B, E and F, plus the post-merge reinstall                                 | `references/hooks.md`                              |
| D. GitHub                                      | squash-only, ruleset, secret scanning, Dependabot, PR template, labels                                            | `references/github.md`                             |
| E. Format, lint, types, tests, codebase health | per stack; TypeScript has its own reference                                                                       | `references/stacks.md`, `references/typescript.md` |
| F. Security and review                         | betterleaks, dependency vulnerabilities, the review step (CodeRabbit only on request)                             | `references/security.md`                           |
| G. CI                                          | one workflow that runs the same checks as the hooks                                                               | `references/ci.md`                                 |
| H. funny worktrees                             | `.funny.json`: `.env` copies, ports, `postCreate` setup, queues, sparse checkout (when the user works with funny) | `references/funny.md`                              |

Read a reference file when you reach its group, not before.

## 3. Apply

Work on a branch (`chore/project-baseline`) unless the repository has no commits yet, so the change can be reviewed and landed as one commit.

### A. Agent docs

- Copy `assets/landing.md` to `docs/agents/landing.md`, replacing `__DEFAULT_BRANCH__`. It describes the whole path from ticket to the default branch with the Matt Pocock skills, so it assumes their setup (below). Replace `__REQUIRED_CHECKS_NOTE__` with what is true for this repo (see "Required checks" in `references/github.md`), and `__PR_BOT_STEP__` and `__REVIEW_NOTE__` as "Code review" in `references/security.md` says.
- Add a "Landing work on `<branch>`" entry to the `## Agent skills` section of `AGENTS.md` (create the file and section if missing; use `CLAUDE.md` instead when the project only has that). Two sentences and a pointer to the guide: the agent reads `AGENTS.md` every session and the guide only when it lands something. Name no individual skills or steps there: the guide is the one place they live, so they cannot drift apart.
- The words are **"land"**, **"publish"** and **"open PR"**. They exist so that "merge it" never has to be guessed: each word names exactly one outcome.
- **Matt Pocock skills drive the workflow.** Wherever one of them does a job, the guide and the templates point to it instead of describing a process of their own:
  - `to-tickets` (spec into tickets with native blocking links) and `triage` (incoming issues) feed the tracker;
  - `implement` (user-launched, one ticket), with `tdd` inside it, builds a ticket; `diagnosing-bugs` starts a bug;
  - `code-review` reviews a branch against the default branch before "land" and before "open PR";
  - `pr` writes the pull request body, and `assets/pull_request_template.md` has its sections.

  Two of the plugin's skills overlap with this baseline and are not used: `setup-pre-commit` installs Husky, and lefthook owns the hooks here (two hook managers means one silently does not run); `git-guardrails-claude-code` blocks `git push`, which "publish" needs. If the user wants guardrails, block only the destructive commands (`reset --hard`, `clean -f`, force push) and leave `push` allowed.

- **Matt Pocock setup.** The plugin is installed per user and its repo setup is a command only the user can run. If `docs/agents/issue-tracker.md` is missing, ask the user to run `/mattpocock-skills:setup-matt-pocock-skills` and continue with the rest meanwhile; do not write those files yourself, because that command asks questions whose answers belong to the user. Do not create `GLOSSARY.md` or `docs/adr/` up front either: those skills create them when a term or a decision is actually settled, and an empty glossary teaches nothing.

- **Chrome DevTools MCP.** Agents drive the user's real Chrome through it: dashboards behind a login, forms with dropdowns, pages behind Turnstile or another bot check, which a headless browser fails and desktop accessibility on Wayland cannot fill. It is per user, not per repo. When `detect.sh` reports it missing, put it in the plan as **add**, and install it once the user confirms, since it gives the agent their browser:
  ```sh
  claude mcp add --scope user chrome-devtools -- npx -y chrome-devtools-mcp@latest --autoConnect
  ```
  `--autoConnect` attaches to the Chrome the user already has open, with their sessions; it needs remote debugging allowed once in `chrome://inspect/#remote-debugging`. The tools load from the next session on. Use `CLAUDE_CONFIG_DIR` when the user runs Claude Code with a non-default config directory.

### B. Local git

- Copy `assets/git-hooks/*` to `scripts/git-hooks/`, `assets/lefthook-pre-push/*` to `.lefthook/pre-push/` and `assets/betterleaks.sh` with `assets/tools/pinned-tool.sh` (which it uses) to `scripts/`, replacing `__DEFAULT_BRANCH__` in each. Leave out `fallow-audit.sh` (both copies) when the project has no TypeScript or JavaScript. The remaining placeholder, `__LEFTHOOK_INSTALL__`, is filled in group C.
- Track every script that lefthook runs as executable: `git add --chmod=+x scripts/git-hooks/*.sh .lefthook/*/*.sh scripts/*.sh`. Lefthook sets the executable bit on script jobs when it runs them, so a script tracked as `644` shows up as a local change after the first push. In the prove step, check that `git status` is clean after a pre-push ran.
- `.editorconfig` from `assets/editorconfig` when missing. `.gitattributes` with `* text=auto eol=lf` when missing. `.gitignore`: add what the stack needs (build output, dependency folders, `.env`, editor folders); never remove a line.
- If the repo has older plain hooks (`core.hooksPath` pointing at a hooks folder, husky, pre-commit), move their checks into `lefthook.yml` and remove the old wiring in the same change. Two hook managers means one of them silently does not run.

### C to G

Follow the reference files. In every group:

- **Look versions and flags up now; do not write them from memory.** These tools change their commands between major versions (betterleaks 1 and 2 differ, as do golangci-lint 1 and 2). Run `<tool> --help`, or read the tool's install page, and pin the version you verified. The references say where each fact was last checked and what to confirm.
- **Hooks check what is being committed, not the whole repository, and block only new problems.** Turning a linter on in an existing codebase surfaces a backlog. Use each tool's "new only" mode (fallow's audit gate, the typecheck baseline, `--new-from-rev`, `--scope lines`), report the size of the backlog to the user, and leave fixing it to a separate change. A setup commit that also reformats four hundred files cannot be reviewed.
- **CI never pulls from Docker Hub.** In December 2026 GitHub runners failed anonymous Docker Hub pulls repeatedly (`failed to fetch oauth token`, `authentication required`). Tools run as pinned release binaries from GitHub with a checked SHA-256 (`assets/tools/pinned-tool.sh`, as `scripts/betterleaks.sh` and `assets/tools/hadolint.sh` do), and test images come from a registry other than Docker Hub (the official image on Amazon ECR Public or GHCR). Docker Hub images are fine for local `compose` only.
- **A check that cannot run must fail, not pass.** When a tool is missing on a developer's machine the hook says how to install it and refuses. A secret scan that skips itself is indistinguishable from one that found nothing.

Finish by running `sh scripts/git-hooks/install.sh` in the user's clone.

### H. funny worktrees

Follow `references/funny.md`. Write `.funny.json` from what the project actually needs (its install command, the `.env` files and ports its dev servers read), never a copy of another repo's. funny reads the file from the main checkout and ignores all of it when one field has the wrong type, so give it its `$schema`, validate it and run its `postCreate` commands in a throwaway worktree before committing.

## 4. Prove it

Trigger each guard on purpose and show the user the refusals. Nothing here is pushed.

Two things make these tests mean something, both learned the hard way:

- **Commit the baseline first, then test, and never `git stash` around a test.** The hooks read `lefthook.yml` and the scripts from the working tree. Stash them away and every hook passes with nothing to run, so the "refused" commit goes through.
- **After each attempt, check that `HEAD` did not move** instead of reading the hook's output. If it moved, the guard failed: remove the commit before going on.

The commit-message, secret, conflict-marker and formatter tests run in the user's clone on the baseline branch. The merge and push tests need the default branch with the new hooks on it, which the user's clone does not have until the baseline lands, so run those in a scratch clone under `/tmp` (clone, `git switch -C <default> <baseline-branch>`, run `install.sh`, push to a bare repository beside it) and delete it afterwards.

| Guard                        | How to trigger it                                                                                                                                                            | Expected                               |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Commit message               | `git commit --allow-empty -m "bad message"`                                                                                                                                  | refused                                |
| Merge commit                 | scratch clone, on the default branch: `git merge --no-ff <branch>`                                                                                                           | refused; `git merge --abort`           |
| Merge commit pushed          | scratch clone: make one with `LEFTHOOK=0`, then push the default branch                                                                                                      | refused                                |
| Secret                       | stage a file containing a fake provider token (see `references/security.md`), commit                                                                                         | refused; delete the file               |
| Formatter / linter           | stage a badly formatted file of the stack                                                                                                                                    | reformatted and re-staged, or refused  |
| Debug statement (TypeScript) | stage a source file with `console.log(1)`                                                                                                                                    | refused by the linter                  |
| fallow                       | stage a new file that exports a function nothing imports                                                                                                                     | refused                                |
| Type error                   | stage a `.ts` file with `const n: number = 'x'`                                                                                                                              | refused; the baseline does not list it |
| React Doctor (React)         | stage a component that breaks a rule React Doctor reports as an error (for example a hook called inside a condition)                                                         | refused                                |
| Lockfile reinstall           | scratch clone: pull a commit that changes the lockfile                                                                                                                       | the install runs                       |
| `.funny.json`                | funny's `check-funny-config.ts` (or `jq empty` and the editor's `$schema` diagnostics), then the `postCreate` commands twice in a throwaway worktree (`references/funny.md`) | no error; both runs succeed            |
| GitHub settings              | read them back with `gh api` (commands in `references/github.md`)                                                                                                            | match the plan                         |
| CI                           | after "publish" or "open PR", `gh run list`                                                                                                                                  | the workflow ran                       |

Then report in three short lists: **applied** (and proven), **already in place**, and **left for the user** (things only they can do: run the Matt Pocock setup, enable a paid GitHub feature, fix the lint backlog). State plainly anything you configured but could not prove, such as a ruleset you had no pull request to test against.

Commit with a conventional message (`chore(repo): project baseline ...`) and stop there. Landing or publishing is the user's call, with the words this skill just installed.
