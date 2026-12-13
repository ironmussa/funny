# Tasks

## 1. Stage catalog and storage

- [x] 1.1 Add `FACTORY_OWN_STAGES` (`comments`, `sentinel`, `lane_sync`, `lane_finish`, `lane_finish_analysis`, `flow_setup`, each with `readOnly`) and `factoryStageAgentsSchema` (zod enum keys, provider / model / effort values) to `@funny/shared/contracts/factory`; add `stageAgents` to the settings input schema and `FactoryConfig`. Verify: a shared test that an unknown stage key and a permission mode field are rejected by the schema.
- [x] 1.2 Add nullable `stage_agents` TEXT to `factory_settings` in both schema dialects and a migration in `db/migrate.ts`. Verify: a migration test like `factory-flow-step-options-migration.test.ts` shows the column on a migrated DB.
- [x] 1.3 Read, write and validate `stageAgents` in `settings/factory-settings.ts` (tolerant parse like `stepOverridesOf`; `validateStageAgents`: known provider, supported pair, read-only stage only on `READ_ONLY_PROVIDERS`), and expose it through the factory tRPC port. Verify: `factory-trpc.test.ts` cases for a saved round trip, `antigravity` on `comments` refused with 400, and 403 without `steer`.

## 2. One resolver

- [x] 2.1 Extract `resolveAgentChoice` from `resolveStepOptions` in `flow/factory-step-options.ts`, keep `resolveStepOptions`' behavior. Verify: existing `factory-step-options` tests pass unchanged.
- [x] 2.2 Add `resolveStageAgent(stage, { stageAgents, project })` returning `Result<ResolvedAgent, StageAgentProblem>` (read-only stage on a non-read-only provider is an error naming the stage, provider and setting); export it from `flow/index.ts`. Verify: unit tests for the precedence table, a provider-only choice getting that provider's default model, and the read-only refusal from a project default.
- [x] 2.3 Add own-stage problems to flow validation (`flow/factory-flow-validation.ts`) so a read-only own stage that resolves to a non-read-only provider makes the flow not proof-ready. Verify: validation test with project default `antigravity` reports `sentinel`, `comments`, `lane_finish_analysis`; enabling test answers `409 flow-not-ready`.

## 3. Every launch carries the resolved agent

- [x] 3.1 Make `RoleRequest.agent` a required `ResolvedAgent` in `role-runner/role-launch.ts` and write it verbatim in `roleLaunchBody`; fix triage, review and spec callers to pass their resolved options. Verify: `bun check` compiles; role-launch test that the body always names a provider.
- [x] 3.2 Build an `agentFor(stage)` capability where the comment sweeps, sentinel and lane dependencies are built (reads the factory's current `stageAgents` and the project's defaults at launch). Verify: unit test that a saved change applies to the next call.
- [x] 3.3 Run and lane comment triage (`roles/factory-pr-comment-watch.ts`, `roles/factory-lane-pr-comments.ts`): resolve `comments`, pass the agent, and on a resolver error start no thread and record the reason as a failed start does today. Verify: tests with stage choice `codex` (thread body carries it) and with project default `antigravity` (no `roles.start` call, reason recorded).
- [x] 3.4 Sentinel (`roles/factory-sentinel.ts`): resolve `sentinel`; on error escalate the incident with the resolver's reason. Verify: sentinel test for both paths.
- [x] 3.5 Lane sync, lane finish and finish analysis (`engine/factory-lane-agent.ts` and its callers in `lanes/`): resolve `lane_sync` / `lane_finish` / `lane_finish_analysis` and pass provider / model / effort in the launch body; on error report on the lane without starting a thread. Verify: lane agent tests check the launch bodies and the analysis refusal.
- [x] 3.6 Guided flow setup (`flow-setup/factory-flow-setup-start.ts`): resolve `flow_setup` and pass it in the setup launch. Verify: setup start test checks the body's provider.

## 4. Settings UI

- [x] 4.1 Return each own stage's resolved agent, its source and any problem with the factory settings read (port + client data layer in `data/factory/`). Verify: client data test for the mapped shape.
- [x] 4.2 Turn `ProjectFactoryStepOptions` into the Agents section: "Flow steps" (as today) and "Factory stages" (always shown) with resolved value, source, read-only badge, provider / model / effort selects ("Project default" entry), provider list limited to `READ_ONLY_PROVIDERS` on read-only rows, destructive alert on a problem; `data-testid`s per stage; i18n strings; `settings-index.ts` entries. Verify: `ProjectFactorySetting.test.tsx` cases for the list without validation, the limited provider list and saving a choice; `fitness:settings-index` passes.

## 5. Docs and checks

- [x] 5.1 Update `openwiki/architecture/issue-factory.md` and the factory paragraph of `CLAUDE.md` to name the own stages and `resolveStageAgent` as the one rule. Verify: docs mention the setting and the refusal.
- [x] 5.2 Run `bun run lint` and `bun run typecheck`, and the factory server and client test suites. Verify: all pass. (2026-12-13: lint, typecheck, 1757 server/runtime/shared and 435 client factory tests green; client with `--isolate`.)
- [ ] 5.3 E2E on a test project with project default `antigravity`: enabling is refused naming the read-only stages; after choosing `claude` for them a lane finish pull request comment is triaged on `claude`.
