# Landing work on master

How a finished branch reaches `master`, and the words the user uses to ask for it. `master` is linear: it never gets a merge commit.

## The three requests

| The user says               | Do this                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------ |
| **"aterriza"** / "land"     | Integrate the branch into the LOCAL `master`. Do not push.                                 |
| **"publica"** / "publish"   | Push the local `master` to `origin/master`, then watch its CI.                             |
| **"abre PR"** / "open a PR" | Push the branch and open a pull request into the merge queue. Do not touch local `master`. |

"aterriza y publica" is both, in that order. When the request is not one of these, ask which one is meant before touching `master`.

### aterriza (land locally)

Run it in the main checkout, which stays on `master`. Other threads leave uncommitted changes there: do not stash, revert or commit them.

1. Run `bun run lint` and `bun run typecheck` on the branch.
2. Choose the method, unless the user named one ("aterriza con squash"):
   - **Fast-forward** when every commit of the branch is one topic with a final message: `git rebase master` in the worktree, then `git merge --ff-only <branch>` in the main checkout.
   - **Squash** when the branch has work-in-progress or fixup commits, or is one logical change: `git merge --squash <branch>`, then `git commit` with the final message.
3. Never `git merge <branch>` without `--squash` or `--ff-only`: the hook refuses the merge commit.
4. Remove the worktree and the branch through funny, not `git worktree remove`.

### publica (publish)

1. `git pull --rebase` in the main checkout (`pull.rebase` is set to `true` there). The factory merges into `origin/master` all day, so the local commits go on top of what it merged.
2. `git push origin master`. The pre-push hooks run the fallow audit and the affected tests. Do not skip them.
3. Watch the CI of the pushed commit (`gh run list --branch master --commit <sha>`) and report the result.
4. **When that CI fails, revert first**: `git revert <sha>`, push, then investigate on a branch. The factory builds its pull requests on `master`, so a red `master` stops its merge queue. Do not push more commits on top of a red `master`.

Publish at least once a day. The longer commits stay local, the more conflicts the rebase finds.

### abre PR (open a pull request)

Push the branch, write the body with the `pr` skill, `gh pr create`, then `gh pr merge --auto --squash`. The merge queue squashes the branch into one commit.

## Work that is kept, not landed

Work that is not going to `master` now is a tag, not a branch, so it is never among the branches to land:

| Tag                 | Meaning                                                      |
| ------------------- | ------------------------------------------------------------ |
| `experiment/<name>` | Paused: it works or is promising, and may be taken up again. |
| `archive/<name>`    | Closed: rejected, or replaced by something else.             |

- "aterriza todo" and "publica" never include them. Take one up only when the user names it: `git switch -c <branch> experiment/<name>`.
- To keep a branch this way: `git tag -a experiment/<name> <branch> -m "<date and why it is paused>"`, check the tag, then delete the branch.
- A tag stays local until the user asks to push it: the repository is public.

## What must go through a pull request

Open a pull request, and say why, even when the user said "aterriza" or "publica", when the change touches:

- the database schema or a migration (`packages/shared/src/db/`, `packages/server/src/db/`);
- authentication (`packages/shared/src/auth/`, the `auth.ts` middlewares, `packages/server/src/lib/auth.ts`);
- runner isolation and scope (`services/runner-access/`, `runner-scope.ts`, `data-scope.ts`, `runner-data-operations`);
- the factory's merge logic (`services/factory/landing/`) or its configuration (`.funny/**`, `.funny.json`).

The pre-push hook refuses a direct push to `master` that changes those paths. The list is `SENSITIVE` in `scripts/git-hooks/direct-push-guard.sh`: change it there. Set `FUNNY_DIRECT_PUSH=1` for one push only when the user, in that request, asked for a direct push of those paths.

Also suggest a pull request, without refusing, for a change of more than about 800 lines or one that spans several packages.

## What enforces it

| Rule                                      | Where                                                                                       |
| ----------------------------------------- | ------------------------------------------------------------------------------------------- |
| No merge commit made on `master`          | `scripts/git-hooks/no-merge-on-master.sh` (`pre-merge-commit` and `pre-commit`)             |
| No merge commit pushed to `master`        | `scripts/git-hooks/direct-push-guard.sh` (`pre-push`)                                       |
| Sensitive paths go through a pull request | `scripts/git-hooks/direct-push-guard.sh` (`pre-push`)                                       |
| Linear history, no force push, no delete  | GitHub ruleset "master linear history", with no bypass for anyone                           |
| Merge queue and required checks           | GitHub ruleset "master merge queue"; the admin bypass is what allows the direct push at all |

The admin bypass skips the merge queue and the required checks only. If a second person starts to push to this repository, keep the bypass for emergencies and send everything through the queue.
