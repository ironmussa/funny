# Proposal

## Why

A thread asked to "behave as an orchestrator of the repository's tasks" (thread `rlR5njx8CQ8lPU60HPeIY`, project e-queue) made 172 Bash calls and more than 100 desktop and browser calls, and `funny_spawn_thread` is not among its twelve most used tools: an instruction alone does not hold an agent to a way of working. funny can already hold an agent to less than everything (a read-only thread, an automation run), but each case is its own constant and its own branch, and none can be chosen for an ordinary thread.

The one restriction a user can set today, the per-tool permissions of Preferences, is applied by the browser: it derives the allowed and denied lists and sends them with each message. A turn funny starts on its own (a watcher firing, the end of a `funny_run_command` command, a message from another thread) carries no list, so the same thread runs with fewer restrictions when funny starts it than when its owner does.

`unified-rbac-grants` already separates the two things funny calls "permission" (who among people may do what, and which tools an agent may use) and reserves the name `agent-tool-policy` for the second, out of its scope. This change starts it.

## What Changes

- A thread has a **tool policy**: what its agent is offered and what it may call. It is stored on the thread as a copy made when the thread is created, and the runner applies it at every start of the thread's agent, whoever starts it.
- Two policies exist, fixed in code:
  - **Default**: the owner's per-tool permissions of Preferences as they are when the thread is created. What a thread does today when its owner sends the message.
  - **Orchestrator**: the agent plans, starts threads, follows them and asks its owner. It is offered funny's thread, watcher and factory tools and may read the checkout and the web. It is not offered the desktop, the browser, or the project's and the user's own MCP servers. `Edit`, `Write`, `NotebookEdit`, `Bash` and funny's command tools are refused with a message that tells it to hand the work to a thread. Its system prompt says the same.
- The new thread form has a policy selector (Default, Orchestrator). The thread shows its policy when it is not the default.
- A thread started by `funny_spawn_thread` gets the Default policy of its owner, never its parent's: an orchestrator cannot edit, the threads it starts can.
- The permission mode (`plan`, `autoEdit`, `ask`, …) stays a separate field of the thread and still changes during its life. The policy is the ceiling: a mode, an "always allow" rule or an approval never allows what the policy refuses.
- A restricting policy runs only on a provider funny can hold to it. In this change that is Claude; an Orchestrator thread on another provider does not start and says why.
- **BREAKING** (visible behavior): a change to the per-tool permissions of Preferences applies to threads created afterwards. Today it applies to the next message of any thread. The lists a browser sends with a message are no longer what the agent runs with.

Not in this change: a screen to define one's own policies; moving read-only threads and automation runs onto policies; choosing the child's policy in `funny_spawn_thread`; waking the parent when a child's run ends; a read-only Bash for the orchestrator; Codex.

## Capabilities

### New Capabilities

- `agent-tool-policy`: the tool policy of a thread: what it is, when it is copied, where it is applied, the Default and Orchestrator policies, what a spawned thread gets, how it combines with the permission mode and saved rules, and which providers may run a restricting one.

### Modified Capabilities

None. `thread-permission-mode-persistence` keeps its requirements (the mode is still stored and restored per thread); `agent-watchers`, `agent-job-completion-wake` and `thread-to-thread-messages` keep theirs (what wakes an agent and when); the new requirement that those starts run under the thread's policy belongs to `agent-tool-policy`.

## Impact

- **Shared**: `threads.tool_policy` (new column, both dialects, one migration); the policy catalog and its tool lists next to `READ_ONLY_AGENT_TOOLS` in `@funny/shared/models`; the thread type and the thread creation schema (`toolPolicy`).
- **Runtime**: thread creation (`thread-service/create-*.ts`) resolves and stores the copy; `agent-startup/` (`agent-tooling.ts`, `agent-profile.ts`, `launch-plan.ts`, `system-prefix.ts`) offers servers and tools by policy; `thread-service/messaging.ts` and the wakes (`agent-job-manager.ts`, `agent-watcher-manager.ts`, the queue drain) start the agent from the thread's policy instead of the caller's lists; `thread-context.ts` gets the policy predicates.
- **Core**: `agents/sdk-claude.ts` (`preToolUseHook`) refuses a tool the policy denies before any saved rule, as it does for read-only; a pure `toolPolicyDenial` next to `readOnlyDenial`.
- **Server**: `agent-spawn-thread.ts` and `runner-thread-launcher.ts` create with the Default policy; the public API's `POST /api/v1/threads` too.
- **Client**: the new thread form and compose input (selector), the thread header (a chip for a non-default policy), `settings-store.ts` (`deriveToolLists` is no longer sent with follow-ups), the Preferences tool permissions section (a note that changes apply to new threads).
- **Docs**: CLAUDE.md, `openwiki/architecture/agent-execution.md`, `GLOSSARY.md` (tool policy).
- **Deploy**: server and runner. A runner from before this change ignores the column and behaves as today.
