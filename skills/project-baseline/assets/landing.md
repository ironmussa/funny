# Landing work on __DEFAULT_BRANCH__

How a finished branch reaches `__DEFAULT_BRANCH__`, and the words the user uses to ask for it. `__DEFAULT_BRANCH__` is linear: it never gets a merge commit.

## From ticket to `__DEFAULT_BRANCH__`

Work is tracked as tickets on the issue tracker (`docs/agents/issue-tracker.md`), written with the Matt Pocock skills: `to-tickets` breaks a spec into tickets with native blocking links, and `triage` prepares incoming issues. The user launches both. One ticket is one branch and one pull request:

1. **Pick a ready ticket**: open, labelled `ready-for-agent`, every ticket that blocks it closed, and no assignee. Claim it with `gh issue edit <number> --add-assignee @me`.
2. **Branch** from an up-to-date `__DEFAULT_BRANCH__`: `<type>/<ticket number>-<slug>`, for example `feat/18-openapi-contract`; `<type>/<slug>` for work without a ticket.
3. **Implement** with the `implement` skill, which only the user can launch: `/mattpocock-skills:implement #<number>`. It uses the `tdd` skill where it can, at the seams agreed for the ticket, and finishes with the `code-review` skill. For a bug, start with the `diagnosing-bugs` skill.
4. **Tick the boxes** of the ticket that were verified: its acceptance criteria, and the user stories it covers when it lists them. Edit the body with `gh issue view <number> --json body --jq .body`, then `gh issue edit <number> --body-file -`.
5. **"open PR"** (below).

A ticket too big for one pull request is split: the intermediate pull requests say `Part of #<number>`, the last one `Closes #<number>`.

## The three requests

| The user says | Do this                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------ |
| **"land"**    | Integrate the branch into the LOCAL `__DEFAULT_BRANCH__`. Do not push.                           |
| **"publish"** | Push the local `__DEFAULT_BRANCH__` to `origin/__DEFAULT_BRANCH__`, then watch its CI.           |
| **"open PR"** | Push the branch and open a pull request, merged with a squash. Do not touch local `__DEFAULT_BRANCH__`. |

"land and publish" is both, in that order. When the request is not one of these ("merge it", "ship it"), ask which one is meant before touching `__DEFAULT_BRANCH__`.

### land (integrate locally)

1. Run the project's checks on the branch (tests, lint, type check of whatever the branch touches).
2. Run the `code-review` skill against `__DEFAULT_BRANCH__`, naming the ticket (`#<number>`) when there is one so its spec check reads it, and fix what it reports.
3. Choose the method, unless the user named one ("land with squash"):
   - **Fast-forward** when every commit of the branch is one topic with a final message: `git rebase __DEFAULT_BRANCH__` on the branch, then `git switch __DEFAULT_BRANCH__ && git merge --ff-only <branch>`.
   - **Squash** when the branch has work-in-progress or fixup commits, or is one logical change: `git switch __DEFAULT_BRANCH__ && git merge --squash <branch>`, then `git commit` with the final message.
4. Never `git merge <branch>` without `--squash` or `--ff-only`: the hook refuses the merge commit.
5. Delete the landed branch (`git branch -D <branch>` after a squash, `-d` after a fast-forward).

### publish (push)

1. `git pull --rebase` on `__DEFAULT_BRANCH__` (`pull.rebase` is set to `true` by the installer), so the local commits go on top of what others pushed.
2. `git push origin __DEFAULT_BRANCH__`. Do not skip the pre-push hook.
3. Watch the CI of the pushed commit (`gh run list --branch __DEFAULT_BRANCH__ --commit <sha>`) and report the result.
4. **When that CI fails, revert first**: `git revert <sha>`, push, then investigate on a branch. Do not push more commits on top of a red `__DEFAULT_BRANCH__`.

Publish at least once a day. The longer commits stay local, the more conflicts the rebase finds.

### open PR (pull request)

1. Run the `code-review` skill against `__DEFAULT_BRANCH__`, naming the ticket (`#<number>`), and fix what it reports. Skip it only when `implement` ran it in this same session and nothing was committed since; review again anything committed later, CI fixes included.
2. Push the branch.
3. Write the body with the `pr` skill, following the repository's pull request template, with `Closes #<ticket>` (or `Part of #<ticket>` for an intermediate pull request).
4. `gh pr create`. The title is a conventional commit: GitHub only allows squash merges here, and the squash commit takes the pull request's title.
5. Wait for CI; fix what fails on the branch, and run `code-review` on those fixes.__PR_BOT_STEP__
6. `gh pr merge --squash --delete-branch`. `Closes #<ticket>` closes the ticket, which unblocks the tickets it was blocking.

__REVIEW_NOTE__ Use "open PR" for tickets: the pull request keeps the record, gives CI a run on the branch before the merge and closes the ticket. Small changes without a ticket (documentation, configuration) can go through "land" and "publish".

## Commit messages

The subject line is a conventional commit: `type(scope): description`, with type one of `feat`, `fix`, `chore`, `docs`, `style`, `refactor`, `test`, `ci`, `build`, `perf`, `revert`. The `commit-msg` hook refuses anything else.

## Setup per clone

```sh
sh scripts/git-hooks/install.sh
```

It installs the hooks declared in `lefthook.yml` and sets `pull.rebase=true` and `fetch.prune=true` in the clone's local config.

## What enforces it

| Rule                                     | Where                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------ |
| No merge commit made on `__DEFAULT_BRANCH__` | `scripts/git-hooks/no-merge-on-default.sh` (`pre-merge-commit` and `pre-commit`) |
| No merge commit pushed to `__DEFAULT_BRANCH__` | `.lefthook/pre-push/direct-push-guard.sh` (`pre-push`)                    |
| Conventional commit subject              | `scripts/git-hooks/conventional-commit.sh` (`commit-msg`)                      |
| No secret committed                      | `scripts/betterleaks.sh --staged` (`pre-commit`) and the CI secrets job           |
| Pull requests only merge with a squash   | GitHub repository settings: merge commits and rebase merges disabled           |
| Linear history, no force push, no delete | GitHub ruleset "__DEFAULT_BRANCH__ linear history", with no bypass for anyone  |

__REQUIRED_CHECKS_NOTE__
