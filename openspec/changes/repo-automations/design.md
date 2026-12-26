# Design

## Context

- `automation-scheduler.ts` starts one thread per occurrence on the owner's runner; `automation-runs.ts` completes the run from the thread's stored status. `automation_runs.thread_id` is required, so a run that could not start gets an archived placeholder thread.
- `automations.source` exists and is always `ui`.
- The regression proof already prepares a clean temporary worktree at a commit, runs the project's setup in the project's command queue, and sweeps leftovers.
- Read-only threads take `roleInputs`: text the runner writes outside the checkout. The factory's roles already answer with JSON the server validates.
- `CodeHost.defaultBranchHead` and `readFileAt` read the repository through the GitHub App, capped by a member's access. They work outside the factory: the issue tools use the same ports.
- ADR 0002 keeps automations on their own host, apart from factory flows. This change respects it.

## Goals / Non-Goals

**Goals:** one automation, whatever its source; the server decides what is new, what is opened and what may run; a missed notice only delays.

**Non-Goals:** reading the native format of each tool; a second scheduler.

## Decisions

### D1. The definition has one shape, and the file is that shape

```yaml
# .funny/automations/dead-code.yaml
id: dead-code
name: Dead code
schedule: '0 3 * * *'
prompt: Drop false positives and group what one change would fix.
check:
  command: fallow dead-code --format json --quiet | jq -c '...'
  findings_exit_codes: [0, 1]
  timeout_minutes: 10
issues:
  mode: grouped
  label: maintenance
  max_open: 5
```

One zod schema in `@funny/shared/contracts/automations` validates the file and the form. `provider`, `model` and `effort` are optional; without them the activating member's defaults apply. A permission mode is not accepted in a file. `prompt_file` is accepted instead of `prompt`, a path under `.funny/`. `skill` is the path of a skill's folder in the repository, whose instructions the agent follows (D13).

### D2. Findings are lines

Each non-empty line of the check's standard output is one finding. A line that is a JSON object with a string `id` is identified by it; any other line by its text. A command says what identifies a finding (usually leaving out line numbers), with `jq` or a script.

Rejected: an adapter per tool (fallow, knip, a test runner), which would have to be kept up with each tool's versions.

An exit code in `findings_exit_codes` (default `[0]`) is a good check, since many tools exit 1 when they find something. Any other code, a timeout, or more than 5 MB or 5,000 findings, is a failed check: the run fails, no finding is changed and no agent starts. A tool that broke must not look like a clean repository.

The command runs with `bash -o pipefail`, or `cmd | jq` would hide a failure.

### D3. Where a check runs

On the owner's runner, chosen as for any run (`withRunnerFor`), in a temporary worktree at the head of the default branch, prepared like a regression proof: same setup, same `checks` queue. The user's own checkout may be on another branch or half edited, and a check could write in it.

The part of `regression-proof.ts` that makes, prepares and sweeps the worktree becomes a module both use.

The runner offers start, poll and cancel under `/api/projects/:id/automation-checks`, as for the proof. The command gets no project secret and no GitHub or provider credential.

### D4. A run has a `checking` state, and may have no thread

```
checking → running → completed | failed
checking → completed            nothing new, or no room for issues
checking → failed
```

The transitions go in one table with a pure function and a compare-and-set, per docs/architecture/state-machines.md. The overlap rule and the stale sweep count `checking` as in progress. A manual run of an automation with a check is refused (409) while one is in progress: two would give the same findings to two agents. A run stores `check_deadline_at`; the sweep fails a `checking` run past it, so a server that stopped halfway leaves nothing open and another server process's live check is not touched.

`thread_id` becomes nullable. A placeholder thread for every quiet night would fill the thread list's data for nothing. The existing placeholder for a failed dispatch goes too.

### D5. What is new

`automation_findings` holds one row per automation and finding: `first_seen_at`, `last_seen_at`, `handled_at`, `gone_at`, `issue_number`.

- A finding is **pending** while it is present and has no `handled_at`.
- A run gives the agent at most 50 pending findings, oldest first. The rest wait for the next run, so a first run on an old repository works through its backlog a night at a time.
- `run_id` says which run a finding was last given to. `handled_at` is set only when that run completed (with issues on, also with a valid answer, D6). A failed agent leaves them pending.
- A finding missing from a good check gets `gone_at`. If it comes back it is pending again.

