# Proposal

## Why

Only the agent steps of a factory's flow (triage, implement, review, spec, the CI fix) resolve
their agent with the factory's rule (`resolveStepOptions`). The factory's own stages that are
not flow steps start their thread with no provider at all, so the runner uses the project's
default provider, which nobody chose for them and the settings do not show. On a project whose
default was Antigravity, both pull request comment triages of lane `posthog`'s finish pull
request (#2183) failed: a read-only thread refuses to start on a provider that cannot be held
to reading. The workaround (switching the project's default to Claude) changes every thread of
the project to fix two factory stages. A member must be able to choose the agent of every stage
of the factory, and a stage must never start on a provider it is known to fail with.

## What Changes

- A closed catalog of the factory's **own stages**, the agent threads the factory starts that
  are not flow steps: pull request comment triage (a run's and a lane finish's), the sentinel,
  lane sync, lane finish (the conflict-resolving agent), the lane finish analysis and the
  guided flow setup. Each stage declares whether it runs read-only.
- **One resolver** for the agent (provider, model, effort) of every agent thread the factory
  starts, flow step or own stage, with the same precedence as today for flow steps: the
  factory's choice for the step or stage, the flow's options (flow steps only), the project's
  defaults, the factory default. Every role and lane launch carries the resolved agent
  explicitly; none leaves the provider to the runner.
- **Read-only stages refuse providers that cannot run read-only** (only `claude` and `codex`
  can): saving such a choice is refused; validating the flow reports a read-only stage whose
  resolved provider cannot run read-only, which keeps a factory from being enabled; a stage
  that resolves to one at launch does not start a thread and fails with a reason that names
  the stage and the setting to change. No silent fallback to another provider.
- **Settings > Factory > Agents** lists every stage: the flow's agent steps (from Validate flow,
  as today) and the factory's own stages (always, no validation needed), each with its
  resolved provider / model / effort, where the value comes from, a read-only badge, and
  provider / model / effort selects. For a read-only stage the provider select offers only
  providers that can run read-only.
- New factory setting `stageAgents` (provider / model / effort per own stage id), stored on
  the factory's settings row next to `stepOverrides`.

## Capabilities

### New Capabilities

_None._

### Modified Capabilities

- `issue-factory`: the factory's own stages resolve their agent like flow steps, members choose
  it per stage, read-only stages are held to providers that can run read-only, and flow
  validation reports the own stages too.

## Impact

- `packages/shared`: `contracts/factory.ts` (stage catalog, `stageAgents` schema and type),
  factory settings DB schema (new `stage_agents` column, both dialects) and a migration.
- `packages/server/src/services/factory/`: `flow/factory-step-options.ts` (shared agent
  resolution, new `resolveStageAgent`), `flow/factory-flow-validation.ts` (own-stage problems),
  `settings/factory-settings.ts` (save, read, validate `stageAgents`), `role-runner/role-launch.ts`
  (agent required on a role request), `roles/factory-pr-comment-watch.ts`,
  `roles/factory-lane-pr-comments.ts`, `roles/factory-sentinel.ts`, `engine/factory-lane-agent.ts`,
  `flow-setup/factory-flow-setup-start.ts`, and the places that build their dependencies.
- `packages/client`: `ProjectFactorySetting.tsx`, `ProjectFactoryStepOptions.tsx` (becomes the
  Agents section), the factory settings data layer, settings index and i18n strings.
- No runtime or runner change: the runner already refuses a read-only thread on another
  provider; this change keeps the server from asking for one.
