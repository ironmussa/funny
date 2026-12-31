# packages/server/src/services/factory — CLAUDE.md

The server-run issue factory. How a run goes, every state and every setting is in [openwiki/architecture/issue-factory.md](../../../../../openwiki/architecture/issue-factory.md): read the section for what you change. This file holds the rules that a change must keep. The server's own rules (runner access, data channel, secrets, logging) are in `packages/server/CLAUDE.md` and are not repeated here.

## Who the factory acts as

- **It runs AS THE ENABLER.** `engine/factory-watcher.ts` polls each enabled factory's repository for labelled issues and runs its flow (`issue-to-merge` by default, read from the repository's DEFAULT branch) through `engine/factory-flow-runs.ts` and the server `ActionProvider` (`engine/factory-action-provider.ts`). Agent steps are threads on the enabler's runtime (later steps follow up on the first thread); `wait_ci` / `merge` use the GitHub App token capped by the enabler.
- **Each tick asks `mayStartWork`** (`server/services/work-access.ts`): the enabler must be an active account that still holds `steer` on the project. Otherwise the factory is turned off, audited.
- **Only a member's browser session approves a merge**, for the commit shown (`expectedSha`). An agent only ASKS for an approval. Do not add a path from the runner's data channel to `approveMerge`.
- **Take-over** happens only on the thread OWNER's follow-up, never a steer sharee's. Stop / retry / take-over live in `engine/factory-run-control.ts`.
- **Restart:** runs resume by replaying their recorded threads.

## Modules (`factory-module-boundaries`)

- **One folder per responsibility.** Put a new file in a module, never at the folder's root. Code outside a module imports only its `index.ts`; export a name from the index only when code outside the module uses it.
- **One table decides the imports:** `MODULES` in `scripts/fitness/check-factory-modules.ts` (`fitness:factory-modules`, in `bun run lint`) says which module may import which, and which may read the database or another server service.
- **No exception is declared** (`EXCEPTIONS` is empty). `roles` imports nothing of `engine`, and a role reaches its thread only through `role-runner` (openspec `factory-role-runner`). Adding an exception needs a design.
- **What the main modules are for:**
  - `notices`: change notices for the browser relay (openspec `factory-change-events`). It imports nothing; `runs`, `gates` and `engine` import it.
  - `host`: the two ports to the system that hosts the factory's issues and code, `IssueTracker` and `CodeHost`, and the records rules read of it. It imports no other module.
  - `github`: GitHub's adapter of those ports.
  - `landing`: merge queue, batches, merge lane.
  - `role-runner`: a read-only role's thread, from launch or adoption to its validated answer and freed checkout; its titles.
  - `roles`: triage, review, sentinel, spec.
  - `admission`: which queued run starts and why each other one waits. It is pure: the watcher reads the facts it asks for.
  - `engine`: watcher, flow runs, action provider, queue, run control.
  - The others (`test-guard`, `runs`, `runner-jobs`, `flow`, `flow-setup`, `proof`, `lanes`, `settings`, `definition`, `gates`, `intake`, `benchmarks`, `scorers`, `outcomes`, `durability`) are in the table.

## Only `github` knows GitHub (`factory-host-ports`)

Design: [ADR 0003](../../../../../docs/adr/0003-factory-host-ports.md).

- **The check fails** (`fitness:factory-modules`) on a factory file outside `github` that imports `@funny/core/github-app` or names a `Github…` identifier.
- **Only `engine` imports `github`**, at `resolveFactoryHost` (`engine/factory-host.ts`).
- **A rule takes the port members it uses** (`Pick<CodeHost, …>`) and decides a failure from `HostCallError.kind`, never an HTTP status.
- **Two members a host may lack:** `dependencies` and `pullRequests.queue` are `null` when absent. Handle both.
- **Add a host type to `host/`**, never an import of the client package.

## Steps

- **Six step capabilities** (`engine/factory-step-capabilities/`, openspec `factory-step-capabilities`), built once per attempt, are the only way a step reaches the run, its threads, its issue, its pull request, the factory's gates and its other runs. Each step module takes the ones it uses (`Pick<StepCapabilities, …>`).
- **No member is optional.** A feature a host lacks is `null`, checked at compile time. Add a step input to its capability and builder, never as a new optional field.
- **Tests** build the provider from a flat host with `testProvider` (`engine/factory-step-capabilities/testing.ts`).
- **Stage agents** (openspec `factory-stage-agents`): every agent thread the factory starts that is not a `spawn_agent` step (triage, spec, review, comment triage, sentinel, lane sync / finish / finish analysis, flow setup) resolves its provider, model and effort with `resolveStageAgent`: the member's choice per stage (`stageAgents`), then the flow step's options, then the project's defaults.
- **A read-only stage runs only on `claude` / `codex`.** On another provider it is refused, never moved to another provider.
- **Sandbox:** the factory's sandbox refuses a `windows` variant, which runs no read-only thread (`sandboxVariantRunsReadOnly`).

## Turning a factory on, and flow setup (`factory-flow-bootstrap`)

- **Enabling gates on `validateFlow`** (`settings/factory-settings.ts`): it is refused with `409 flow-not-ready` or `503 flow-not-checked` unless the configured flow loads and is proof-ready.
- **Guided flow setup** (`flow-setup/factory-flow-setup.ts`, table `factory_flow_setups`) runs a `factory-setup` worktree thread on the member's own runner with deterministic stack detection (`detectTestStack`).
- **Every generated `regression_proof` rule is verified in a clean checkout at the base commit**, never the agent's worktree.
- **It commits only after the member confirms**, with a pull request as the fallback when branch rules reject a direct push.

## Review, risk and merge

