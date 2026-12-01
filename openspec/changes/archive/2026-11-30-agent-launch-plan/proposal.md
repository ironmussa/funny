# Proposal

## Why

When an agent starts, `AgentLifecycleManager.prepareAndLaunch`
(`packages/runtime/src/services/agent-lifecycle.ts`, 870 lines) builds its environment in an
order that is a security rule: the project secrets go under the variables funny sets
(`composeAgentEnv` over `buildAgentEnv`), the agent execution profile goes over both, the issue
factory's git configuration is appended after that (only for a factory thread that writes), and
what a read-only start adds goes last. A secret must never replace a variable funny or the
profile sets, and nothing may undo what a read-only start sets.

That order exists only as the sequence of statements in `prepareAndLaunch`, interleaved with
loads and side effects (the profile record written on the thread, the redactor registered, the
running status emitted, the run span opened). The only test of it is
`agent-lifecycle.test.ts` (1427 lines), which reaches it through the whole start sequence with
18 `mock.module` calls. A reordering of two lines in `prepareAndLaunch` changes who wins a
variable, and the one test that would notice (`a secret never replaces a variable funny sets or
the agent profile sets`) covers one combination of the five layers.

## What Changes

- A pure **launch plan**: from inputs already loaded (the start request, thread, project, cwd,
  recovered session, agent profile, tooling, secrets, the variables funny computed, the factory's
  git configuration, the read-only start), one function returns everything the orchestrator gets:
  the environment as named layers in their order and the environment they compose, the tools
  (MCP servers, allowed and disallowed tools, read-only options), the session (session id,
  prompt, system prefix), the project run flags, the inputs of the permission hooks, and the
  agent profile record to write on the thread.
- `AgentLifecycleManager` keeps the loads and the effects in today's order and hands the plan's
  options to the orchestrator. Behaviour does not change.
- Table tests of the plan state the layering rule case by case, with no mocks.
- Step 2: the launch inputs are loaded through one injectable loader, so the manager's tests give
  it fixed inputs; the cases of `agent-lifecycle.test.ts` that only checked how inputs become
  options are deleted (covered by the table), the ones that checked one layer's contents move to
  that layer's module, and the `mock.module` calls that only existed for them go.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. The change is a refactor: no agent receives a different environment, tool set or session.
The change sets `skip_specs: true` (see design.md, "Decisiones a confirmar").

## Impact

- Runtime, `packages/runtime/src/services/`: a new `agent-startup/launch-plan.ts` (pure) and, in
  step 2, `agent-startup/launch-inputs.ts` (the loader); `agent-lifecycle.ts` shrinks to loads,
  effects and the call to the plan; `agent-startup/factory-git.ts` takes the inherited
  `GIT_CONFIG_COUNT` as an input instead of reading `process.env`;
  `agent-startup/project-secrets.ts` keeps `composeAgentEnv` (used by the plan).
- Tests: new `launch-plan.test.ts`; `agent-lifecycle.test.ts` loses its env and tooling cases
  and nine of its 18 `mock.module` calls. The cases of one layer move to that layer's test file,
  with the one stub they still need (templates, permission hooks), not the manager's eighteen.
- `openwiki/architecture/agent-execution.md`: where the environment order is decided.
- No server, client, protocol or data change. No migration.
