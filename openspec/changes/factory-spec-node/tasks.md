# Tasks

## 1. Workflow schema and compiler

- [x] 1.1 Add the `spec` action to `packages/workflows/src/schema.ts` (`SPEC_FIELDS = provider, model, effort`, other fields refused with a message naming them, `spec` in the step kinds) and verify a schema test accepts `spec: { model: opus }` and refuses `spec: { prompt: x }`
- [x] 1.2 Add `SpecOpts` and `spec?(opts)` to the action provider interface (`compiler/action-provider.ts`) and map a `spec` node in `compiler/yaml-compiler.ts` (throws when the provider lacks it, output as `spec.json`); verify with a compiler test using a fake provider

## 2. Remove the Spec stage setting

- [x] 2.1 Remove `specStage` from the factory settings contract, the `factory` tRPC settings input, `settings/factory-settings.ts` and the SQLite / Postgres factory settings tables, and add a migration dropping `spec_stage`; verify the settings tests pass and `bun run db:push` / startup migration runs on a fresh database
- [x] 2.2 Remove the Spec stage switch from `ProjectFactorySetting.tsx` and its `settings-index.ts` entry (keep Commit spec path); verify `fitness:settings-index` and the component's tests / stories pass

## 3. Flow loading and validation

- [x] 3.1 In `flow/factory-flow.ts`, compute whether the loaded flow has a `spec` node and expose it to the run; verify with a unit test for a flow with and without the node
- [x] 3.2 In `flow/factory-flow-validation.ts`, refuse a `spec` node without a transitive dependency on `triage`, a first agent step that does not depend on `spec`, a flow with `spec` and no `triage`, and a first agent prompt without `{{spec}}`; replace `specIgnoredIssues`; verify with validation tests for each case and that `validateFlow` answers `flow-not-ready` for them
- [x] 3.3 Resolve the spec step's options with `factory-step-options.ts` (step id `spec`: a factory override, the node, the project; like triage and review it is not offered in the step options UI); verify the resolved agent reaches the writer (triage test `the spec step then parks the run and starts the writer with the agent it resolved`)

## 4. Spec step and triage

- [x] 4.1 Derive `coordination.spec.enabled` from the loaded flow in `build-coordination.ts` and `testing.ts`, and rename triage's `specStage` input to `specStep`; verify the triage prompt and result schema offer `needs_spec` only for a flow with a spec node (triage test)
- [x] 4.2 Make triage's `needs_spec` answer record the triage and return `ok: true` with `decision: needs_spec`, moving `parkForSpec` to a new spec step module in `roles/` (exported through `roles/index.ts`); verify `fitness:factory-modules` passes
- [x] 4.3 Implement the spec step's decision table (ready → pass; approved spec → pass with the spec as output; `needs_spec` without approval → record `needs_spec`, store resolved options in the run's spec record, start the writer, `ok: false`) and wire it as `spec` in the factory action provider; verify with step tests for the three rows and a flow test asserting the implementer never starts after a `needs_spec` triage
- [x] 4.4 Make `startSpecWriter` / `SpecTarget` launch the writer with the options stored in the run's spec record; verify with a spec-writer test that the thread is created with the stored model and effort, also when started again after the runner was offline
- [x] 4.5 Verify the restart path end to end in an engine test: `needs_spec` → approve → admitted again → triage not re-run, spec step passes, implementer prompt contains the spec

## 5. Draft in the to-spec template

- [x] 5.1 Replace `factorySpecSchema` in `@funny/shared/contracts/factory-spec` with the to-spec fields (problem, solution, structured user stories, decisions, implementation, testing with seams / modules / prior art, out of scope, notes, validation, contract) and list limits; verify with schema tests, including a story without a benefit and a draft without seams being refused
- [x] 5.2 Rewrite `specWriterPrompt` and `SPEC_RESULT_FORMAT` in `roles/factory-spec.ts` from the to-spec process (glossary and ADRs first, ask open decisions, ask to confirm a new test seam, no file paths or code in implementation decisions, extensive user stories); verify with prompt tests asserting each instruction is present and no issue text is inlined
- [x] 5.3 Rewrite `specMarkdown` to render the to-spec sections in order (numbered `As a …, I want …, so that …` stories, the fixed "good test" sentence under Testing Decisions), then decisions, checklist and contract; verify with a snapshot-free test of headings and story format, and that the implementer's `{{spec}}` and the reopened writer's input use it
- [x] 5.4 Update `RunSpec.tsx` (run detail) to show the new sections with `data-testid`s, and the factory agent tool that reads a run in detail if it maps spec fields; verify with the component test / story and the agent-tools test
- [x] 5.5 Check the reviewer (`roles/factory-review.ts`) and the built-in implement prompt (`prompts/implement.md`) against the new fields and wording; verify the review and implement prompt tests pass

## 6. Built-in flow and docs

- [x] 6.1 Add a `spec` step named `specify` to `packages/workflows/defaults/issue-to-merge.yaml`, `issue-to-pr.yaml` and `.funny/workflows/issue-to-merge.yaml` (`depends_on: [triage]`, `implement` depends on it, comment explaining it), and refuse a node named like a factory input; verify `issue-to-merge.test.ts` and Validate flow on the built-in flow pass
- [x] 6.2 Update `openwiki/architecture/issue-factory.md` and the CLAUDE.md factory paragraph where they describe the Spec stage as a setting or the old draft shape; verify the text names the `spec` node and the to-spec template

## 7. Integration checks

- [x] 7.1 Run `bun run lint`, `bun run typecheck` and the factory and workflows test suites, and verify they pass

## Workflow follow-up

- Archive the change after review.
