# Design

## Decisiones a confirmar

Taken without asking; each one is argued below and can be reversed before `/opsx:apply`.

1. **No spec delta (`skip_specs: true`).** The layering order is behaviour that already exists
   and does not change. Alternative: add a requirement "Agent environment layering" to
   `project-secrets` (or a new `agent-launch` capability) so the order becomes a stated
   contract. Rejected for now: the rule is already in `CLAUDE.md` ("Project secrets", "Read-only
   threads") and the table test states it in code; a spec would only restate it. (D7)
2. **Two pure functions, not one.** `planWorkspace` (cwd and workspace steps, from thread and
   project) runs before the loads, because the loads need the cwd; `planLaunch` (everything the
   orchestrator gets) runs after them. One function over every input is impossible without
   moving workspace preparation after tool loading, which changes behaviour. (D2)
3. **The plan returns data, not closures.** The permission hooks appear as their inputs
   (`{ userId, projectPath }` and the bypass cwd); the manager builds the closures with
   `buildPermissionRuleLookup` / `buildBypassExecutor`. So the table compares plans with
   `toEqual`. (D3)
4. **The environment is a list of named layers plus the env they compose.** The table can assert
   which layers are present, in which order, and who wins a variable. The names are a closed
   union: `project-secrets`, `funny`, `agent-profile`, `factory-git`, `read-only`. (D4)
5. **`undefined` versus `{}` is kept as today**, case by case (no user and nothing to add →
   `undefined`; a matching profile with no variables → `{}`), and each case is a row of the
   table. Normalising it is a separate change. (D4)
6. **The inherited `GIT_CONFIG_COUNT` becomes an input** (`appendGitConfigEnv` reads
   `process.env` today); the manager passes `process.env.GIT_CONFIG_COUNT`. (D4)
7. **Whether the factory's git configuration applies is one exported predicate**
   (`receivesFactoryGit(thread, readOnly)`), asked by the loader before it writes the factory git
   files and by nothing else; the plan appends the layer when it is given one. (D4)
8. **The agent profile record is written after the plan**, not between `buildAgentEnv` and the
   factory git load. Nothing between those two points reads it, and a failure of either still
   fails the start through the same path. The running status and the run span keep their place
   (after tooling, before the environment loads). (D5)
9. **Step 2 adds an injectable loader** (`LaunchInputsLoader`, two phases: tooling, then
   environment), an optional constructor argument of `AgentLifecycleManager` that defaults to
   the real one, so `agent-runner.ts` does not change. Without it, no `mock.module` can be
   deleted: each of the 18 also serves a case that is not about the order (measured, D6).
10. **Cases about one layer's contents move to that layer's module, not to the table.** Provider
    keys and git identity go to a new `agent-startup-env.test.ts` (`buildAgentEnv`), templates to
    a new `agent-startup-template.test.ts`, permission hooks to `agent-startup-permission-hooks.test.ts`,
    MCP loading to `load-mcp-servers.test.ts` / a new `agent-startup-tooling.test.ts`. They keep
    the one stub they need. (D6)
11. **Prompt composition joins the plan**: the project instructions block when there is no
    session to resume (now in `loadStartContext`), and the system prefix (`buildSystemPrefix`).
    Context recovery stays a load. (D3)
12. **Location:** `packages/runtime/src/services/agent-startup/launch-plan.ts`, importing only
    types and the pure helpers already there (`composeAgentEnv`, `appendGitConfigEnv`,
    `buildSystemPrefix`, `projectInstructionsBlock`, `thread-context` predicates). No new fitness
    check: the table test imports it with no `mock.module`, which fails at once if it grows a
    side-effecting import (the test would need a stub). (D1)

## Context

See proposal.md for the motivation. Today, for one start:

| #   | Where                                   | What                                                                                                                                                    | Kind                        |
| --- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| 1   | `runStartSequence`                      | insert the user message, cold-path guard                                                                                                                | effect                      |
| 2   | `loadStartContext`                      | read thread, recover context, read project, prefix the project instructions                                                                             | load + pure                 |
| 3   | `resolveCwdOrThrow`, `prepareWorkspace` | resolve cwd (`resolveThreadCwd`, pure), sync worktree assets, mkdir scratch, checkpoint, diff baseline                                                  | pure + effects              |
| 4   | `prepareAndLaunch`                      | `resolveActiveAgentProfile`, `resolveAgentTooling`                                                                                                      | loads                       |
| 5   |                                         | `buildSystemPrefix`, `logResumeContext`                                                                                                                 | pure + log                  |
| 6   |                                         | `emitRunningStatus`, `beginRunSpan`                                                                                                                     | effects                     |
| 7   |                                         | `prepareAgentGithub`, `prepareReadOnlyStart`, `loadThreadSecrets` (+ redactor), `buildAgentEnv` (mkdir assets dir)                                      | loads + effects             |
| 8   |                                         | `composeAgentEnv(secrets, base)` → `applyAgentProfile` (writes the profile record) → `withFactoryGitEnv` (writes factory git files) → `withReadOnlyEnv` | pure + effects, interleaved |
| 9   | `launchAgent`                           | the options object (≈20 fields), `orchestrator.startAgent`, `agent:started`                                                                             | pure + effect               |

Rows 8 and 9 are where the rule lives. Measured in `agent-lifecycle.test.ts`: 18 `mock.module`
calls; the env cases are 2 (profile), 4 (secrets) and 6 (provider env, git identity, no user),
plus 4 permission-hook cases, 5 template cases and 1 MCP-profile case that test how a load
becomes an option.

## Goals / Non-Goals

**Goals:**

- The layering rule readable in one function and stated by a table test with no mocks.
- `AgentLifecycleManager` only loads, runs effects and hands over the plan.
- Step 2: fewer `mock.module` calls in `agent-lifecycle.test.ts`, no coverage lost.

**Non-Goals:**

- Changing any layer's contents (`buildAgentEnv`, the profile env, the factory git config, the
  read-only env) or the read-only tool restrictions in `@funny/core`.
