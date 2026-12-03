# Proposal

## Why

The factory's Spec stage is a per-factory setting (`specStage`, Settings > Factory), while the
rest of what a run does is declared in the repository's flow (`issue-to-merge.yaml`). A reader of
the flow cannot see that a run may stop to write a spec, the setting and the flow have to agree
(Validate flow warns when the setting is on and the first agent prompt never uses `{{spec}}`),
and the spec writer cannot be given its own provider, model or effort the way `triage` and
`review` can. Making the spec a node of the flow puts the whole run in one place, in the repo.

The spec the writer drafts is also a home-grown shape (summary, behavior, approach, validation).
The team already writes specs with the `to-spec` skill (problem, solution, user stories,
implementation and testing decisions, out of scope); the factory's specs should read the same, so
a spec written by hand and one written by the factory can be reviewed and implemented the same
way.

No factory is enabled yet, so the change replaces the setting outright: no fallback, no
deprecation period.

## What Changes

- A factory flow MAY declare a `spec` node (`spec: {}`), after `triage` and before the first
  agent step. It accepts only `provider`, `model` and `effort`, like `triage`.
- Triage is offered the `needs_spec` answer only when the run's flow has a `spec` node.
- The `spec` node does what triage does today on `needs_spec`: it parks the run in `needs_spec`
  without a slot and starts the spec writer, with the node's agent options. When the run comes
  back with an approved spec, the node passes and the implementer gets `{{spec}}`. When triage
  answered `ready`, the node passes without starting an agent.
- Validate flow refuses a flow whose `spec` node is not after `triage` and before the first agent
  step, and one with a `spec` node whose first agent prompt does not use `{{spec}}`.
- **The spec draft follows the `to-spec` template**: problem statement, solution, a numbered list
  of user stories ("As a <actor>, I want <feature>, so that <benefit>"), the product decisions
  taken, implementation decisions (modules and interfaces, no file paths or code), testing
  decisions (the test seams, highest and fewest possible, preferring existing ones, and prior
  art), out of scope and further notes, plus the reviewer's validation checklist and the run's
  contract. The writer uses the repository's glossary and ADRs, and asks the team to confirm the
  test seams when it proposes new ones.
- **Removed:** the `specStage` factory setting, its switch in Settings > Factory, its field in
  the `factory` tRPC settings input, and the `spec_stage` column.
- The built-in `issue-to-merge` flow and this repository's copy gain a `spec` node.
- Approval, reopen, the spec writer's read-only thread and the spec's visibility do not change.
  Approval stays a member's, from the browser.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `factory-spec`: the Spec stage is declared by a `spec` node in the run's flow instead of a
  factory setting; the spec writer takes the node's agent options; Validate flow checks the
  node's place and the implementer prompt's `{{spec}}`; the draft's content follows the
  `to-spec` template.

## Impact

- `packages/workflows`: schema (`spec` action), YAML compiler, action provider interface,
  `defaults/issue-to-merge.yaml`.
- `packages/shared`: `contracts/factory-spec.ts` (draft schema), `contracts/factory.ts`
  (settings), the factory settings table in both schemas and a migration dropping `spec_stage`.
- `packages/server/src/services/factory/`: `roles/factory-triage.ts`, `roles/factory-spec.ts`
  (prompt, result format, Markdown rendering), a new spec step in `roles/`,
  `engine/factory-action-provider/`, `engine/factory-step-capabilities/`, `flow/`, `settings/`,
  `roles/factory-review.ts` (reads the checklist).
- `packages/client`: `ProjectFactorySetting.tsx`, `settings-index.ts`, the run detail's
  `RunSpec.tsx`.
- `.funny/workflows/issue-to-merge.yaml`; `openwiki/architecture/issue-factory.md` and the
  CLAUDE.md factory paragraph.
