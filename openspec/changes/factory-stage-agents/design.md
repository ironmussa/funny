# Design

## Context

- Flow steps resolve their agent with `resolveStepOptions` (`flow/factory-step-options.ts`):
  factory step override (`factory_settings.step_overrides`) > the step's own fields > the flow's
  `defaults:` > the project's defaults > `DEFAULT_PROVIDER`. Triage and review (flow steps)
  and spec (`stepId: 'spec'`, `engine/factory-action-provider/roles.ts`) use it.
- The factory's own stages start threads without an agent:

  | Stage                                            | Where                                                                     | Thread    |
  | ------------------------------------------------ | ------------------------------------------------------------------------- | --------- |
  | Comment triage of a run's pull request           | `roles/factory-pr-comment-watch.ts` (`deps.roles.start`)                  | read-only |
  | Comment triage of a lane's finish pull request   | `roles/factory-lane-pr-comments.ts`                                       | read-only |
  | Sentinel                                         | `roles/factory-sentinel.ts`                                               | read-only |
  | Lane sync (`[Factory sync]`)                     | `lanes/factory-lane-sync.ts` → `engine/factory-lane-agent.ts` `laneAgent` | writes    |
  | Lane finish (`[Factory finish]`, conflict agent) | `lanes/factory-lane-finishing.ts` → `laneAgent`                           | writes    |
  | Lane finish analysis                             | `lanes/factory-lane-finish-report.ts` → `laneFinishAnalyst`               | read-only |
  | Guided flow setup (`[Factory Setup]`)            | `flow-setup/factory-flow-setup-start.ts`                                  | writes    |

  `roleLaunchBody` (`role-runner/role-launch.ts`) makes `agent` optional and sends
  `provider: undefined`, so the runtime falls back to the project's default provider.

- `READ_ONLY_PROVIDERS` (`@funny/shared/models`) is `claude`, `codex`; the runner refuses a
  read-only thread on any other provider (`core/agents/orchestrator.ts`). Flow validation
  already refuses a `thread: new` step that resolves to another provider.
- Step overrides are edited only after **Validate flow** loads the flow
  (`ProjectFactoryStepOptions.tsx`), because flow step ids come from the flow file.

## Goals / Non-Goals

**Goals:**

- Every agent thread the factory starts gets an explicit provider, model and effort, decided by
  one resolution rule on the server.
- A member sees and chooses the agent of every stage in one place.
- A read-only stage never asks the runner for a provider that cannot run read-only.

**Non-Goals:**

- Permission modes and tool lists of own stages stay fixed by the factory (read-only stages:
  `plan` + reviewer-denied tools; writing stages: `autoEdit`), as for overrides today.
- No per-run or per-lane agent choice; the choice is per factory.
- The reviewer's sub-agents (Spec / Standards axes) keep running on the reviewer's provider.
- No change to how the runtime resolves a thread created outside the factory.

## Decisions

### D1. A closed catalog of own stages, in shared contracts

