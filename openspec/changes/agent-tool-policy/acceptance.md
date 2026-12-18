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

## 7.2 The e-queue request

Pending: to be run by the owner (the request of thread `rlR5njx8CQ8lPU60HPeIY` with the Orchestrator policy).
