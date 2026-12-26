# Design

## Context

See proposal.md for why. What exists today:

- `launchAgent` (`automation-scheduler.ts`) starts every run with `mode: 'local'`.
- The check runs before any thread exists, in a temporary worktree of its own that is removed at once (`automation-checks.ts`). The agent is only told the commit and to use `git show`.
- Threads already have what is missing: worktrees from the remote's branch (`baseFromRemote`), an agent held until its first message (`holdAgent`), sandboxes with a queue, work sent to a sandbox that sleeps (`runner-jobs`), read-only threads with role inputs, and cleanup (`thread-workspace-cleanup.ts`, `destroyThreadSandbox`). The issue factory uses all of them.

Three constraints shape the design:

- `holdAgent` works for worktrees only. A sandbox sends its first message as soon as it is up.
- `automation_runs.thread_id` is `ON DELETE CASCADE`: deleting a thread deletes its run.
- One sandbox belongs to one thread, and runs only Claude.

## Goals / Non-Goals

**Goals:** one flow for both workspaces, built from what threads use; the check and the agent on the same commit; nothing left behind.

**Non-Goals:** agents that write or open pull requests (runs stay read-only); choosing the branch; sharing one machine between runs; an option to use the main checkout.

## Decisions

### D1. The field is `runs_in: worktree | sandbox`

Absent means `worktree`. It names a place, not a machine: the machine is still decided by the runner rules (`worktree`) or by the project's sandbox settings (`sandbox`). The file cannot name a sandbox size, variant or connection, since those are the member's own.

There is no `local` value. It would keep the problem this change removes.

_Alternative: always use the owner's thread default._ The same file would then behave differently for each owner, and nobody would see it in review.

### D2. One flow, with the thread created first

With a check:

```mermaid
flowchart TD
  A[Create thread, agent held] --> B{Workspace ready?}
  B -- no --> F[Run fails with why]
  B -- yes --> C[Run the check in it]
  C -- check failed --> F
  C -- nothing new --> N[Run completes]
  C -- new findings --> M[Send the first message]
  M --> R[Agent works, issues open]
  R --> W[Remove the workspace, keep the thread]
  F --> D[Delete thread and workspace]
  N --> D
```

Without a check there is nothing to wait for: the thread is created with its prompt, and the agent starts when the workspace is ready, as in any thread.

The run keeps its states. `checking` now also covers preparing the workspace, and the run records its `thread_id` from the start. A setup command that fails ends a checked run, as it does today; without a check, the agent starts anyway, as any thread's does.

_Alternative: keep the check in its own temporary worktree and give only the agent a workspace._ Less to build, but it prepares two checkouts, they can be at different commits, and it does nothing for sandboxes.

### D3. The check runs where the thread lives

The runner's check job takes a thread instead of a project: it runs in that thread's directory and reports its commit. The requests go through the same sender as factory steps, which wakes a sleeping sandbox and counts as use, so the idle sweeper does not stop a machine during a long check.

It keeps its own command code. A factory step keeps only the last 64 KiB of output, and a cut list would mark real findings as gone. The checks queue, the time limit, the exit codes and the removal of secret variables stay as they are.

A checkout that the check's command changed would no longer be the code of the commit. The check may write (build tools do), so the workspace is not reset: the agent is told the commit and that the check ran there.

**Try check** in the form keeps today's temporary worktree on the member's machine, for both values: nothing is saved yet, and a paid machine per click is too much. For `sandbox` the form says that the trial runs on their machine.

### D4. Holding a sandbox's agent

The sandbox launcher accepts `holdAgent`. The queue entry then carries no message, and when the machine is up the thread goes `setting_up → idle`, as a held worktree does. The first message is an ordinary follow-up on the owner's certified runner. A sandbox that fails marks the held thread `failed` through the existing path.

An automation's sandbox takes the last rank in the queue (with new factory runs), so a nightly batch does not delay a person. Today it would rank as a person.

### D5. The first message of a held thread

A held thread replaces its title when its first message differs from the creation prompt, and here it always differs (it carries the findings' instructions). A thread whose source is an automation keeps the title it was created with. The role inputs (findings and skill) go with that message, which read-only threads already accept.

### D6. Deleting and cleaning up

Two different ends:

| The run ended                                                                                   | Thread              | Workspace |
| ----------------------------------------------------------------------------------------------- | ------------------- | --------- |
| before its agent started (nothing new, check failed, workspace failed, limit of issues reached) | deleted             | removed   |
| after its agent started                                                                         | kept, for the inbox | removed   |

- The run is ended first. Then its workspace is removed, the run is unlinked (`thread_id = null`), and only then its thread is deleted, or the cascade would delete the run. Until the workspace is gone the run keeps naming its thread, so the sweep can find it.
- "After its agent started" means when the run is `completed` or `failed`, not when the thread first stops: the agent may be asked once more for a valid answer.
- The worktree and its branch are removed through `requestThreadWorkspaceCleanup`. The agent is read-only, so there is no work to lose; what the check left is discarded. This does not follow the member's setting "delete worktrees with deleted threads": the member did not make this worktree.
- The branch deleted is the one funny made for the run, read from the thread's `worktree:created` card. The branch on the thread's row follows its checkout, and a check may switch it to a branch of the member.
- The fetch of the default branch is shared by the runs of a project that start together: two fetches of one repository fail each other.
- The thread keeps its path and branch, so a later message shows funny's existing notice for a removed worktree and never falls back to the main checkout.
- A sandbox is destroyed, not stopped, with the state from which a later message opens a new machine.
- `workspace_cleared_at` on the run records that it is done. The hourly sweep retries ended runs without it for 14 days, so a runner that was offline or a server that restarted leaves nothing for good. The migration marks existing runs as cleared: they had no workspace.

A server that stops during a check still loses it: the sweep ends the run after its deadline, and now also deletes its thread.

### D7. Approval

What the owner approves becomes the check plus `runs_in`. The stored text only names `runs_in` when it is `sandbox`, so approvals given before this change stay valid. A change in either direction waits: to `sandbox` starts spending, and back to `worktree` moves the command from an isolated machine to the member's own. This also holds for an automation without a check.

### D8. Refusals

Saving, turning on or approving is refused when `sandbox` goes with a provider that sandboxes cannot run, or when the member has no sandbox for the project. Both are checked again at each run, which then fails with that reason. A run never moves to the other workspace.

`production-errors` and `flaky-tests` read telemetry on the member's own machine, so they stay on `worktree`.

### D9. What a sandbox isolates

The check's environment has no secret variables in either place. In a sandbox it can still read the repository token the machine uses for git, as on the member's machine it can read what their user can. The guide says so. The agent's read-only start already hides both.

## Risks / Trade-offs

- **More setup work.** Ten nightly automations mean ten installs → the project's setup queue already limits how many run at once. Today only those with a check pay this.
- **Threads appear briefly in the sidebar while a check runs.** → Accepted: they show what is happening, and are deleted when nothing is new.
- **A sandbox is paid even with nothing new.** → It is opt-in, needs approval, and the form says it.
- **An older funny rejects a file with `runs_in`** and keeps the last valid version → deploy first, then use the field.
- **An older runner cannot run a check in a thread** → the run fails with "update the runner", as today for a runner without checks.

## Migration Plan

1. Worktree first (groups 1-3): schema, flow and cleanup. It is useful alone. Until group 4, `sandbox` is not accepted.
2. Sandbox on the same flow (group 4).
3. Deploy the server and runner together. Only then may a file use `runs_in`.

Rollback: the previous server ignores the two columns. Files that use `runs_in` must drop it first.