- **A `review` step** (`roles/factory-review.ts`) judges the pull request's head commit on its own read-only thread, never the implementer's.
- **`merge` needs** the review's passing verdict for the commit it merges and an allowed risk class. The sensitive paths are `DEFAULT_SENSITIVE_PATHS` in `test-guard/factory-risk.ts`: `.funny/**`, `.funny.json`, agent instructions and settings, package manager configuration.
- **One merge at a time per repository**, on a branch brought up to date with its base (`landing/factory-merge-lane.ts`). Where the base requires GitHub's merge queue, the factory lets go of the lane once GitHub accepted the pull request, so GitHub batches the merges.
- **Kinds of change (`factory-change-kinds`).** What the regression proof runs depends on the kind triage names in the contract or a member sets (`factory.setChangeKind`, `steer`, audited; never an agent's tool): `behavior` (default, strict), `tests`, `cleanup`. The kind is a claim: `proofPlanOf` (`test-guard`) checks it for each head against the flow's `change_kinds` and the pull request's files, and what does not hold is proved as `behavior`. Do not read a kind anywhere else to skip a proof.

## Gate outcomes (`factory-gate-outcomes`)

- **Each gate decision** (triage, spec, admission, CI, review, proof, risk, merge, integrate, PR comments) is a row in `factory_gate_outcomes`, written only by `runs/factory-gate-outcomes.ts` (steps go through `record.gates`) and resolved once by compare-and-set.
- **No gate reads it.** It is an audit record: `scripts/factory-gate-audit.ts`.

## Run controls and the agent's tools

- **One vocabulary (`factory-run-vocabulary`).** Which controls a run offers, and its reason, are decided once on the server from the stored run (`offeredFactoryRunControls` / `decodeFactoryRunReason` in `@funny/shared/contracts/factory-run-vocabulary`) and sent with every run view. The run control refuses a control the run does not offer. The board and the agent only word what they get (`fitness:factory-run-vocabulary`).
- **`funny_factory_*` MCP tools** (`engine/factory-agent-tools.ts`, openspec `factory-agent-tools`): a thread's agent reaches its OWNER's factory. It lists runs, reads one in detail (steps, triage, reviews, threads by role, and who applied which control from which thread), and applies the named controls the board has: retry, stop, mark done, close a replaced run's pull request. It never names a state.
- **`funny_factory_send_issues`** (`data:factory_submit_issues`) is the Issues tab's send (`createIssueSender`), with the factory's default flow unless one is named. It never creates an issue, and it is never available from an automation's thread, which only reads.
- **The `factory` tRPC group** (`trpc/ports/factory.ts`) is the member's side: the caller's own factory per project. Saving settings needs `steer`. The approval requests agents made are declined there, or answered by approving the run.
- **An automation's permanent issue** (the one that groups the issues its runs open) is refused by the factory.

## Holds and pauses

- **Account usage limit (`factory-account-limit-pause`).** The runner reports a turn cut by the provider account's usage limit as `errorReason: 'account_limit'` (with the reset time) on `agent:result`. The factory's thread waiter does not fail such a step: through the run's `accountLimit` hooks it notes the enabler's pause (`factory_account_pauses`, compare-and-set in `runs/factory-account-pauses.ts`), shows the run's `account-limit` reason, and continues the same thread once the pause lifts or the run is its probe.
- **While the pause holds**, each tick moves it along (`engine/factory-account-limit.ts`: a probe after the reset, back to paused when lost), admits nothing and fires no trigger. `factory.resumeAccountLimit` (`steer`, audited) is Resume now.
- **Account usage threshold (issue #799).** Before that limit, a factory admits no new run and fires no trigger while its enabler's `five_hour` usage is at `usageHoldPercent` (90 by default, member-only) or above.
  - The reading comes from `agent:account` events of the member's own runners, never of a sandbox. A sandbox agent's usage is read by the LLM proxy from Anthropic's answers (`llm-proxy/anthropic-usage.ts`).
  - Both are kept in `factory_account_usage`, written only by `runs/factory-account-usage.ts`.
  - The hold is computed at each tick (`engine/factory-account-usage.ts`), never stored, and whatever is not known admits.

## After the merge, and pull request comments

- **Merge durability (`factory-outcomes-over-time`).** For 14 days after a run merges, the watcher's `merge durability` phase (`engine/factory-durability-sweep.ts`) checks hourly for its merge reverted, its issue reopened or a follow-up issue referencing it, through `IssueTracker.activitySince` / `CodeHost.commitsSince`. It records `held` or `regressed` once in `factory_merge_checks` (module `durability`, compare-and-set). The outcome breakdown and the run view read it; no gate does, and a result never changes the run.
- **Pull request comments (`factory-pr-comments`)** are opt-in per factory (`pr_comments_since`).
  - The watcher records comments on a run's open pull request in `factory_pr_comments` (`runs/factory-pr-comments.ts`, a compare-and-set state machine).
  - Only comments from writers and listed bots count, never the factory's own (marked with `PR_COMMENT_MARKER`).
  - A recorded comment the factory has not acted on holds `merge` (`pull request comments`).
  - For a parked run, a read-only comment triage (`roles/factory-pr-comments.ts`, started and polled by `engine/factory-pr-comment-sweep.ts`) answers each comment. The server posts the replies from templates.
  - Requested changes go to the implementing thread as triage's restatement, never the comment's text. A new head then reopens the run like a take-over.
- **A lane's finish pull request is not a run** (openspec `factory-delivery`). Its comments belong to the lane (`lane_id`), and each requested change opens a follow-up issue with the lane's label that the factory works in the lane (`roles/factory-lane-pr-comments.ts`, `engine/factory-lane-comment-sweep.ts`). A merged run is never reopened, and the finish pull request is rebuilt once those runs merged.
