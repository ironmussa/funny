# The factory's regression proof

The server-run issue factory (the factory in a project's settings) does not merge a pull request
on green CI alone. Before it merges, it proves that the pull request's tests catch the bug it
fixes: the changed test files must **pass on the pull request's head** and **fail on the commit
the pull request branched from**. A test that passes on both proves nothing, and the factory does
not merge on it.

Rules: [`openspec/specs/issue-factory/spec.md`](../../openspec/specs/issue-factory/spec.md).
Design: [`openspec/changes/archive/2026-11-22-factory-quality-gates/design.md`](../../openspec/changes/archive/2026-11-22-factory-quality-gates/design.md). Architecture: [openwiki/architecture/issue-factory.md](../../openwiki/architecture/issue-factory.md).

## What changes for a repository

The gate is **on by default**. A flow whose `merge` step needs the proof must say how to run the
repository's tests, and the built-in flows (`issue-to-merge`, `issue-to-pr`) cannot know that:
they ship with a `regression_proof` step **without rules**. So, until the repository has rules:

- the factory **admits no issue** into such a flow. Issues stay in the queue, and the factory
  shows the blocker _"Regression proof not configured: the flow "issue-to-merge" has no
  regression_proof rules, so it would never merge…"_;
- runs that were already in flight go on, but their `merge` step does not merge (_"Regression
  proof not configured"_) and the run waits for you.

A flow without a `merge` step (for example `issue-to-pr`, which stops at the pull request) is
never held back.

## Configure the rules

Copy the built-in flow to the repository's **default branch** as
`.funny/workflows/issue-to-merge.yaml` (start from
`packages/workflows/defaults/issue-to-merge.yaml`) and give its `regression_proof` step rules. The
factory reads flows from the default branch only, never from a run's branch, so a pull request
cannot change the rules that judge it. The copy replaces the built-in of that name, so keep it in
step with the built-in when that changes. An older copy whose prompt still says "Work on a new branch named
`{{branch}}`" works (the agent starts on that branch already), but each run logs a flow warning
until its wording matches the built-in's.

funny's own copy is [`.funny/workflows/issue-to-merge.yaml`](../../.funny/workflows/issue-to-merge.yaml).
Its step:

```yaml
- id: regression-proof
  depends_on: [pull-request]
  regression_proof:
    rules:
      - globs: ['packages/client/**/*.test.ts', 'packages/client/**/*.test.tsx']
        cwd: packages/client
        command: 'bun test --parallel {{files}}'
      - globs: ['packages/server/**/*.test.ts']
        cwd: packages/server
        command: 'bun test --isolate --timeout 20000 {{files}}'
      # … one rule per package with its own test flags …
      - globs: ['packages/**/*.test.ts', 'packages/**/*.test.tsx']
        command: 'bun test {{files}}'
    require_test: always
    exempt_labels: [docs, chore]
    timeout_ms: 600000
```

| Field             | Meaning                                                                                                                                                                                                                                                                                |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rules`           | Each changed file goes to the **first** rule whose `globs` match it. `**/` also matches no directory, so `**/*.test.ts` matches a file at the root. A `!` glob excludes what it matches (`['src/**/*.test.ts', '!**/*.browser.test.ts']`); a rule needs at least one glob without `!`. |
| `rules[].command` | Run with `sh -c`. Every `{{files}}` becomes the rule's files, each single-quoted, relative to `cwd`. Required in every command.                                                                                                                                                        |
| `rules[].cwd`     | Directory to run in, relative to the repository root (no `..`). Use it for a package with its own test configuration (`bunfig.toml`, `jest.config.*`).                                                                                                                                 |
| `support_globs`   | Changed non-test files copied to the base with the tests (fixtures, snapshots, mocks, test helpers); `!` globs exclude as in `rules`. Default: `__fixtures__`, `fixtures`, `__snapshots__`, `__mocks__`, `test-utils`, `testing`.                                                      |
| `setup_command`   | Run in each checkout before the tests, e.g. `bun install --frozen-lockfile`. Default: the head's `.funny.json` `postCreate` commands, what a thread worktree runs.                                                                                                                     |
| `require_test`    | `always` (default): an issue needs a changed test. `labels`: only issues with one of `labels`. `never`: a pull request without a test passes as `skipped`.                                                                                                                             |
| `exempt_labels`   | Issues with one of these labels need no test, whatever `require_test` says. The built-ins use `[docs, chore]`.                                                                                                                                                                         |
| `timeout_ms`      | Budget of the **whole** proof (setup and every test run of both checkouts). Default 10 minutes.                                                                                                                                                                                        |
| `change_kinds`    | Kinds of change, besides a change of behavior, that this flow proves in their own way: `tests`, `cleanup`. Default: none. See [Changes that fix no behavior](#changes-that-fix-no-behavior).                                                                                           |

Only the changed test files run, never the whole suite: the proof answers "does this test catch
this bug", CI answers "is everything else still fine".

## How the proof decides

The proof runs on the enabler's runner, outside the agent's thread, in two fresh temporary
checkouts prepared the same way (so a difference between them is the code's, not the checkout's):

1. **Head first, twice.** The pull request's head commit; every command must pass on both runs.
   A test that passes once and then fails is **flaky** and proves nothing.
2. **Base.** The commit the pull request branched from (`git merge-base origin/<default> <head>`),
   with the changed test files and support files copied in from the head. At least one command
   must **fail by an assertion** or **by a missing new module**: its test files could not load,
   every module the output reports as missing is a file the pull request adds and the base does
   not have, and the output reports no other load error. So a test of a new module imports it as
   any other test does. A run that times out, or whose test file cannot load for any other reason
   (a syntax error, a missing module the pull request does not add, a missing module the output
   does not name in a form the proof reads), is **inconclusive**; the finding names the module
   when it could be read.

A pass keeps the base's failing output as its evidence; it is stored on the run
(`factory_runs.regression_proof`) with the commands, the files and both commits.

| Result                                                                                                                                  | What happens                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pass`                                                                                                                                  | The run goes on to CI and the merge.                                                                                                                                                                                                                                                                                              |
| `skipped` (no changed test, none required)                                                                                              | The run goes on.                                                                                                                                                                                                                                                                                                                  |
| `Regression proof failed: …` (no test where one is required, tests fail on the head, flaky, pass on the base, inconclusive on the base) | The implementing agent gets the finding on its thread and fixes the test, up to the step's attempts; then the run waits for you.                                                                                                                                                                                                  |
| `Regression proof unavailable: …` (setup failed, git, time)                                                                             | No agent retry (the agent cannot fix it); the run waits for you.                                                                                                                                                                                                                                                                  |
| The runner is offline when the proof starts, starts again or runs                                                                       | The factory waits for it, up to 3 minutes each time. Back in time, the proof goes on by itself. Still away, no agent is asked: the run frees the merge lane and waits for you with _"Not proved: the runner was offline"_. Nothing is wrong with the change: bring the runner online and retry the run, and the proof runs again. |

### When the run stops at the proof

**A commit the agent did not change is not proved again.** When the agent's turn after a failed
proof leaves the pull request at the same commit, the step stops at once, whatever attempts are
left: the same commit would get the same verdict. The run waits for you with
_"Regression proof not run again: the agent changed nothing in the pull request after it
failed…"_, the verdict, and the agent's last message, which often says why no test can fail
without the change.

The same commit is still proved again when you retry the run, when its kind of change or what the
issue's labels ask for changed meanwhile, or when the earlier proof was `unavailable`.

A run stopped by a failed proof, for either reason, says whether the agent already tried to fix it
and what you can do:

- fix the test and push it to the pull request, then retry the run;
- add one of the flow's `exempt_labels` to the issue, then retry the run (not offered when the flow
  has none). It helps only when the pull request changes no test: a changed test is always proved;
- correct the run's kind of change, which the flow must allow in `change_kinds`. The run goes back
  to prove its commit by itself.

Reading a test's output to tell "cannot load" from an assertion is a heuristic (`Cannot find
module`, `SyntaxError`, …). A load error it does not recognise still counts as a failure, so read
the stored output when a proof looks too easy.

## Changes that fix no behavior

A correct fix of a flaky test, or the removal of code nobody uses, has no test that fails without
it. A flow says which of these it accepts:

```yaml
regression_proof:
  change_kinds: [tests, cleanup]
```

Triage names the kind in the run's contract, never the implementing agent, and a member with
`steer` can correct it in the run's details. The server checks it against the pull request's files
for every commit. When it does not hold, the change is proved as `behavior` and the finding says
why.

| Kind       | It holds when                                                                                                                                                     | What is proved                                                                                 |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `behavior` | Always. It is the default                                                                                                                                         | The proof above: pass on the head, fail on the base                                            |
| `tests`    | Every changed file matches `rules` or `support_globs`, at least one is a test, and no test is weakened (removed, skipped, lower coverage)                         | The changed tests pass 5 times on the head                                                     |
| `cleanup`  | No test is weakened, no lint or type-check suppression is added, their configuration does not change, and the diff of every code file that adds lines can be read | The changed tests pass twice on the head; with none, the verdict is `skipped` and it may merge |

These proofs do not show that a test catches a bug, and the check on the commit says so. The review
is told what to look at instead, and the risk class does not change.

When only tests changed for a change of `behavior`, the base with those files copied in is the
head, so the proof cannot pass. It is not run and no agent is asked to fix it: the run waits with
"only tests changed". Choose **Only tests change** if that is all the issue needed, or ask the agent
for the fix.

## The merge

Unless the merge step opts out, `merge` reads the pull request's head and merges only a head with
a passing proof of **that exact commit**: the one the `regression-proof` step proved, or a new
proof it runs itself (for example when a CI fix pushed a new commit). The merge is a direct merge
pinned to that commit, so GitHub refuses it if someone pushes in between. When GitHub refuses it
for an unmet requirement (a required review, checks still running), the factory turns on
auto-merge only where GitHub itself holds the proof (see below); otherwise the run waits for you
with GitHub's reason and how to require the check.

To opt out, one line on the merge step (the server logs a warning each time a run loads such a
flow):

```yaml
- id: merge
  depends_on: [ci]
  merge:
    require_regression_proof: false
```

## The `funny/regression-proof` check

Every proof is published on its commit as the check run `funny/regression-proof`: `success` when it
lets the run merge (a pass, or a skip when no test is required), `failure` otherwise, with the
finding, the tests, the commands and the output (on a pass, the failure without the fix). Only
the server can publish it, with a token that may write checks and nothing else; sandbox and agent
tokens keep `checks: read`, so an agent cannot forge it.

The App needs the `checks: write` permission for this. An App created before the factory had it
lacks it: **Preferences > GitHub** says so; add the permission in the App's settings, then
accept it on each installation (the same screen names the installations that have not accepted
it yet). Until then no check is published (the proof still gates the factory's own direct
merges) and the factory never turns on auto-merge.

A check that could not be published (GitHub was down, the permission was not accepted yet) is
published again without proving again: at the merge step, and on each watcher pass while the run
waits on auto-merge.

**Auto-merge behind the gate.** To let the factory merge in a repository that requires reviews,
require the check on the base branch, **pinned to this App**: in a ruleset (or branch protection),
add the required status check `funny/regression-proof` with this GitHub App as its source.
Without the pin, a workflow job named `funny/regression-proof` would satisfy the rule, so the
factory treats an unpinned rule as not held. When the rule holds and the published check is for
the head, `merge` turns on auto-merge for that commit only (GitHub refuses it if the head is
another by then) and the run waits for GitHub. If the head moves while it waits, the watcher
proves the new head and publishes its check before GitHub can merge it; a failing re-proof leaves
a failing check and its finding on the run. When the issue cannot be read at that moment, nothing
is published and the next pass tries again: an unread label never exempts a change from its test.

**A commit pushed by someone else is only run in a sandbox.** Proving a head means checking it
out and running its setup (`setup_command`, else the head's `.funny.json` `postCreate`) and its
tests, unattended. A head the run's own checkout already has was made there by the run's agent
(or by you), and is proved wherever the run lives. A head it does not have was pushed from
elsewhere, by anyone with write access to the repository:

- **Sandbox runtime:** the runner fetches that commit and proves it, isolated.
- **Local runtime (your machine):** the runner does not fetch or run it. The new head gets a
  failing `funny/regression-proof` check that says so, and the run shows the same finding, so
  GitHub does not auto-merge it. Review the commit and merge it yourself, or retry the run.

Require the check only where every pull request comes from the factory: a pull request from a
person has no such check and could not merge. Do not require it on a repository with a merge
queue: the queue checks its own merge commit, which has no check, so the queue would stall.

## "No change"

Sometimes the right answer to an issue is no code change (already fixed, cannot reproduce,
working as intended). When the agent opens no pull request and its branch has no commits ahead
of the default branch, the run does not fail: the factory comments the agent's last message on
the issue (after the line _"The issue factory made no change for this issue. The agent said:"_),
removes the run's worktree, and the run waits for you with the reason `no change`. It still
holds its issue, so it is not admitted again; close the issue, or retry the run.

With commits on the branch but no pull request, the run fails as before (_"No open pull request
from the branch …"_).