`@funny/shared/contracts/factory` exports `FACTORY_OWN_STAGES`: `{ id, readOnly }` for
`triage`, `spec`, `review`, `comments`, `sentinel`, `lane_sync`, `lane_finish`,
`lane_finish_analysis`, `flow_setup`. Found while implementing: the flow's `triage:`, `spec:` and
`review:` nodes are not `spawn_agent` steps (`listAgentSteps` skips them), so they were neither
overridable nor shown, and also fell back to the project's provider; they are stages too, with
the flow node's own options as a level between the member's choice and the project's defaults
(labels live in the client's i18n). Run and lane comment triage share `comments`: it is the same
role and prompt shape. The client renders the list from it; the server validates `stageAgents`
keys against it with a zod enum.

_Alternative:_ reuse `stepOverrides` with reserved keys. Rejected: a flow node may be named
`sentinel`, unknown keys of `stepOverrides` are "unused overrides" by design, and own stages
must be listable without loading a flow.

### D2. One resolver, two entry points

Extract the provider / model / effort part of `resolveStepOptions` into
`resolveAgentChoice(levels: AgentChoice[], project)`: provider = first defined, model = first
that runs on that provider else the provider's default, effort = first defined. Then:

- `resolveStepOptions` (unchanged contract) calls it with `[override, step, flowDefaults]`.
- `resolveStageAgent(stage, { stageAgents, project })` calls it with `[stageAgents[stage]]`
  and returns `Result<ResolvedAgent, StageAgentProblem>`: an error when the stage is read-only
  and the provider is not in `READ_ONLY_PROVIDERS`, with the message naming the stage, the
  provider and the setting (Settings > Factory > Agents).

Both live in `flow/` and are exported from its index, the one place for the rule.

### D3. A role request always carries a resolved agent

`RoleRequest.agent` becomes required (`ResolvedAgent`: provider, model, effort | null), and
`roleLaunchBody` writes it verbatim. `laneAgent` / `laneFinishAnalyst` inputs and the setup
launch take a `ResolvedAgent` too. Each launching module receives an `agentFor(stage)`
capability built where its dependencies are built (watcher / sweep / lane deps), which reads
the factory's current settings and the project's defaults at launch time (so a saved change
applies to the next launch). A missing agent is a compile error, not a runtime fallback.

### D4. Refusal at three points, no fallback

1. **Save:** `validateStageAgents` refuses an unknown provider, a provider / model pair the
   system does not support, and, for a read-only stage, a provider outside
   `READ_ONLY_PROVIDERS` (`400`).
2. **Validate flow / enable:** validation adds one problem per read-only own stage whose
   resolved provider (choice or project default) cannot run read-only, with `step` = the stage
   id. Since enabling already gates on validation, such a factory cannot be turned on.
3. **Launch:** the resolver's error starts no thread. Comment triage keeps the comments
   `pending` (they still hold the merge), writes the reason on them without a transition
   (`notePendingFailure`) and tells the owner once per new reason; the sentinel escalates the
   incident; triage, spec and review fail their step with the reason; lane sync / finish /
   analysis report on the lane, as a failed start does. This covers a
   project default changed after the factory was enabled.

_Alternative:_ default read-only stages to `claude` when the project default cannot run
read-only. Rejected by the user: it is a fallback the member did not choose and does not see.

### D5. Storage

New nullable JSON column `factory_settings.stage_agents` (SQLite and PG, one migration),
read with the same tolerant parse as `step_overrides` (invalid JSON → `{}` with a warning),
exposed as `stageAgents` in `FactoryConfig`, the settings input schema and the tRPC port.
Saving needs `steer`, as today.

### D6. Settings UI: one Agents section

`ProjectFactoryStepOptions` becomes the **Agents** section of factory settings with two
groups: **Flow steps** (as today, after Validate flow) and **Factory stages** (always shown,
from `FACTORY_OWN_STAGES`). Each own-stage row shows the stage's name and a short description,
a "Read-only" badge where it applies, the resolved provider · model · effort with its source
("Project default" / "Factory setting"), and the three selects with a "Project default" entry.
A read-only row's provider select lists only `READ_ONLY_PROVIDERS`; when the resolved provider
is not one (project default), the row shows a destructive alert telling the member to pick one.
The server returns the resolved own-stage agents (with any problem) in the settings read, so
the UI shows exactly what a launch would use. New ids go into `settings-index.ts`.

## Risks / Trade-offs

- [A factory already enabled on a project whose default cannot run read-only stops running its
  read-only own stages] → that is today's behavior made explicit: those threads already fail at
  start. The launch reason and the settings alert say what to pick.
- [Validation now refuses enabling for such projects] → the problem names the stage and the
  fix; it is one select.
- [Project defaults read at each launch cost a query] → one project row read per launch, same
  as flow steps today.
- [`comments` covers both run and lane triage] → if they ever need different agents, split the
  id; the catalog is closed so the change is local.

## Migration Plan

Additive column, empty by default: existing factories resolve own stages to the project's
defaults, exactly as the runner did, except that a read-only stage on a non-read-only provider
is now refused up front instead of failing at thread start. Rollback: the old code ignores the
column. Server-only deploy; no runner change.
