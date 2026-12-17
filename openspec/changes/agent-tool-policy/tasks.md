# Tasks

## 1. The policy catalog and the stored copy

- [ ] 1.1 Add the policy catalog to `@funny/shared` (ids `default` and `orchestrator`, the stored shape `{ id, allowedTools, disallowedTools }` as a zod schema, `TOOL_POLICY_PROVIDERS`, the orchestrator's allowed tool set and its refusal message); verify with a unit test that parses a valid value and refuses an unknown id
- [ ] 1.2 Add `threads.tool_policy` (text, nullable) to both dialect schemas and one migration in `db/migrate.ts`; verify the server test database (`createTestDb`, real migrations) has the column and that an existing row reads null
- [ ] 1.3 Carry `toolPolicy` on the shared thread type, the thread response mapping (`lib/thread-response.ts`) and the runner's thread record; verify a thread row with a stored policy returns it through `threads.get`
- [ ] 1.4 Add `toolPolicyOf(thread)` and the offering predicates (`offersBrowser`, `offersDesktop`, `offersProjectMcp`, `offersCommandTools`) to `runtime/services/thread-context.ts`, with a table test over null, `default` and `orchestrator`; extend the scratch-predicate style fitness check (or add one) so `tool_policy` / `toolPolicy.id` is read only there, and verify it fails on a direct read elsewhere

## 2. Creation stores the copy

- [ ] 2.1 Add `resolveToolPolicy(userId, requestedId)` in the runtime (reads the owner's stored `toolPermissions`; `ask` in neither list; unknown id refused; a failed profile read fails); verify with unit tests for each case, including an owner with no saved permissions (every standard tool allowed)
- [ ] 2.2 Accept `toolPolicy` in the thread creation schema and store the resolved copy in every `thread-service/create-*.ts` path; ignore the request's `allowedTools` / `disallowedTools`; verify with tests that a creation with `orchestrator` stores it, one without stores Default from the profile, and one with an unknown id is refused with no thread row
- [ ] 2.3 Verify the other creators store Default and never the parent's policy: a test for `funny_spawn_thread` from an orchestrator thread (same project and another project), one for `startThreadOnRunner` (automation), one for `POST /api/v1/threads`

## 3. Every start runs under the thread's policy

- [ ] 3.1 Compute the start's tool lists from the thread (`effectiveToolLists`: the stored copy, or for a null policy the owner's current profile) inside the agent runner, then add the saved "always allow" rules as today; remove the caller-supplied lists from `startAgent`'s callers except the approval restart; verify with a table test over the starters (owner's message, queued follow-up, watcher wake, command end, command report, thread message, restart resume) that each one starts with the same lists for the same thread
- [ ] 3.2 Regression tests for the gap this closes: a thread whose policy denies `WebSearch` started by `wakeAgent` and by a watcher's `sendMessage` gets `WebSearch` denied; a follow-up that sends `allowedTools: ['Edit']` to a thread whose policy denies `Edit` does not get it
- [ ] 3.3 Keep `approveToolCall` adding the approved tool on top of the thread's lists, and verify an approval cannot add a tool the policy refuses (test with an orchestrator thread and `Bash`)

## 4. The Orchestrator policy is enforced

- [ ] 4.1 Add the pure `toolPolicyDenial(policyId, toolName)` in `core/agents/` and call it in `preToolUseHook` after the read-only branch and before the saved rules and the permission mode; verify with unit tests: each allowed tool passes, `Bash` / `Edit` / `Write` / `NotebookEdit` / an `mcp__other__*` tool are refused with the redirection message, `mcp__funny__funny_spawn_thread` passes, an unknown new tool is refused, and `default` refuses nothing
- [ ] 4.2 Offer by policy in `agent-startup/`: no `funny_browser`, no `funny_desktop`, no project or user MCP server for an orchestrator; a `commandTools` flag on the `funny` grant, and `commandTools`, `automationTools` and `secretRequests` off for it; verify with a test of the resolved MCP servers and of the `funny` server's tool list for an orchestrator and for a default thread
- [ ] 4.3 Refuse to start an Orchestrator thread on a provider outside `TOOL_POLICY_PROVIDERS`, with a thread-visible error and no change of provider; verify with a test for Codex and one for Claude
- [ ] 4.4 Add the `[ORCHESTRATOR]` block to the system prefix for the policy; verify with a test that an orchestrator start has it, that it tells the agent a started thread asks for the secrets it needs, and that a default start does not have it
- [ ] 4.5 Integration test with the Claude process harness: an orchestrator thread with an "always allow" rule for `Bash` in mode `autoEdit` has `Bash` denied by the hook, and a sub-agent's `Edit` call is denied

## 5. Client

- [ ] 5.1 Add the policy select to the new thread form and the compose input (`data-testid="new-thread-tool-policy"`), Default preselected, Orchestrator disabled with its reason for a provider outside `TOOL_POLICY_PROVIDERS`; send `toolPolicy` only when it is not Default; verify with component tests for both states and the request body
- [ ] 5.2 Show a `LabelBadge` with the policy's name in the thread header for a non-default policy (`data-testid="thread-tool-policy"`), with translations in the three locales; verify with a component test
- [ ] 5.3 Stop sending `allowedTools` / `disallowedTools` with follow-ups and creation; add the line "changes apply to threads created from now on" to the tool permissions section and its entry to `settings-index.ts`; verify the API call bodies in tests and that `fitness:settings-index` passes

## 6. Documentation

- [ ] 6.1 Document the tool policy in CLAUDE.md (a short section: the stored copy, the two enforcement points, the predicates, "do not read `tool_policy` at a call site"), in `openwiki/architecture/agent-execution.md` and in `GLOSSARY.md` (tool policy, as distinct from the access of people); verify the documented file and function names exist
- [ ] 6.2 Run `bun run lint` and `bun run typecheck` and fix what they report

## 7. Acceptance

- [ ] 7.1 In an isolated instance (`bun run dev:instance`), create an Orchestrator thread and check in the browser: the badge, a refused `Bash` with the redirection message, a spawned thread that edits a file, and a watcher wake that still cannot run `Bash`
- [ ] 7.2 Repeat the request of thread `rlR5njx8CQ8lPU60HPeIY` (e-queue) with the Orchestrator policy and record: tool calls by name (target: no `Bash`, `Edit`, desktop or browser call succeeds), threads started (target: one per task), and every refusal's tool and purpose; write the record in the change folder as `acceptance.md` and list what the orchestrator needed and could not do (input for the read-only issue listing follow-up)
