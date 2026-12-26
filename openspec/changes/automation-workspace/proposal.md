# Proposal

## Why

An automation's agent works in its owner's main checkout, as it is at that moment: on another branch, with unsaved work, or behind GitHub. It judges findings against code that may not be the code the check saw. The machine that runs it may also hold no useful checkout at all. Ordinary threads already solve this with a worktree or a sandbox; automations do not use either.

## What Changes

- **Every run gets its own workspace.** A run is an ordinary funny thread in a new worktree of the default branch, as GitHub has it now, or in a new sandbox. It never uses the member's main checkout. **BREAKING** for automations that relied on uncommitted files there.
- **`runs_in` says which.** In a file of `.funny/automations/` and in the form: `worktree` (the default, also when absent) or `sandbox`. `worktree` is on the machine of the member who has the automation on; `sandbox` is that member's sandbox for the project.
- **The check and the agent share the workspace.** The thread is prepared with its agent held, the check runs inside it, and the agent starts only if there is something new. The agent then sees exactly the commit that was checked.
- **A run that needs no agent leaves nothing behind.** Its thread and workspace are deleted; the run stays in the history with its reason.
- **A changed `runs_in` waits for approval**, like a changed check.
- **No silent fallback.** Without a sandbox for the project, or when the workspace cannot be prepared, the run fails and says why.

## Capabilities

### New Capabilities

- `automation-workspace`: where a run works, how that is chosen, and when it is prepared and removed.

### Modified Capabilities

- `automation-execution`: a run's thread is no longer in local mode.
- `automation-checks`: a check runs in its run's workspace.
- `repo-automations`: `runs_in` is part of what the owner approves.

## Impact

- **Database:** one migration: `automations.runs_in`, `automation_runs.workspace_cleared_at`.
- **Runner:** the check runs in a thread's workspace. A held thread keeps the title it was created with.
- **Server:** scheduler, checked run, run completion and sweep; holding the agent of a sandbox thread; its place in the sandbox queue.
- **Client:** the setting in the automation form, and in the approval of a repository automation.
- **Cost:** each worktree run now runs the project's setup commands, also for automations without a check. Each sandbox run uses a paid machine, even when it finds nothing new.
- **Order:** `repo-automations` is archived before this change, since this one modifies its specs.
