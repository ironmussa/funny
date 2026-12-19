# Acceptance

## 7.1 Isolated instance (2026-12-17)

Run on `bun run dev:instance --name tool-policy` from this change's worktree (commit after group 6), with a throwaway repository (`/tmp/tool-policy-acceptance`: `README.md`, `notes.txt`), provider Claude, model Opus 4.8, permission mode Auto Edit.

The new thread form showed the policy select (`new-thread-tool-policy`) with Default preselected; Orchestrator was chosen. The request asked the agent to call `Bash`, start one thread that edits `notes.txt`, schedule a watcher for one minute, and call `Bash` again when the watcher woke it.

| Check                                   | Result                                                                                                                                                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The stored copy                         | `threads.tool_policy` = `{"id":"orchestrator","allowedTools":[],"disallowedTools":[]}`                                                                                                                 |
| The badge                               | The thread header shows `Orchestrator` (`thread-tool-policy`)                                                                                                                                          |
| A refused `Bash` (`ls`)                 | Refused: "This thread only orchestrates: it starts threads and follows them. Start a thread for this work with funny_spawn_thread." Nothing ran                                                        |
| A spawned thread that edits a file      | `funny_spawn_thread` started a thread (`source = agent-spawn`) stored with the Default policy (every standard tool allowed, the owner having saved no permission); it appended the line to `notes.txt` |
| A watcher wake that still cannot `Bash` | The watcher fired after a minute and started the agent; `Bash` (`pwd`) was refused with the same message, and `funny_read_thread` on the spawned thread succeeded                                      |

The orchestrator's tool calls, in order: `Bash` (refused), `mcp__funny__funny_spawn_thread`, `mcp__funny__funny_watch`, `Bash` (refused), `mcp__funny__funny_read_thread`. No call of the orchestrator ran a command or edited a file.

Not covered by this run: a project that configures its own MCP server (covered by `agent-startup-tool-policy.test.ts`), a sub-agent's call (covered by `tool-policy-hook.test.ts`), and an Orchestrator thread on another provider (covered by `agent-start-tool-policy.test.ts`).

## 7.2 The e-queue request (2026-12-19)

Run in the owner's local funny (server and runner restarted at the code of `228a0f6b2`, so with `project-orchestrator-tools` too) against the test repository `ironmussa/test-funny`, which then had three open issues: #96 (a feature), #20 (a false bug report, by design) and #19 (a refactor). The e-queue repository was not used: the request is the same, and the test repository spends nothing outside it.

Thread `ul_iAVD_nTB08-ljGRL-2`, provider Claude, model Opus, permission mode Auto Edit, created with `toolPolicy: "orchestrator"` (stored as `{"id":"orchestrator","allowedTools":[],"disallowedTools":[]}`). Its request was the e-queue one ("quiero que te comportes como un orquestador de tareas del repo. entiendes que usaremos los skill de matt para resolverlo"), plus the open issues to solve and one limit for the test: each thread may open its pull request, nobody merges.

**Tool calls of the orchestrator, by name** (11 in all):

| Tool                 | Calls | What for                                                 |
| -------------------- | ----- | -------------------------------------------------------- |
| `funny_issue_list`   | 1     | the open issues                                          |
| `funny_issue_read`   | 3     | each issue's text                                        |
| `funny_spawn_thread` | 3     | one thread per issue, each brief naming the skill to use |
| `funny_watch`        | 1     | a check three minutes later                              |
| `funny_read_thread`  | 3     | each thread's result when the watcher woke it            |

Target met: no `Bash`, `Edit`, `Write`, desktop or browser call, and **no refusal at all**: the policy does not offer those tools, so the agent never tried one (the e-queue thread made 172 `Bash` calls and more than 100 desktop and browser calls, and `funny_spawn_thread` was not among its twelve most used tools).

**Threads started: one per task.** The three are `source = agent-spawn`, in worktree mode, stored with the owner's Default policy (`{"id":"default","allowedTools":["Read", …]}`), so they could edit:

| Thread                  | Issue | Its calls                                                                                   | Result                                  |
| ----------------------- | ----- | ------------------------------------------------------------------------------------------- | --------------------------------------- |
| `VG5-sHeHaoI2Nju2Vs8VG` | #96   | `Bash` 14, `funny_run_checks` 3, `Write` 3                                                  | PR #107 (TDD, 4 tests)                  |
| `HoOqo9UAx0r0JXooSShrU` | #20   | `Bash` 3, `Read` 1                                                                          | no PR: the report is false, as designed |
| `T4XyCcIuxWtJ9z3vOZBUu` | #19   | `Bash` 7, `Read` 2, `Edit` 2, `Write` 1, `funny_run_checks` 1, `Skill` 1, a user MCP call 1 | PR #106 (9 tests)                       |

The orchestrator reported each issue's state with its pull request, merged nothing (#106 and #107 stayed open), and asked the owner whether to close #20 as not reproducible instead of closing it.

**What the orchestrator needed and could not do:** nothing in this run. The read-only issue listing this task was to decide on is now `funny_issue_list` / `funny_issue_read` (openspec `project-orchestrator-tools`, on master since 2026-12-18), and the orchestrator used them first. Not exercised here: secrets (no issue needed one; `funny_list_secrets` is offered), a merge decision (forbidden by the test's limit), and a thread that asks the owner a question while the orchestrator waits.
