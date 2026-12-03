# Design

## Context

See proposal.md for the motivation. How the Spec stage works today:

- `factory_settings.spec_stage` (`settings/factory-settings.ts`) reaches the run as
  `coordination.spec.enabled` (`engine/factory-step-capabilities/build-coordination.ts`) and then
  triage's `specStage` (`engine/factory-action-provider/roles.ts`).
- The `triage` step (`roles/factory-triage.ts`) offers `needs_spec` only when `specStage` is on
  (prompt choice and `triageResultSchemaFor`). On that answer, `parkForSpec` records
  `state: 'needs_spec'`, calls `coordination.spec.start()` and returns `ok: false`, so the flow
  stops in the triage step.
- The spec writer (`roles/factory-spec.ts`) is driven by thread terminal events, outside any
  flow. Its target (`SpecTarget`) has no agent options, so it runs on the enabler's defaults.
  Its draft (`factorySpecSchema` in `@funny/shared/contracts/factory-spec`) is summary,
  decisions, behavior, approach, out of scope, validation and contract; `specMarkdown` renders
  it for the implementer (`{{spec}}`), a reopened writer and the committed spec file; the run
  detail shows it in `RunSpec.tsx`; the reviewer reads `validation`.
- `approveSpec` (`runs/factory-runs-spec.ts`) stores triage `ready` with `fromSpec: true` and the
  draft's contract, and moves the run `needs_spec → requested` by compare-and-set. When the run
  is admitted again the whole flow restarts; triage sees its stored `ready` and does not run
  again.
- The flow is read from the repository's default branch when the run starts.
- No factory is enabled, so there are no stored settings or run spec records to keep readable.

The reference for the draft is the `to-spec` skill (`.claude/skills/to-spec/SKILL.md`): problem
statement, solution, a long numbered list of user stories, implementation decisions without file
paths or code, testing decisions (good tests check external behavior; test seams, existing and
highest first, ideally one; modules tested; prior art), out of scope, further notes. It confirms
the seams with the user before writing, and uses the glossary and ADRs.

## Goals / Non-Goals

**Goals:**

- The flow is the only place that says a factory has a Spec stage.
- The spec writer runs with the node's agent options.
- The draft reads like a `to-spec` spec, and still carries what the factory needs (checklist,
  contract).

**Non-Goals:**

- No change to approval, reopen, run states (`needs_spec` and its transitions in
  `factory-runs-model.ts`) or the spec's visibility. The `spec` step never approves anything.
- `to-spec` publishes to the issue tracker with `ready-for-agent`; the factory does not. The spec
  stays on the run, and nothing is posted on the issue (unchanged).
- `to-spec` does not interview; the factory's writer still asks the open product decisions,
  because triage parked the run precisely for them.
- No spec node in non-factory workflows.

## Decisions

### D1. A `spec` action in the workflow schema, shaped like `triage`

`packages/workflows/src/schema.ts` gets `specAction` with `SPEC_FIELDS = ['provider', 'model',
'effort']` and the same refusal of other fields as `TRIAGE_FIELDS`. The compiler maps a `spec`
node to `ctx.provider.spec?.(opts)` and throws when the provider lacks it. Its output is
`spec.json`.

Alternative: a `spawn_agent` node with a spec prompt. Rejected: the spec writer is a read-only
role with a fixed result schema, a conversation driven by thread events and member approval; a
flow must not change its thread, permissions or inputs, exactly as with `triage` and `review`.

### D2. Parking moves from the triage step to the spec step

With a `spec` node, triage's `needs_spec` answer records the triage (`decision: 'needs_spec'`,
decisions, findings) and returns `ok: true` with `metadata.decision = 'needs_spec'`. The spec
step decides from the stored run, as a pure function of it:

| Stored run                                 | Spec step                                      |
| ------------------------------------------ | ---------------------------------------------- |
| triage `ready`, no spec                    | pass, no agent                                 |
| spec approved (triage `ready`, `fromSpec`) | pass, output the spec                          |
| triage `needs_spec`, spec not approved     | record `needs_spec`, start writer, `ok: false` |

The park uses the same writer as today (`record({ state: 'needs_spec' })`, then
`coordination.spec.start()`), so the state machine and its compare-and-set are unchanged.
`parkForSpec` moves from `factory-triage.ts` to a new spec step module in `roles/`.

Alternative: keep parking in triage and make the node a declaration only. Rejected: the node
would do nothing at run time, the board would show triage as the step the run waits on, and the
agent options would have no step to attach to.

### D3. "Has a spec stage" is derived from the flow at load

`flow/factory-flow.ts` computes `hasSpecNode` when it loads the flow, and `build-coordination.ts`
sets `coordination.spec.enabled` from it. `triageResultSchemaFor` and triage's prompt keep taking
a boolean, now named for what it is (`specNode`). The `specStage` setting, its contract field,
its tRPC input, its client switch, its `settings-index.ts` entry and the `spec_stage` column
(SQLite and Postgres schemas, plus a migration that drops it) are removed.

### D4. Agent options resolve like any other factory step and are stored with the spec

