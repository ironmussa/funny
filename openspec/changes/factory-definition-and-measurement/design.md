# Design

## Context

See `proposal.md` for the motivation. The facts in the code that shape the approach:

- A run already stores what a breakdown needs: `stepOptions` (provider, model and effort each agent step ran with), `flowCommit` (the default-branch commit its flow and prompts were read at), `stepTimings`, `metrics` (CI rounds, agent fixes, merge holds) and `reviews`. The health figures (`summarizeFactoryHealth`) are computed in the client over the listed runs, as totals only. A read-only role's resolved agent (triage, review) is not stored on the run: `roleThreads` holds the role, the thread and a time.
- Factory settings are about thirty columns of `factory_settings`, one row per (project, member). Several are `NOT NULL` with a default (`label`, `flow_name`, `max_concurrent`, `mode`, `auto_merge`), so the row cannot say whether the member chose a value.
- The flow engine (`@funny/workflows`) has an `approval` action. The factory's action provider refuses it: "the run has no thread of its own and nobody to approve".
- Project secrets have one reader, `resolveThreadSecrets`, asked at every agent start.
- The read-only Claude start already runs in the SDK sandbox with `network: { allowedDomains: [], strictAllowlist: true }`. Codex's sandbox has only `network_access: true | false`.
- The GitHub App manifest sets no webhook (`trpc/ports/github-app.ts`: "the App needs no webhook"). The watcher polls every 60 seconds.
- Every factory file belongs to a module declared in `MODULES` (`scripts/fitness/check-factory-modules.ts`), and `.funny/**` is a default sensitive path, so a pull request that changes it is high risk.

## Goals / Non-Goals

**Goals:**

- Each of the seven parts ships and is useful on its own, in the order of the task groups.
- Every decision stays the server's, computed from stored state. A file in the repository changes defaults and declares resources; it never decides a run's route by itself.
- Files are read from the default branch only, at one commit per run, and that commit is recorded on the run.

**Non-Goals:**

- Natural-language transitions, a foreman worker, compatibility with the Open Factory Spec's file format.
- Moving member-only switches (enabled, mode, pull request comments) into the repository.
- Cron or arbitrary event triggers for the factory. Automations already cover cron, and the factory stays centred on issues.
- Declaring the runner's machine (image, CPU, setup commands). A run executes on the enabler's runner or sandbox.
- Scores or benchmark results that gate a merge.

## Decisions

### D1. The breakdown is a server query over stored runs

A new tRPC procedure `factory.outcomes` returns, for a project and a window (7, 30 or 90 days), one row per group. A group is (step, provider, model, flow commit). The figures per group are: runs, first review passed, mean agent fixes, CI rounds that ended red, runs merged, median step duration, median time to merge.

- **Why the server:** the client computes today's totals over the runs the view lists, which is the list's page, not the window. A query over `factory_runs` and the step journal is exact for the window and does not grow the run list's payload.
- **Attribution:** a figure about a step (duration, fixes after it) goes to that step's group. A figure about the run (merged, time to merge, first review) goes to the group of the run's implementing step, which is the step whose agent wrote the change. `review` and `triage` get their own groups with their durations and verdict counts.
- **Role agents:** the run records the resolved provider, model and effort of each role thread beside `roleThreads` when the role starts. Runs from before this change show the role as "not recorded", never a guess.
- **Prompt version:** `flowCommit` is the version key, since the flow's prompts are read at that commit. A built-in flow has no commit; its key is the server's build version, which the run records from now on.
- **Alternative rejected:** a materialized table of daily aggregates. The run counts are small (hundreds per project), so a query is enough, and a second copy of the figures could drift.

### D2. `.funny/factory.yaml` gives defaults; the member's row overrides only what the member set

The file is read with the flow, at the same default-branch commit, through the same repository reads (`flow` module). It is validated with a strict zod schema in `@funny/shared/contracts/factory-definition`; unknown keys fail, except keys starting with `x-`, which are ignored.