- The status transition, cold-path guard, context recovery, checkpoints, adoption and stop paths.
- `undefined` versus `{}` normalisation; the `startAgent` positional signature.

## Decisions

### D1. One module, pure, beside the layers it orders

`agent-startup/launch-plan.ts` exports `planWorkspace`, `planLaunch`, `receivesFactoryGit` and
the types `LaunchInputs`, `LaunchPlan`, `EnvLayer`. It imports types and pure helpers only.
Alternative: a method on the manager. Rejected: the point is to test it without constructing the
manager.

### D2. `planWorkspace` before the loads, `planLaunch` after

`planWorkspace(thread, project)` returns the cwd (or the `resolveThreadCwd` error the manager
throws today) and the workspace steps: `syncAssetsFrom` (worktree whose cwd is not the project
path), `ensureLazyCwd` (`hasLazyCwd`), `captureCheckpoint` and `diffBaseline` (`canDoGitOps`).
The manager runs those steps as `prepareWorkspace` does. `planLaunch(inputs)` runs after row 7.

### D3. What `planLaunch` returns

```ts
interface LaunchPlan {
  envLayers: readonly EnvLayer[]; // present layers, in order
  env: Record<string, string> | undefined; // what the layers compose
  session: { sessionId?: string; prompt: string; systemPrefix?: string };
  tools: {
    mcpServers?;
    disallowedTools?;
    allowedTools?;
    builtinSkillsDisabled?;
    customSkillPaths?;
    agentName?;
    readOnly?: ReadOnlyStart['options'];
  };
  run: { fastMode; steerable; redirectChecks; steer; effort?; model; permissionMode; provider };
  permissions: { ruleLookup: { userId: string; projectPath: string } | null; bypassCwd: string };
  profileRecord: { agentProfileId; agentProfileName; agentProfileProvider }; // nulls when none
}
```

The manager spreads it into `StartAgentOptions` (one mapping function, also pure and covered by
one table row that checks every field reaches the options). `prompt` gets the project
instructions block only when there is no session to resume (moved from `loadStartContext`, which
keeps returning `projectSystemPrompt` for the plan).

### D4. The environment layers

In order, each over the previous ones:

| Layer             | Present when                                                 | Contents                                                                                       |
| ----------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `project-secrets` | secrets loaded (none for scratch, `receivesProjectSecrets`)  | `NAME=value`                                                                                   |
| `funny`           | `buildAgentEnv` returned variables (needs a user)            | provider keys, LLM proxy, git identity, assets dir, `$BROWSER`                                 |
| `agent-profile`   | a profile for this provider                                  | its env (+ Claude paths)                                                                       |
| `factory-git`     | `receivesFactoryGit(thread, readOnly)` and its config loaded | `GIT_CONFIG_*`, **appended** after the count already there (inherited or set by a lower layer) |
| `read-only`       | a read-only start with role inputs                           | `FUNNY_ROLE_INPUTS`                                                                            |

Composition reuses today's functions so the result is the same object shape: `composeAgentEnv`
for the first two, the profile spread, `appendGitConfigEnv` with the inherited count as an input
(decision 6), `withReadOnlyEnv`. The table (`launch-plan.test.ts`) has at least these rows:

- a secret named like a funny variable, like a profile variable → funny's / the profile's value;
- the profile over funny (`CLAUDE_CONFIG_DIR`);
- a factory thread that writes, with and without an inherited `GIT_CONFIG_COUNT`, and with a
  profile that sets `GIT_CONFIG_*` → appended after;
- a factory read-only role, a non-factory thread → no `factory-git` layer;
- a read-only start → `FUNNY_ROLE_INPUTS` last, and its options in `tools.readOnly`;
- no user and no secrets → `undefined`; secrets but no user → the secrets alone; a profile with
  no variables → `{}`; scratch → no secrets layer;
- the layer list for each row, so a reordering fails by name.