This replaces the separate weekly sweep considered earlier: the backlog moves on every run.

### D6. An automation with a check runs as a read-only thread

Its findings reach the agent as `roleInputs`, never in the prompt: they contain text from the repository or from production. `roleInputs` needs a read-only thread, which also means no MCP server, no network and no secrets. So an automation with a check runs only on `claude` or `codex`, and saving it on another provider is refused.

With issues on, the prompt tells the agent to end with a JSON block: `issues: [{ title, body, findings }]` and `dismissed: [{ finding, reason }]`. The server validates it; each finding given may appear once, and one left out is given again in a later run. An invalid answer is asked for once more on the same thread; a second one fails the run. With issues off there is no block: the last reply is the run's summary, as today.

### D7. The server opens the issues

Rejected: giving the agent `funny_issue_create` with a parent. The limit, the parent and "never twice" would depend on the agent, and a Codex run has no MCP server.

- Acts as the automation's owner, through the ports the issue tools use, with the same marker line, activity record and neutralized mentions.
- `grouped`: the permanent parent is created with the first issue and stored on the automation. If it was closed, it is reopened. A deleted one is replaced.
- The hourly sweep closes the parent, as completed, when it has sub-issues and all are closed (`automation-permanent-close.ts`), on or off and without the factory. A read that is not whole closes nothing. GitHub has no conditional write, so each side writes and then reads: the sweep closes and reads the sub-issues again, a run hangs its issue and reads the parent again, and the last one reopens it. A claim per hour (`claimPermanentClose`) keeps two server processes from recording the same close twice. What could not be verified or reopened is kept in memory for the next sweep, so a server that stops at that moment forgets it.
- Sub-issues are a new optional member of `IssueTracker` (`subIssues`, `null` on a host without them; then the parent gets a comment with the link).
- `max_open` (default 5 for `grouped`, none for `separate`) counts the automation's open issues. With no room, the run ends after the check, without an agent. At most 10 issues per run in any mode.
- The issue number is written to the findings before the next issue is opened. A crash in between leaves one issue without its row; the row says the issue was asked for, and the marker line carries the findings, so the retry (of the same run or a later one) looks for it first.
- The parent is refused by `funny_factory_send_issues`, the Issues tab's send and the watcher's admission: its work is in its sub-issues.

### D8. The server reads the files, from GitHub

`repo_automations` holds one row per project and `id`: path, commit, parsed definition, error, `removed_at`. The server reads the folder at the head commit of the repository's default branch. Listing a folder at a commit is a new `CodeHost` member.

Which repository it is comes from the project owner's checkout, or from what it said last, never from the member who asks. A member chooses the path of their own checkout, so theirs could make other members' automations follow a repository they control.

Rejected: reading them on a runner from local git. Each member's copy could differ, and nobody would see a definition while their machine is off.

How a change is recognized, in the file or in what it uses, is D13.

At most 50 files of 32 KB. An invalid file keeps the last valid definition and shows its error. Two files with one `id` are both errors.

### D9. A notice for speed, a poll for certainty

Both only cause a read of the head commit; the same commit as last time ends there.

- **Poll:** every 15 minutes for each project with a repository automation or with thread activity in the last 7 days. One server process takes each turn by compare-and-set. An unchanged head costs one conditional request.
- **Notice:** the runner subscribes to `origin/<default branch>` (`{ kind: 'ref' }`) for the projects the server names, and sends `data:default_branch_moved` with the project only. The server never takes content or a commit from it. A push from the user's machine moves that ref at once; a merge on GitHub shows after the next fetch, or at the poll.
- **On demand:** a "Check now" button. Opening the page shows what was read last, with its time.

The runner's list is a lease the poll renews (45 minutes), so a restarted runner gets it again.

### D10. Turning one on creates an ordinary automation

A definition has at most one `automations` row, with `source = 'repo'`, `repo_automation_id`, the member as owner, and the definition copied in. Taking it over changes that row's owner. Scheduler, runs and inbox do not know the difference.

- Any member with `steer` may turn it on. `repo_automation_id` is unique, so a check does not run twice.
- Another member can take it over only after it is turned off, by its owner or by a member with `manage`, and once no run is in progress. The runs of an earlier owner keep their threads private.
- `mayStartWork` applies as today: if the owner loses access, it is turned off and can be taken over.
- Its fields cannot be edited in funny, except on and off. "Duplicate" makes an independent `ui` automation.
- Findings and the parent issue stay on the row, so a change of owner does not open everything again.