Keys the file may hold: `label`, `flow`, `max_concurrent`, `stage_limits`, `auto_merge`, `sensitive_paths`, the size gate keys, the batch keys, `dependencies`, `too_big`, `commit_spec_path`, `base_branch`, the lane keys, `stage_agents`, `step_overrides`, and, from later groups, `stages` (D3) and `intake` (D6).

Keys the file may never hold: `enabled`, `mode`, pull request comments. A push to the repository must not turn a factory on or make it admit issues by itself.

- **Precedence:** member's explicit value, then the file, then the built-in default. A new JSON column `factory_settings.overridden_fields` lists the fields the member set. The migration fills it with every field whose stored value differs from the column's default, so no existing factory changes behavior. Saving a setting adds its field; a "use the repository's value" action removes it.
- **Resolution in one place:** a pure `resolveFactorySettings(row, definition)` in the `definition` module returns the effective settings with the source of each value (`member`, `repository`, `default`). The `settings` module's readers call it; no other code reads the raw columns for an effective value.
- **A broken file:** an invalid file is reported in the settings screen and on the factory's `blocked_reason`. Runs already started keep the settings they recorded. The watcher admits nothing new until the file is fixed or removed, the same rule as a flow that fails to load.
- **Alternative rejected:** the file wins over the database. That would change every existing factory on the day a file is added and would let a merged pull request silently loosen a member's stricter setting.
- **Loosening through the file:** a pull request that edits `.funny/factory.yaml` is already high risk (`.funny/**`), so it needs a member's merge approval. The file only takes effect once merged to the default branch.

### D3. Stage environment: a secret allow-list and a host allow-list per step

```yaml
stages:
  implement:
    secrets: [NPM_TOKEN]
    network:
      allow: [github.com, registry.npmjs.org]
```

- **Secrets:** `secrets` is the list of project secret names the step's agent may receive. Omitted means every secret, as today. `[]` means none. The filter is applied in `resolveThreadSecrets`, the one reader, from the run's current step, after the personal override and the sandbox rule. A name in the list that no secret has is a warning in the settings screen, not a failure.
- **Network:** `network.allow` is a host allow-list for the step's agent. Omitted means open, as today. The run sends the policy with the agent start; the runner applies it through the provider's sandbox: Claude with `allowedDomains` and `strictAllowlist` (the mechanism the read-only start uses), with writes to the checkout allowed.
- **Fail closed:** a provider that cannot enforce a host list (Codex has only on or off; the others have nothing) refuses to start the step with a reason the run shows. It is never started open. The one exception is an empty list on Codex, which maps to `network_access: false`.
- **Read-only roles** keep their own rule (no network, no project secrets). A `stages` entry for a read-only stage is refused by validation.
- **First task is a spike:** confirm that a writable Claude start under the sandbox with a host allow-list can run the implement prompt end to end (install, test, commit, push, open the pull request) on a Linux runner in both sandbox modes (`detectReadOnlySandboxMode`). If it cannot, the network half of this group stops there and is reported; the secrets half does not depend on it.
- **Alternative rejected:** a worker file per stage, as in the spec (`workers/<name>/worker.md`). funny's stages are flow steps with prompts in `.funny/workflows/prompts/`; a second place for a stage's definition would split it again.

### D4. Declared gates are `approval` steps answered in the browser

A factory flow may contain an `approval` step. Its `when` is one of the flow's existing deterministic conditions; a step without `when` always opens.

- **State:** a gate answer is a row of a new table `factory_gate_answers` (run, step id, visit, state `open | approved | rejected`, the member, the comment, the head commit when the run has a pull request). Transitions are written with a compare-and-set from `open`, per `docs/architecture/state-machines.md`.
- **Waiting:** when the step opens, the run parks as waiting for a person with a reason `gate` that names the step and shows its message. The reason and the offered controls come from `@funny/shared/contracts/factory-run-vocabulary`, like every other reason.
- **Answering:** only a member's browser session answers, through a `factory.answerGate` tRPC procedure with `steer` on the project. An answer names the head commit the member saw; if the pull request's head moved, the answer is refused and the gate stays open. An agent can read that a gate is open (`funny_factory_run`) but has no tool to answer, the same rule as merge approval.
- **Output:** the step's output is `{ answer: "approved" | "rejected", comment }`, so a later `when` may read `<step>.json.answer`. With no outgoing condition on `rejected`, a rejected gate ends the run as needing a person.
- **Validation:** `validateFlow` refuses an `approval` step whose `when` is not a known condition, and one placed after `merge`.
- **Alternative rejected:** gates declared in `factory.yaml` and attached to steps by id. The flow file already is the graph; a gate is a node of it.

