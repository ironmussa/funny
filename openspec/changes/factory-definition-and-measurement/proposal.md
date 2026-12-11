# Proposal

## Why

The issue factory controls a run well (regression proof, review per commit, risk classes, merge approval), but it cannot say whether a prompt or model change made its work better, and most of its definition (stage agents, limits, gates, intake) lives in database rows per member instead of in the repository. The Open Factory Spec (`warpdotdev/open-factory-spec`, v0.1) shows both gaps: it declares the whole factory as files and has scorers and benchmarks to measure it. This change takes those ideas and keeps funny's deterministic, server-decided control.

## What Changes

Seven parts, in delivery order. Each one ships on its own; a later part may use an earlier one but none needs a later one.

1. **Outcome breakdown.** The factory view shows its existing figures (first review passed, agent fixes, CI rounds, time to merge) per step, per provider and model, and per flow commit, from what runs already store.
2. **Factory definition file.** An optional `.funny/factory.yaml` on the default branch holds the factory's team-wide defaults (label, flow, limits, risk settings, stage agents, step overrides). A member's stored setting still wins over the file. Turning a factory on, its mode and pull request comments stay member-only.
3. **Stage environment.** The definition file may list, per step, which project secrets that step's agent receives and which network hosts it may reach. A provider that cannot enforce a declared network policy refuses to start.
4. **Declared gates.** A flow may declare an `approval` step with a deterministic `when`. The run waits for a member's answer in the browser, and later conditions can read the answer. Today the factory refuses `approval` steps.
5. **Scorers.** `.funny/scorers/<slug>/scorer.md` declares a rubric, labels with scores, a passing score and a sampling rate. A read-only role grades settled runs and the breakdown shows the results. A score never gates a merge.
6. **Webhook intake and declared intake labels.** A signed GitHub App webhook wakes the watcher for the repository it names, so the watcher reads GitHub at once instead of at the next poll. The definition file may map several labels to flows.
7. **Benchmarks.** `.funny/benchmarks/<suite>/suite.yaml` lists solved issues pinned to a base commit and several agent configurations. A member starts a suite by hand. Each trial runs without a pull request or a merge and is measured by the regression proof and the scorers.

Not taken from the spec: natural-language transitions, a foreman worker that orchestrates, and import or export of the spec's file format.

## Capabilities

### New Capabilities

- `factory-outcome-breakdown`: the factory's outcome figures grouped by step, agent and flow commit.
- `factory-definition-file`: `.funny/factory.yaml` as the source of a factory's team-wide defaults, and its precedence against a member's settings.
- `factory-stage-environment`: per-step secret allow-lists and network policy for a factory run's agents.
- `factory-declared-gates`: `approval` steps in a factory flow, answered by a member, readable by later conditions.
- `factory-scorers`: rubric files, the read-only scoring role, stored scores and their limits.
- `factory-webhook-intake`: signed GitHub webhooks that wake the watcher, and declared intake labels.
- `factory-benchmarks`: benchmark suites, trials and their results.

### Modified Capabilities

None. The existing `issue-factory` requirements keep their behavior; every new behavior is added under the new capabilities.

## Impact

- **Server:** new factory modules (`outcomes`, `definition`, `gates`, `scorers`, `intake`, `benchmarks`) under `packages/server/src/services/factory/`, each added to `MODULES` in `scripts/fitness/check-factory-modules.ts`; `settings`, `flow`, `engine`, `role-runner` and `project-secrets.ts` change; a new unauthenticated route `POST /api/webhooks/github` mounted before the session middleware.
- **Shared:** new contracts (`factory-definition`, `factory-outcomes`, `factory-scorers`, `factory-benchmarks`), additions to `contracts/factory.ts` and the run vocabulary, new tables (`factory_gate_answers`, `factory_scores`, `factory_webhook_deliveries`, `factory_benchmark_runs`, `factory_benchmark_trials`) and columns on `factory_settings` and `factory_runs`, in both dialects.
- **Workflows package:** `approval` gains `when` use in factory flows; flow validation learns the gate rules.
- **Runtime and core:** an agent start accepts a network policy for a writable thread (`packages/core/src/agents/`, `runtime/services/agent-startup/launch-plan.ts`).
- **Client:** the factory view's analytics layout, the factory settings screen (source of each value), a gate card on the board, scorer and benchmark screens, entries in `settings-index.ts`.
- **GitHub App:** needs a webhook secret and the `issues`, `pull_request`, `check_suite` and `issue_comment` events. Apps connected before this change keep working by polling.
- **Docs:** `openwiki/architecture/issue-factory.md`, `CLAUDE.md`, and a guide for the definition, scorer and benchmark files.