### D11. The check command needs its owner's approval

`approved_check` stores the command, exit codes and timeout in one spelling, whole and not as a hash, so that the old command can be shown beside the new one. Turning on approves the one shown. A run starts only when the current definition's equals it; there is no extra "paused" state to keep in step. Other fields apply at once and are recorded in the activities.

What this does and does not protect: the approval covers the command line. A command such as `bun scripts/check.ts`, and the project's setup, run code from the default branch, which can change without a new approval. That is the trust a member already gives the default branch by installing its dependencies. The activation dialog says it.

Only a member's browser session may set or approve a check. `funny_automation_create` and `funny_automation_update` refuse the `check` field: otherwise an agent without a shell could get one. Triggering an approved automation stays allowed.

### D12. Saving to the repository

funny writes the file on a new branch and opens a pull request as the member. The automation keeps running from the database and stores the `id` it is waiting for. When the synchronization finds that `id` on the default branch, the row becomes the activation: same owner, history and findings. If the merged command differs from the one it had, it waits for approval as in D11. If the member closes the pull request, nothing changed.

### D13. Who it is and which version it is are two identifiers

**Who it is: `id`, written in the file.** It never changes. Renaming the file, or changing its name or schedule, keeps the automation, its owner, findings and history. The path is not an identity, and a hash of the content cannot be one, since it changes with every edit.

**Which version it is: git's own object ids.** The listing of a folder at a commit already gives the blob id of each file and the tree id of each folder, and a tree id changes when anything inside changes. funny stores no clock or number of its own, and nobody has to remember to raise a version in a file.

A definition depends on more than its file, so its version covers all of it:

| Part                  | Id      |
| --------------------- | ------- |
| the automation's file | blob id |
| `prompt_file`         | blob id |
| `skill` folder        | tree id |

`repo_automations.sources` stores those (path and id), and `definition_version` a hash of them. The synchronization goes from cheap to expensive and stops as soon as it can:

1. The head commit is the one read last: nothing to do.
2. The stored ids equal the ones at the new commit: only the commit is updated. This is the usual case, since most commits touch neither.
3. An id differs: that part is read again, validated, and compared as a parsed definition. A change of comments or formatting updates the version and tells nobody. A real one names the fields that changed.

So a skill that changes is noticed although the automation's file did not, which comparing only that file would miss.

**A run uses one version from start to end.** It is chosen when the run starts and stored in `automation_runs.definition_version` with its commit. The prompt and the skill come from that commit and reach the agent as role inputs, never from the member's checkout, which may have another version or an unfinished edit. A run then says exactly which instructions it followed.

A skill is read as text: `SKILL.md` and the `.md` files beside it, within the limits of role inputs (at most 4 files, since one input is kept for the findings). The folder has to be in git, wherever it is: many repositories, this one included, ignore `.claude/` and `.agents/`, and a file git does not track has no version and is not on the default branch. A skill that is missing or not tracked, too long, or a symbolic link out of the repository makes the definition invalid, with that reason. Its scripts are not run: the agent's shell is the read-only sandbox, without network, and what has to be executed goes in the check.

A changed skill applies without approval, like a changed prompt (D11). `approved_check` is a third, separate thing: it covers only what the member approved.

## Risks / Trade-offs

- [A member's machine is off at 3:00] → As today, the run is recorded as failed and the next one looks again. Findings wait; none is lost.
- [A check whose line identity is unstable opens the same issue every night] → The form has "Try the check", which runs it and shows its findings; `max_open` bounds the damage.
- [Text in a finding tries to instruct the agent] → Read-only, no network, no secrets, delivered as a file; the worst result is a bad issue, within the limits.
- [Rebuilding `automation_runs` on SQLite for the nullable column] → Tested on a copy with rows, on both databases.
- [Without the GitHub App there are no issues or files] → The form says what is missing with the existing GitHub connection card.

## Migration Plan

1. Server first: the migration is additive but for the nullable column. An old runner answers 404 to a check, and the run fails with "update the runner".
2. Runner.
3. The files of this repository are merged last, and stay off until someone turns them on.

Rolling back the server leaves runs without a thread that the old code cannot show: delete them first.
