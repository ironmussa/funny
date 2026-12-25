# Proposal

## Why

Agents push far more code than anyone reviews for upkeep: dead code, flaky tests, new production errors, finished specs nobody archived. An automation could look for these every night, but today each run starts an agent, which cannot run the tool that finds them, and its result stays in one person's inbox. And an automation lives only in funny's database, so a team cannot review, share or track it with its code.

## What Changes

- **Check command (optional).** An automation may have a command that funny runs first, on the owner's runner. Its output is a list of findings. The agent starts only when there are findings it has not seen. With none, the run ends without an agent and stays out of the inbox.
- **Issues (optional).** The agent sorts the findings and proposes issues; the server opens them. `grouped` puts them as sub-issues under one permanent issue per automation; `separate` opens them on their own. A limit on open issues stops an automation from flooding the repository.
- **Automations defined in the repository.** A file in `.funny/automations/` on the default branch is an available automation. funny keeps a synchronized copy; the file is what counts. It runs only after a member turns it on, on that member's runner. A changed check command waits for that member's approval.
- **Save to the repository.** An automation made in funny can be written to a file through a pull request, and becomes the repository's automation once merged, with its history.

There is one kind of automation, with one scheduler, one run history and one inbox. Only the place of its definition differs. An automation without a check or issues behaves as before.

## Capabilities

### New Capabilities

- `automation-checks`: the check command, its findings, and what makes one new.
- `automation-issues`: how a run's findings become issues, and the limits.
- `repo-automations`: definitions in the repository: synchronization, activation, approval, saving to the repository.

### Modified Capabilities

- `automation-execution`: a run may end without a thread, and a run with no new findings does not wait in the inbox.

## Impact

- **Database:** migration with check and issue columns on `automations`, `automation_runs.thread_id` made nullable, and tables for findings and repository definitions.
- **Server:** `automation-scheduler.ts`, `automation-runs.ts`, the `automations` tRPC group, a synchronization service, `CodeHost` (list a folder at a commit) and `IssueTracker` (sub-issues).
- **Runner:** a job that runs a check in a clean checkout; a follower of the default branch on `repository-change-subscriptions`.
- **Client:** the automation form and list, the inbox, the activation dialog.
- **This repository:** four files in `.funny/automations/`.
- **Order:** checks, then issues, then repository files. Only the runner's notice in the last part needs `repository-change-subscriptions`.

## Non-goals

- Changing code. An automation finds; the issue factory fixes, when a member sends it the issue.
- Sending issues to the factory automatically.
- Project secrets in a check command.
- Closing an issue when its findings are gone. The run says so; a person or the pull request closes it.
- Repository automations for a project without a GitHub repository. Checks work there; issues and files do not.