Secret names are also filtered on write and delivery (`validateSecretName` refuses `GIT_*`,
`FUNNY_*`, provider keys); the table does not rely on it: it feeds such names to prove the
order holds even without the filter.

### D5. The manager after step 1

`prepareAndLaunch` becomes: load profile and tooling (row 4) → `logResumeContext` → status and
span (row 6) → GitHub, read-only start, secrets + redactor, base env, factory git config if
`receivesFactoryGit` (row 7) → `planLaunch` → write `profileRecord` → `launchAgent` with the
plan's options and the two closures. The single start-failure path (#195) is unchanged.

**As built (step 1).** `LaunchPlan.options` is the orchestrator's options themselves (minus the
two callbacks), not the grouped `session` / `tools` / `run` of D3: one mapping fewer, and the
"every field reaches the options" row compares it whole. `planEnv` and `planSession` are exported
on their own; the manager calls `planSession` early for the resume log (the plan recomputes it,
it is pure). `withReadOnlyEnv` and `withFactoryGitEnv` are gone: the plan applies those layers,
and `factory-git.ts` exports `receivesFactoryGit` and `loadFactoryGitConfig`. The `planWorkspace`
result carries one `gitSnapshots` flag for the checkpoint and the diff baseline, which shared the
`canDoGitOps` condition. The table is `agent-startup-launch-plan.test.ts`, after the other
`agent-startup-*` test files.

### D6. Step 2: the loader seam and the mocks

`LaunchInputsLoader` has `loadTooling(…)` (profile, tooling) and `loadEnvironment(…)` (GitHub,
read-only start, secrets, base env, factory git). The default is built from today's functions.
`AgentLifecycleManager` takes it as an optional fifth constructor argument.

Then in `agent-lifecycle.test.ts`:

- Deleted (covered by the table): the profile env case, `puts the project secrets in the agent
  env`, `a secret never replaces…`, `merges git identity env with provider keys`, the no-user env
  half of `skips env injection…`, the `project settings` flag cases.
- Moved to the layer's test file: provider keys, deepagent keys, omitted env, git identity
  (`buildAgentEnv`); the five template cases; the four permission-hook cases; MCP from the
  profile's config dir; scratch skips project MCP; scratch asks no secrets (`loadEnvironment`).
- Kept, with a fake loader: profile record written / cleared, a secret read failure fails the
  start and shows why, one wiring case that every plan field reaches the orchestrator.
- `mock.module` calls removed from the file: `remote-project-identity-client`,
  `load-mcp-servers`, `remote-thread-data-client`, `permission-rules-client`,
  `sensitive-path-bypass`, `agent-watch-tool`, `agent-mcp-http`, `browser-mcp-server`,
  `open-url-bridge` (9 of 18); `service-registry` keeps only `projects`.

Alternative: stop at step 1. Then the table exists but the manager's file keeps every mock,
because each one still serves a wiring case.

**As built (step 2).** `createLaunchInputsLoader(sources)` takes the functions it composes as an
object (default: the real ones), so its own test (`agent-startup-launch-inputs.test.ts`) gives
fakes and stubs no module. The loader also owns the `receivesProjectSecrets` and
`receivesFactoryGit` gates; the manager clears the thread's redactor before the load and sets it
from the secrets returned. The moved cases went to `agent-startup-env.test.ts` (`buildAgentEnv`,
2 stubs), `agent-startup-tooling.test.ts` (project MCP and the five template cases against
`resolveAgentTemplate`, 2 stubs) and `agent-startup-permission-hooks.test.ts` (2 stubs, plus a
case for no user). The template cases now check the template's `systemPrompt`; its wrapping in
`[AGENT TEMPLATE]` is a `planSession` row. "Ignores a profile for another provider" was already
in `agent-startup-profile.test.ts`. The risk note's "one wiring case with the real default loader"
was dropped: the loader's composition is its own test, and the manager's wiring case uses a fake.
`agent-lifecycle.test.ts`: 1427 → 1022 lines, 18 → 9 `mock.module`.

### D7. No spec delta

See decision 1.

## Risks / Trade-offs

- [The refactor changes who wins a variable by accident] → step 1 keeps every existing
  `agent-lifecycle.test.ts` case passing untouched before any is deleted; the table is written
  first, against today's composition functions.
- [Moving the profile record write (decision 8)] → only its timing relative to the factory git
  file write changes; covered by the kept record cases.
- [A loader fake hides a wiring bug between loads and plan] → one wiring case with the real
  default loader and service stubs stays (the current `startWithStatus` path), and the default
  loader has its own test of which loads it skips (scratch, non-factory, not read-only).
- [Step 2 moves tests to new files] → each moved case keeps its name; the commit message lists
  deleted cases and their covering table row.

## Migration Plan

No data or protocol change. Step 1 and step 2 are separate commits; reverting step 2 keeps the
plan and restores the old tests. Runtime only: a runner deploy, no server deploy needed.
Work happens in the worktree `agent-launch-plan` (from `origin/master`), never in the main
checkout, whose local runner restarts on `packages/runtime` edits.