The spec step resolves its options with `factory-step-options.ts` (the factory's step override
for `spec`, the node's options, the flow's `defaults:`, then the project's) and stores the
resolved provider, model and effort in the run's `spec` JSON record (`FactoryRunSpec`) before the
writer starts. `startSpecWriter` reads them from the record, because the writer is started again
outside the flow (runner back online, retry, reopen). Follow-ups go to the same thread, which
keeps its model. The factory's per-step overrides list gains `spec`.

### D5. Validation

`flow/factory-flow-validation.ts` adds, for a factory flow with a `spec` node: it must depend
(transitively) on the `triage` node; the first `spawn_agent` must depend on it (transitively);
the first agent prompt must use `{{spec}}`; a `spec` without `triage` is refused. All are errors,
so `validateFlow` keeps the factory from being enabled (`409 flow-not-ready`).
`specIgnoredIssues` is replaced by the third check.

### D6. The draft schema follows `to-spec`

`factorySpecSchema` becomes:

| Field            | Shape                                                   | From `to-spec`                |
| ---------------- | ------------------------------------------------------- | ----------------------------- |
| `problem`        | text                                                    | Problem Statement             |
| `solution`       | text                                                    | Solution                      |
| `userStories`    | `{ actor, feature, benefit }[]`, at least 1             | User Stories                  |
| `decisions`      | `{ question, answer }[]`                                | (factory: the open decisions) |
| `implementation` | lines                                                   | Implementation Decisions      |
| `testing`        | `{ seams: lines ≥ 1, modules: lines, priorArt: lines }` | Testing Decisions             |
| `outOfScope`     | lines                                                   | Out of Scope                  |
| `notes`          | lines, optional                                         | Further Notes                 |
| `validation`     | lines, at least 1                                       | (factory: reviewer checklist) |
| `contract`       | `factoryContractSchema`                                 | (factory: the run's contract) |

User stories are structured rather than free text so that a story without a benefit is an
invalid result the system can ask again for, and so the Markdown renders them uniformly as
`N. As a <actor>, I want <feature>, so that <benefit>`. The "what makes a good test" sentence
is fixed text in the rendered spec, not something the writer emits.

`specMarkdown` renders the sections in the `to-spec` order with its headings, then the decisions,
the validation checklist and the contract. The implementer, the reopened writer and the
committed spec file get that Markdown, so all three read the same template. `RunSpec.tsx` shows
the same sections. The reviewer keeps reading `validation`.

Alternatives: keep the old fields and only rename the Markdown headings (rejected: the writer
would still produce a summary instead of user stories, and nothing would hold it to testing
seams); a single Markdown string validated by headings (rejected: the run detail, the reviewer
and the contract need fields, and a structured result is how every factory role answers).

### D7. The spec writer's prompt

The prompt is rewritten from `to-spec`'s process, adapted to the factory:

1. Read the issue, triage's open decisions and findings, the repository's glossary
   (`GLOSSARY.md` or the file named by the repo's agent docs) and ADRs about the area, then the
   code.
2. Ask the open product decisions (`questions`) until each has an answer.
3. Sketch the test seams: prefer existing seams, the highest possible, as few as possible. A
   seam the repository does not test through yet is asked as a question for the team to confirm
   before drafting.
4. Draft with the template: user stories extensive and covering every aspect; implementation
   decisions as modules, interfaces, contracts and architecture, never file paths or code (paths
   go in the contract's likely paths); use the glossary's terms; say so when a decision departs
   from an ADR.

The writer stays read-only and reads its inputs from files (`FUNNY_ROLE_INPUTS`); the glossary
and ADRs are in the checkout.

### D8. Built-in flow

`packages/workflows/defaults/issue-to-merge.yaml`, `issue-to-pr.yaml` and
`.funny/workflows/issue-to-merge.yaml` add a `spec` step after `triage`, named `specify`, and
`implement` depends on it. The built-in implement prompt already uses `{{spec}}`.

The step is not named `spec`: a node's output enters a prompt's template scope under the node's
id, ahead of the flow's inputs, so a node named `spec` replaced the approved spec in the
implementer's prompt with `[object Object]` (found by the end-to-end watcher test). Validate flow
refuses any node id that is a factory input (`shadowingIdProblems`); renaming the input instead
would have changed every repository copy of the implement prompt.

## Risks / Trade-offs

- [A run parked in `needs_spec` restarts on a flow that lost the node] → triage is not run again
  (its stored `ready` from the spec), so the run goes on without a spec step and the implementer
  still receives `{{spec}}` from the stored spec.
- [Triage returning `ok: true` on `needs_spec` with no spec step after it would let the
  implementer start] → `needs_spec` is offered only when the loaded flow has a spec node, the
  result schema refuses it otherwise, and Validate flow requires the first agent step to depend
  on `spec`; a flow test asserts the implementer never starts after a `needs_spec` triage.
- [Longer drafts (extensive user stories) cost more turns and tokens] → limits on list lengths in
  the schema (user stories at most 40), and the writer's model is now chosen per flow.
- [A glossary that is not at `GLOSSARY.md`] → the prompt names `GLOSSARY.md` and `docs/adr/` and
  tells the writer to follow the repo's agent docs when they point elsewhere; a missing glossary
  is not an error.