### D5. Scorers grade settled runs on a read-only role

`.funny/scorers/<slug>/scorer.md`: frontmatter (`name`, `target`: a list of step ids or `run`, `labels`: at least two `{ value, score }`, `passing_score`, `sampling_rate` 0 to 100, optional `agent`) and a body that is the rubric. Validation follows the spec's rule: at least one label at or above the passing score and one below.

- **When:** after a run settles as merged, a sweep in the watcher picks the scorers whose target the run has. Sampling is deterministic: a hash of the run id and the scorer's name, compared with the rate, so a restart picks the same runs.
- **How:** one read-only role thread per (run, scorer) through `role-runner`, with the agent from `resolveStageAgent` (a new stage `scorer`). Its inputs are written as `roleInputs`: the rubric, the issue's text, the pull request's diff, and the review verdicts. The role answers one label from the declared set and a short rationale; any other answer is discarded and recorded as failed.
- **Storage:** `factory_scores` (run, scorer name, the commit the scorer file was read at, label, score, rationale, thread, state). One row per (run, scorer); a compare-and-set claims it before the thread starts, so several server processes start one.
- **Limits:** a factory setting caps scorer threads per day (default 20). Over the cap, runs are skipped and counted as "not sampled".
- **No effect on the run:** a score changes only figures. Nothing in admission, review or merge reads `factory_scores` (a fitness rule on the module table: `landing`, `admission` and `engine` do not import `scorers`' store).
- **Untrusted text:** the diff and the issue are untrusted. The role has no network and no write access, and its only accepted output is a label from a fixed set, so the worst an injection does is a wrong label.
- **Shown in** the breakdown (D1) as a column per scorer: share of sampled runs at or above the passing score.
- **Alternative rejected:** grading the agent's conversation transcript, as the spec does. The diff and verdicts are the outcome; the transcript is large, costs more to grade, and adds more untrusted text. It can be added as a target later.

### D6. Webhooks wake the watcher; they never carry a decision

`POST /api/webhooks/github`, mounted before the session middleware.

- **Authentication:** GitHub's `X-Hub-Signature-256` HMAC over the raw body with the App's webhook secret, compared in constant time. A request without a valid signature gets 401 and a rate-limited audit record.
- **Duplicates:** `X-GitHub-Delivery` is inserted into `factory_webhook_deliveries` with a unique key; a repeated id is answered 200 and ignored. Rows older than a week are removed.
- **Effect:** the payload is used only for the repository's name and the event's type. The handler marks that repository's factories as due, and the watcher runs their tick at once (one coalesced tick per repository per second). Every fact still comes from the watcher's own reads of GitHub. A forged or replayed event can therefore cause at most an extra poll.
- **Polling stays:** the 60-second poll remains for Apps without a webhook and as the safety net. A factory whose repository delivered a webhook in the last ten minutes polls every five minutes instead.
- **The App:** the manifest gains `hook_attributes` and the four events; the secret is generated at connect time and stored encrypted with the App's key. An App connected before this change has no secret; the settings screen says webhooks are off and how to add them. `GITHUB_APP_WEBHOOK_SECRET` wins over the stored one, like the other App variables.
- **Declared intake:** `intake` in `factory.yaml` is a list of `{ label, flow }`. Without it, the factory's one label and flow apply, as today. Two entries with the same label fail validation. An issue with labels of two entries takes the first in file order.
- **Alternative rejected:** acting on the payload (admit the issue it names). That would make an unauthenticated body an input to admission.

### D7. Benchmarks are trials outside the run pipeline

`.funny/benchmarks/<suite>/suite.yaml`: `name`, `tasks` (each `{ issue, base_sha }` with a 40-character SHA), `configurations` (each a name and a `stage_agents` map), and `max_trials`.

- **Start:** a member with `manage` starts a suite from the factory view. The confirm dialog shows the number of trials (tasks × configurations) and refuses over `max_trials` (default 20). There is no automatic or scheduled start.
- **A trial** is a row of `factory_benchmark_trials` (suite run, task, configuration, state, branch, thread, results), not a `factory_runs` row: it never appears on the board, in admission or in the merge queue. Its states are a declared machine (`queued → running → proved | failed | cancelled`).
- **Execution:** triage's stored contract of the original run is reused when it exists; then the flow's implementing steps run on a worktree thread at `base_sha` with the configuration's agents; then the regression proof runs for the trial's head. No pull request, no CI, no review, no merge. The branch `factory/bench/<suite>/<task>/<configuration>` is pushed for the proof's clean checkout and deleted when the trial ends.
- **Measures:** proof passed, scorer labels (D5, sampling ignored: every trial is scored), duration, agent fixes.
- **Leakage:** the trial's checkout is a fresh clone limited to `base_sha` and its ancestors, so the solution's commits are not in its object store. The issue text given to the agent is the issue's body and the comments from before the original run started. With D3's network policy the configuration should declare an allow-list without the repository's host for reads; where the provider cannot enforce one, the result is marked "network open".
- **Concurrency:** trials count toward the factory's `max_concurrent`, so a suite cannot starve live runs; live runs are admitted first.
- **Depends on** D5 for labels and benefits from D3. Without scorers configured, a trial reports the proof and timings only.
- **Alternative rejected:** running trials as normal runs with a "no merge" flag. Every gate, queue and board query would need the flag, and one missed check would merge a benchmark.

### D8. Module layout

New modules under `services/factory/`, each with an `index.ts` and a row in `MODULES`: `outcomes` (reads runs and the journal; database allowed), `definition` (pure parsing and resolution; no database), `gates` (store and state machine), `scorers` (files, sweep, store), `intake` (webhook verification, deliveries, due marks), `benchmarks` (suites, trials). `engine` imports `gates`, `scorers`, `intake` and `benchmarks`; none of them imports `engine`. No exception is added to `EXCEPTIONS`.

## Risks / Trade-offs

- [Seven parts in one change is large] → each task group is independently shippable and ends with its own tests and docs; the change can be archived after any group by moving the rest to a follow-up change.
- [The file and the database disagree and a member does not know which applies] → the settings screen shows the source of every value and an action to drop the member's override.
- [A network allow-list breaks the implementer in ways that look like agent failures] → the group starts with the spike; a blocked host is logged by the sandbox and shown on the run as a refused connection with the host's name.
- [A gate left unanswered parks a run forever] → the board's "needs a person" count includes open gates, and `timeout_ms` on the step ends the run as needing a person.
- [Scorer cost grows with volume] → sampling rate per scorer and the daily cap per factory.
- [A leaked webhook secret lets someone trigger polls] → the effect is bounded to extra reads, coalesced per repository per second; rotating the secret is one action in the App settings.
- [Benchmark results are noisy with few tasks] → the result screen shows counts, never a percentage alone, and says when a configuration has fewer than five trials.
- [Old runs lack role agents and a build version] → shown as "not recorded" and left out of grouped figures rather than assigned to a group.

## Migration Plan

1. Each group adds its own migrations (new tables and nullable columns only), in both dialects. No existing column changes meaning.
2. `overridden_fields` is backfilled in its migration from values that differ from the column default, so every factory keeps its behavior on the day group 2 deploys.
3. Groups 3 and 7 need a runner deploy as well as a server deploy (the agent start accepts a network policy). The server sends a policy only to a runner that reports the capability; an older runner makes the step refuse, never run open.
4. Group 6 needs the App's webhook configured; without it nothing changes.
5. Rollback of any group is a deploy of the previous build: new tables and columns are unused by older code, and a `factory.yaml`, scorer or suite file is ignored by a build that does not read it.

## Open Questions

- Which window the breakdown opens on by default (30 days proposed). It changes no contract.
- Whether the daily scorer cap is per factory or per project. Per factory is proposed; the table stores the factory id either way.
