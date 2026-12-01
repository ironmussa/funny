# Tasks

## 1. The launch plan, used by the manager, no behaviour change (D1–D5)

- [x] 1.1 Make `appendGitConfigEnv` / `withFactoryGitEnv` take the inherited `GIT_CONFIG_COUNT` as an input and export `receivesFactoryGit(thread, readOnly)`; verify `agent-startup-factory-git.test.ts` passes with a new case for an inherited count
- [x] 1.2 Add `agent-startup/launch-plan.ts` with `planWorkspace`, `planLaunch` and their types (pure, types and pure helpers only); verify with a new `agent-startup-launch-plan.test.ts` table, no `mock.module`, covering every row listed in D4, the project run flags (`fastMode`, `redirectChecks`, `steerable`), the session (instructions block only without a session to resume) plus `planWorkspace` for local, worktree, scratch and an unresolvable cwd
- [x] 1.3 Switch `runStartSequence` / `prepareWorkspace` to `planWorkspace` and `prepareAndLaunch` / `loadStartContext` to `planLaunch` (loads and effects in the order of D5, profile record after the plan); verify every existing `agent-lifecycle.test.ts`, `agent-start-early-failures`, `agent-runner*` and `start-agent-command` case passes untouched
- [x] 1.4 Update `openwiki/architecture/agent-execution.md` (the launch plan decides the environment order) and the "Project secrets" paragraph of `CLAUDE.md` if it names `composeAgentEnv` as the place; verify `bun run lint` and `bun run typecheck`, then commit step 1

## 2. The loader seam and the mocks that go (D6)

- [x] 2.1 Add `agent-startup/launch-inputs.ts` (`LaunchInputsLoader`, `loadTooling` / `loadEnvironment`, default from today's functions) and take it as an optional constructor argument of `AgentLifecycleManager`; verify `agent-runner.ts` is unchanged and the existing suite passes
- [x] 2.2 Test the default loader: scratch asks no secrets and loads no project MCP servers, factory git files are written only when `receivesFactoryGit`, read-only start only for a read-only thread; verify the new test file passes
- [x] 2.3 Move the layer-content cases (provider keys, git identity, templates, permission hooks, MCP from the profile config dir) to the layer test files named in design decision 10, keeping their names; verify each moved case passes in its new file
- [x] 2.4 Switch the remaining manager cases to a fake loader and delete the cases covered by the table (list in D6); remove the nine `mock.module` calls listed in D6; verify `agent-lifecycle.test.ts` passes and `rg -c "mock.module" agent-lifecycle.test.ts` reports 9
- [x] 2.5 Run the runtime test suite, `bun run lint` and `bun run typecheck`; commit step 2 with the deleted cases and their covering table rows in the message
