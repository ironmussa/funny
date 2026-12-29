// Issue factory and workflow tables of the SQLite schema (re-exported from
// `../schema.sqlite.js`).
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

import { projects, threads } from './runtime-tables.js';

/**
 * Per-(project, user) issue factory (change issue-factory): a toggle plus the
 * watched label, the flow to run, and how many issues may be in flight. One row
 * per user per project; runs hang off `factory_runs`.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factorySettings = sqliteTable(
  'factory_settings',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    enabled: integer('enabled').notNull().default(0),
    label: text('label').notNull().default('ready-for-agent'),
    flowName: text('flow_name').notNull().default('issue-to-merge'),
    maxConcurrent: integer('max_concurrent').notNull().default(2),
    /** The account's 5-hour usage, in percent, at which no new run is admitted (issue #799); null: 90. */
    usageHoldPercent: integer('usage_hold_percent'),
    /** Why the watcher cannot make progress now (runner offline, App missing…); null when it can. */
    blockedReason: text('blocked_reason'),
    /**
     * What the factory admits (change factory-manual-queue): `manual`, only the
     * issues sent to it; `automatic`, also the open issues carrying `label`.
     */
    mode: text('mode').notNull().default('manual'),
    /** Which reviewed changes the factory merges by itself: `low_risk` or `all`. */
    autoMerge: text('auto_merge').notNull().default('low_risk'),
    /** JSON array of globs that make a change high risk, besides the default list. */
    sensitivePaths: text('sensitive_paths'),
    /** More counted lines than this make a change high risk (null: 400). */
    /** 1: a change over `maxLowRiskLines` is high risk (null / 0: its size does not count). */
    sizeGateEnabled: integer('size_gate_enabled'),
    maxLowRiskLines: integer('max_low_risk_lines'),
    approvalAdjustMaxLines: integer('approval_adjust_max_lines'),
    /** JSON array of globs whose lines do not count toward a change's size, besides the default list. */
    sizeIgnoredPaths: text('size_ignored_paths'),
    /** JSON array of globs whose files never make runs wait for each other; null: the default list. */
    overlapIgnoredPaths: text('overlap_ignored_paths'),
    /** JSON object: runs inside a flow node at once, per node id. */
    stageLimits: text('stage_limits'),
    /** The merge queue's batch size (null: 5) and wait in ms (null: 60 000). */
    batchSize: integer('batch_size'),
    batchWaitMs: integer('batch_wait_ms'),
    /** `stack` (an issue starts on its blocker's branch) or `wait` (null): D10. */
    dependencies: text('dependencies'),
    /** `split` (open a too-large issue's parts as issues) or `ask` (null): comment the split. */
    tooBig: text('too_big'),
    /** Where the implementer commits an approved spec (relative directory), or null. */
    commitSpecPath: text('commit_spec_path'),
    /** 1: a run parked for a member's approval keeps its likely paths (null / 0: it holds none). */
    holdPathsAwaitingApproval: integer('hold_paths_awaiting_approval'),
    /** The branch the factory merges into; null: the repository's default branch. */
    baseBranch: text('base_branch'),
    /** What a label starts with to name a lane (change factory-lanes); null: `lane:` (`feature:` on rows from before migration 141). */
    laneLabelPrefix: text('lane_label_prefix'),
    /** What a lane's branch starts with; null: `lane/` (`feature/` before migration 141). */
    laneBranchPrefix: text('lane_branch_prefix'),
    /** The branch a lane's finish pull request merges into ("Finish into"); null: the "merge into" branch. */
    laneFinishBranch: text('lane_finish_branch'),
    /** JSON object of the factory's per-step overrides (`FactoryStepOverrides`), or null. */
    stepOverrides: text('step_overrides'),
    /** JSON object of the factory's per-own-stage agents (`FactoryStageAgents`), or null. */
    stageAgents: text('stage_agents'),
    /**
     * When the member turned pull request comments on (openspec factory-pr-comments, D1): only
     * comments written since are read. Null: off.
     */
    prCommentsSince: text('pr_comments_since'),
    /** JSON array of bot logins whose pull request comments count; null: none. */
    prCommentBots: text('pr_comment_bots'),
    /** JSON array of definable field names explicitly overridden by the member (openspec factory-definition-and-measurement, D2). */
    overriddenFields: text('overridden_fields'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [uniqueIndex('factory_settings_project_user').on(t.projectId, t.userId)],
);

/**
 * One factory run per admitted issue (change issue-factory). At most one run
 * per issue is in flight: the partial unique index
 * `factory_runs_one_active_per_issue` (migration 098; since 134 it leaves out
 * every terminal state, `done` included) enforces it.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factoryRuns = sqliteTable('factory_runs', {
  id: text('id').primaryKey(),
  factoryId: text('factory_id')
    .notNull()
    .references(() => factorySettings.id, { onDelete: 'cascade' }),
  /** The run's issue; `0` for a run without one (mapped to null in `factory-runs.ts`). */
  issueNumber: integer('issue_number').notNull(),
  /** The issue's title when the run learned it (queued, or its flow read the issue); null before. */
  issueTitle: text('issue_title'),
  prUrl: text('pr_url'),
  state: text('state').notNull().default('queued'),
  currentStep: text('current_step'),
  /** JSON array of the thread ids the run's thread steps created. */
  threadIds: text('thread_ids'),
  /**
   * Set while an agent step's thread is being started and not yet recorded, so
   * a run resumed after a crash adopts that thread instead of starting another.
   */
  launchStartedAt: text('launch_started_at'),
  startedAt: text('started_at').notNull(),
  completedAt: text('completed_at'),
  /** What started the run: `manual` (a sent issue), `label`, `schedule` or `run_now`. */
  source: text('source').notNull().default('label'),
  /** The flow the run executes; null on rows from before runs recorded their own. */
  flowName: text('flow_name'),
  /** Position in the factory's queue while the run is `requested`. */
  queueOrder: integer('queue_order'),
  /** JSON: why a `requested` run is not admitted yet (a blocker), or null. */
  waitReason: text('wait_reason'),
  /** JSON `FactoryUnlinkedBlockers`: blockers its issue names only in its text; null before that was looked at. */
  unlinkedBlockers: text('unlinked_blockers'),
  /** When the run left the queue (`requested` → `queued`). */
  admittedAt: text('admitted_at'),
  /** JSON array of the flow's step names, in order: the run's step chain in the thread view. */
  flowSteps: text('flow_steps'),
  /** Why the run failed (the flow's error), or null; cleared when it is retried. */
  failureReason: text('failure_reason'),
  /** JSON counters of the run's integration (`FactoryRunMetrics`), or null before any. */
  metrics: text('metrics'),
  /** JSON: the last regression proof of the run (`RegressionProofRecord`). */
  regressionProof: text('regression_proof'),
  /** JSON array of the review verdicts of the run's pull request, one per commit. */
  reviews: text('review_verdicts'),
  /** JSON: the risk class of the last classified commit (`FactoryRisk`). */
  risk: text('risk'),
  /** JSON: what triage decided about the issue (`FactoryTriage`): the contract, or what it asked. */
  triage: text('triage'),
  /** Where the run's flow came from: `repository` or `built-in`; null on runs from before. */
  flowSource: text('flow_source'),
  /** The default-branch commit a repository flow (and its prompt files) was read at. */
  flowCommit: text('flow_commit'),
  /** The server build version a built-in flow ran with; null for a repository flow or older runs. */
  flowBuildVersion: text('flow_build_version'),
  /** The default-branch commit `.funny/factory.yaml` was read at; null when none was used. */
  definitionCommit: text('definition_commit'),
  /** JSON array of the options each agent step ran with (`FactoryStepOptionsRecord[]`). */
  stepOptions: text('step_options'),
  /** The node its `merge` regenerates the change with (`merge.regenerate`), or null: merged alone. */
  regenerateNode: text('regenerate_node'),
  /** An early integration waiting for the step that holds the checkout (D8), or null. */
  integrationPendingAt: text('integration_pending_at'),
  /** JSON: the run this one is stacked on (D10: run id, issue, branch, retargeted), or null. */
  stackedOn: text('stacked_on'),
  mergeApproval: text('merge_approval'),
  /** JSON `FactoryRiskWaiver`: a member marked the run as a lint cleanup; null otherwise. */
  riskWaiver: text('risk_waiver'),
  /** JSON `FactoryMemberChangeKind`: the kind of change a member set on the run; null otherwise. */
  changeKind: text('change_kind'),
  // Who put the run on hold, why, when and from which state (JSON, `FactoryRunHold`).
  hold: text('hold'),
  /** JSON array of the role threads (triage, review) the run started (`FactoryRoleThread[]`). */
  roleThreads: text('role_threads'),
  /** JSON `FactoryRunSpec`: the spec writer's thread, latest result and approval; null without one. */
  spec: text('spec'),
  /** The schedule trigger that started the run (change flow-triggers); null otherwise. */
  triggerId: text('trigger_id'),
  /** The trigger's name when the run started, kept for display after an edit or a delete. */
  triggerName: text('trigger_name'),
  /** JSON object of the input values the trigger supplied; null for an issue run. */
  inputs: text('inputs'),
  /**
   * The branch the run starts from and merges into, decided at admission
   * (change factory-lanes, D2); null on runs from before: the factory's setting.
   */
  baseBranch: text('base_branch'),
  /** The lane it was admitted to (the lane's name), or null: the factory's own branch. */
  lane: text('lane'),
  /** The commit the run's merge made on its base branch; null until it merges. */
  mergeSha: text('merge_sha'),
  /** The branch its pull request merges into, as the factory last saw it; null before one (and on older runs). */
  prBase: text('pr_base'),
  /**
   * JSON `FactoryRunRoute`: the branches the sender chose for this run instead
   * of the factory's settings (change factory-lanes, D13); null: the settings.
   */
  requestedRoute: text('requested_route'),
  /**
   * JSON `FactoryMergeWait`: where a merging run's merge waits, as its merge
   * lane records it (CI on the updated branch, GitHub's merge queue), that
   * the run's CI reads wait for GitHub, or the wait of a `waiting_ci` run for
   * the one it is stacked on; null otherwise (openspec factory-run-waits).
   */
  mergeWait: text('merge_wait'),
  /**
   * The auto-merge policy the run's flow runs with (`low_risk` / `all`): its
   * factory's setting with `.funny/factory.yaml` applied, as its merge gate
   * reads it; null before its flow started (openspec factory-run-waits).
   */
  autoMerge: text('auto_merge'),
  /**
   * The summed cost in USD of the run's agent threads (implementing and role),
   * written when it ends; null while it runs and when no thread reported a
   * cost (openspec factory-outcomes-over-time, D1).
   */
  costUsd: real('cost_usd'),
});

/**
 * A lane of a factory (change factory-lanes): the issues labelled
 * `<lane label prefix><name>` run on `branch`. Created when the factory first
 * admits such an issue. `sync_state` is the lane-sync machine of
 * `factory-lane-sync.ts`, written with compare-and-set.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factoryLanes = sqliteTable(
  'factory_lanes',
  {
    id: text('id').primaryKey(),
    factoryId: text('factory_id')
      .notNull()
      .references(() => factorySettings.id, { onDelete: 'cascade' }),
    /** The lane's name, lower-cased: the label without its prefix. */
    name: text('name').notNull(),
    branch: text('branch').notNull(),
    /** The branch it was cut from and syncs with; null: the factory's "merge into" branch. */
    baseBranch: text('base_branch'),
    /** The branch its finish pull request merges into; null: the factory's "Finish into". */
    finishBranch: text('finish_branch'),
    /** `active` → `finished` (its final pull request merged). */
    state: text('state').notNull().default('active'),
    /** Why the repository's workflows may not run for this branch, or null. */
    ciWarning: text('ci_warning'),
    createdAt: text('created_at').notNull(),
    /** `idle` | `merging` | `resolving` | `checking` | `needs_human`. */
    syncState: text('sync_state').notNull().default('idle'),
    /** The base head the sync in flight brings in. */
    syncBaseSha: text('sync_base_sha'),
    syncPrNumber: integer('sync_pr_number'),
    syncThreadId: text('sync_thread_id'),
    /** When the agent turn the sync last judged ended: a later turn has another value. */
    syncTurnAt: text('sync_turn_at'),
    syncAttempts: integer('sync_attempts').notNull().default(0),
    syncStartedAt: text('sync_started_at'),
    syncError: text('sync_error'),
    /** The base head the lane's branch last took in. */
    lastSyncedBaseSha: text('last_synced_base_sha'),
    /** When the lane was last found to contain its base's head (ISO). */
    lastSyncedAt: text('last_synced_at'),
    /** The pull request that merges the lane into the factory's base, once asked. */
    finishPrNumber: integer('finish_pr_number'),
    /**
     * Building the finish pull request when "Finish into" lacks the lane's base
     * (D8): `idle` | `resolving` (an agent settles the picks that conflict) |
     * `needs_human`.
     */
    finishState: text('finish_state').notNull().default('idle'),
    /** The branch the finish pull request being built merges into. */
    finishInto: text('finish_into'),
    /** The lane's base, which `finish_into` does not contain. */
    finishFrom: text('finish_from'),
    finishThreadId: text('finish_thread_id'),
    /** When the agent turn the finish last judged ended. */
    finishTurnAt: text('finish_turn_at'),
    finishAttempts: integer('finish_attempts').notNull().default(0),
    finishStartedAt: text('finish_started_at'),
    finishError: text('finish_error'),
    /**
     * The review decision on the open finish pull request (`none` | `approved` |
     * `changes_requested`), as the watcher last read it (openspec factory-delivery, D4).
     */
    finishReview: text('finish_review'),
    /** The thread of the agent analysing the open finish pull request, while it runs. */
    finishAnalysisThreadId: text('finish_analysis_thread_id'),
    /** When the finish pull request was last built (opened, or rebuilt), ISO. */
    finishBuiltAt: text('finish_built_at'),
    /** JSON `{ lane, paths }[]`: the other lanes whose merge with this one conflicts (D7). */
    conflicts: text('conflicts'),
    /** When the cross-lane conflict check last ran for this lane. */
    conflictsCheckedAt: text('conflicts_checked_at'),
    /** Why the last cross-lane check could not run (an old git on the runner), or null. */
    conflictsNote: text('conflicts_note'),
  },
  (t) => [uniqueIndex('factory_lanes_factory_name').on(t.factoryId, t.name)],
);

/**
 * What starts a factory flow besides an issue (change flow-triggers): a cron
 * schedule with a flow and input values. `next_run_at` is taken with a
 * compare-and-set, so one server instance starts each occurrence.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factoryTriggers = sqliteTable('factory_triggers', {
  id: text('id').primaryKey(),
  factoryId: text('factory_id')
    .notNull()
    .references(() => factorySettings.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  kind: text('kind').notNull().default('schedule'),
  schedule: text('schedule').notNull(),
  flowName: text('flow_name').notNull(),
  /** JSON object of the input values each run gets. */
  inputs: text('inputs'),
  enabled: integer('enabled').notNull().default(1),
  nextRunAt: text('next_run_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/**
 * A provider account's usage limit that pauses its member's issue factories
 * (openspec factory-account-limit-pause, D3). One row per member and provider
 * while the limit lasts; a lifted pause is deleted. `state` is `paused` or
 * `probing` (one waiting run checks the limit lifted), written only by
 * `runs/factory-account-pauses.ts` with compare-and-set.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factoryAccountPauses = sqliteTable(
  'factory_account_pauses',
  {
    userId: text('user_id').notNull(),
    /** The agent provider whose login hit the limit (`claude`). */
    provider: text('provider').notNull(),
    state: text('state').notNull().default('paused'),
    /** When the provider said the limit resets (ISO 8601), or null when unknown. */
    resetsAt: text('resets_at'),
    /** The provider's limit window (`five_hour`, `seven_day`, …), when known. */
    window: text('limit_window'),
    /** The waiting run woken to check the limit lifted (`probing`). */
    probeRunId: text('probe_run_id'),
    probeStartedAt: text('probe_started_at'),
    openedAt: text('opened_at').notNull(),
    /** The last time the limit was seen or the pause moved. */
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.provider] })],
);

/**
 * The last 5-hour usage a member's runner reported of a provider login (issue
 * #799): one row per member, provider and execution profile, written only by
 * `runs/factory-account-usage.ts`. An issue factory admits nothing new while
 * its member's usage is at the factory's threshold.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factoryAccountUsage = sqliteTable(
  'factory_account_usage',
  {
    userId: text('user_id').notNull(),
    /** The agent provider the login belongs to (`claude`). */
    provider: text('provider').notNull(),
    /** The execution profile that names the login; empty: the runner's default login. */
    profileId: text('profile_id').notNull(),
    /** Percent of the 5-hour window used; null when the provider did not say. */
    utilization: real('utilization'),
    /** When the window resets (ISO 8601), or null when unknown. */
    resetsAt: text('resets_at'),
    /** When the runner read it (ISO 8601). */
    readAt: text('read_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.provider, t.profileId] })],
);

/**
 * A base branch that turned red after a factory merge (change
 * factory-agent-roles, D10). At most one not-closed incident per repository
 * and base branch: the partial unique index `factory_incidents_one_open`
 * (migration 111) enforces it. Admissions of every factory on the repository
 * pause while one is open.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factoryIncidents = sqliteTable('factory_incidents', {
  id: text('id').primaryKey(),
  /** `owner/name`. */
  repo: text('repo').notNull(),
  baseBranch: text('base_branch').notNull(),
  /** `confirming` → `open` → `investigating` → `reported` → `closed` (`factory-incidents.ts`). */
  state: text('state').notNull().default('open'),
  /** The red commit of the base branch when the incident opened. */
  redSha: text('red_sha').notNull(),
  /** JSON array of the factory merges the sentinel may name. */
  candidates: text('candidates').notNull(),
  /** The factory whose tick opened it: it runs the sentinel, as its enabler. */
  openedByFactory: text('opened_by_factory').notNull(),
  /** JSON array of the factories whose admissions it paused (they may close it). */
  affectedFactories: text('affected_factories'),
  sentinelThreadId: text('sentinel_thread_id'),
  /** JSON: what the sentinel answered and what was done (`FactoryIncidentResult`). */
  result: text('result'),
  openedAt: text('opened_at').notNull(),
  closedAt: text('closed_at'),
  /**
   * Who closed it: a user id, `green` when the base branch recovered,
   * `unrelated`, or `flaky` when its failed checks passed when run again.
   */
  closedBy: text('closed_by'),
  /** JSON: the re-run of its failed checks (`FactoryRecheck`), when one was asked. */
  recheck: text('recheck'),
  /** The red commit the base branch was last seen at, when it moved past `red_sha`. */
  seenSha: text('seen_sha'),
});

/**
 * A test (or a check, when its log named none) that failed on a base branch and
 * passed when run again (openspec factory-flaky-base-recheck, D6): one row, and
 * one issue, per test and repository. Written only by `roles/factory-flaky-tests.ts`.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factoryFlakyTests = sqliteTable(
  'factory_flaky_tests',
  {
    id: text('id').primaryKey(),
    /** `owner/name`. */
    repo: text('repo').notNull(),
    /** Hash of the check's and the test's name. */
    key: text('key').notNull(),
    /** The test's name, or the check's. */
    title: text('title').notNull(),
    issueNumber: integer('issue_number'),
    issueUrl: text('issue_url'),
    timesSeen: integer('times_seen').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
    /** The factory that writes its issue, as its enabler. */
    factoryId: text('factory_id').notNull(),
    /** JSON: the failure its issue does not tell yet, or null when it does. */
    pending: text('pending'),
    /** When a server last took `pending` to write it. */
    askedAt: text('asked_at'),
    /** When the issue was first asked for, until its number is known. */
    firstAskedAt: text('first_asked_at'),
  },
  (t) => [uniqueIndex('factory_flaky_tests_repo_key').on(t.repo, t.key)],
);

/**
 * An agent's request that the member approve merging a held high-risk change
 * (openspec factory-agent-tools). Bound to one run and one commit; at most one
 * `pending` request per run (the partial unique index
 * `factory_approval_requests_one_pending`, migration 127). The request is never
 * what is approved: the member approves the run's commit, and that closes it.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
/**
 * What people and listed bots wrote on a factory run's pull request (openspec
 * factory-pr-comments, D2): one row per GitHub comment, a state machine
 * written with compare-and-set (`factory-pr-comments.ts`). `body` is untrusted
 * text: it only reaches the read-only comment triage, as a role input.
 */
export const factoryPrComments = sqliteTable('factory_pr_comments', {
  id: text('id').primaryKey(),
  /** The run whose pull request it is on; null for a lane's finish pull request (`laneId`). */
  runId: text('run_id'),
  /** The lane whose finish pull request it is on (openspec factory-delivery, D5); null for a run's. */
  laneId: text('lane_id'),
  factoryId: text('factory_id').notNull(),
  /** `review` | `review_comment` | `issue_comment`: with `githubId`, unique per owner. */
  kind: text('kind').notNull(),
  githubId: text('github_id').notNull(),
  author: text('author').notNull(),
  body: text('body').notNull(),
  url: text('url').notNull(),
  path: text('path'),
  line: integer('line'),
  reviewState: text('review_state'),
  createdAt: text('created_at').notNull(),
  /** pending → triaging → answered | addressing → addressed | failed; pending → dropped. */
  state: text('state').notNull().default('pending'),
  /** The triage's decision: change | answer | decline | clarify | no_action. */
  decision: text('decision'),
  /** What triage said to reply (answer, decline, clarify) or to change (change). */
  reply: text('reply'),
  change: text('change'),
  triageThreadId: text('triage_thread_id'),
  triageStartedAt: text('triage_started_at'),
  triageAttempts: integer('triage_attempts').notNull().default(0),
  /** The round of changes it went out in, counted per run. */
  round: integer('round'),
  /** When the follow-up went to the implementer, and the head commit before it. */
  sentAt: text('sent_at'),
  sentFromSha: text('sent_from_sha'),
  /** The commit that addressed it. */
  addressedSha: text('addressed_sha'),
  /** The follow-up issue a lane's requested change was opened as. */
  issueNumber: integer('issue_number'),
  /** Every follow-up issue a lane's requested change was opened as (a JSON array of numbers). */
  followUpIssues: text('follow_up_issues'),
  failure: text('failure'),
  updatedAt: text('updated_at').notNull(),
});

export const factoryApprovalRequests = sqliteTable('factory_approval_requests', {
  id: text('id').primaryKey(),
  runId: text('run_id').notNull(),
  factoryId: text('factory_id').notNull(),
  projectId: text('project_id').notNull(),
  /** The thread whose agent asked. */
  threadId: text('thread_id').notNull(),
  /** The commit the run was held on when the agent asked. */
  sha: text('sha').notNull(),
  /** `pending` → `approved` | `declined` | `expired` (`factory-approval-requests.ts`). */
  state: text('state').notNull().default('pending'),
  createdAt: text('created_at').notNull(),
  resolvedAt: text('resolved_at'),
  /** Who declined or approved it; null when it expired. */
  resolvedBy: text('resolved_by'),
});

/**
 * A batch of the issue factory's merge queue (change factory-integration, D2):
 * the members one leader tests together on base commit `base_sha`. At most one
 * batch that has not ended per repository and base branch (the partial unique
 * index `factory_batches_one_active`, migration 114). States and transitions:
 * `factory-batches.ts`.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factoryBatches = sqliteTable('factory_batches', {
  id: text('id').primaryKey(),
  /** `owner/name`. */
  repo: text('repo').notNull(),
  baseBranch: text('base_branch').notNull(),
  state: text('state').notNull().default('building'),
  /** Rebuilds of the batch (the base moved, a member left), from 1. */
  attempt: integer('attempt').notNull().default(1),
  /** The run whose `merge` step leads it. */
  leaderRunId: text('leader_run_id').notNull(),
  /** JSON: the members in queue order, each with the head commit it tests. */
  members: text('members').notNull(),
  /** The base commit the batch is built on. */
  baseSha: text('base_sha'),
  /** Where the members are merged one by one (`[skip ci]` commits). */
  stagingBranch: text('staging_branch').notNull(),
  /** Where CI tests the finished batch. */
  queueBranch: text('queue_branch').notNull(),
  /** The commit CI tests on the queue branch. */
  queueSha: text('queue_sha'),
  /** JSON: how it ended (`FactoryBatchResult`). */
  result: text('result'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  endedAt: text('ended_at'),
});

/** A half of a red batch, tested on its own from the batch's base (change factory-integration, D2). */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factoryBatchAttempts = sqliteTable('factory_batch_attempts', {
  id: text('id').primaryKey(),
  batchId: text('batch_id')
    .notNull()
    .references(() => factoryBatches.id, { onDelete: 'cascade' }),
  /** JSON: the run ids of the members it tests. */
  members: text('members').notNull(),
  branch: text('branch').notNull(),
  sha: text('sha'),
  /** `testing` → `green` | `red` | `abandoned`. */
  state: text('state').notNull().default('testing'),
  /** JSON: the failing checks of a red attempt. */
  result: text('result'),
  createdAt: text('created_at').notNull(),
  endedAt: text('ended_at'),
});

/**
 * The workflow engine's journal on the server (change workflow-dag-engine,
 * D6): one row per node execution of a run, keyed by node, visit path and
 * attempt. A run that starts again replays its rows instead of repeating
 * recorded work. `output` and `data` are JSON; times are epoch-ms. The only
 * server host is the issue factory, so rows hang off `factory_runs`.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const workflowNodeExecutions = sqliteTable(
  'workflow_node_executions',
  {
    runId: text('run_id')
      .notNull()
      .references(() => factoryRuns.id, { onDelete: 'cascade' }),
    nodeId: text('node_id').notNull(),
    visit: text('visit').notNull(),
    attempt: integer('attempt').notNull(),
    status: text('status').notNull(),
    output: text('output'),
    error: text('error'),
    data: text('data'),
    startedAt: integer('started_at').notNull(),
    finishedAt: integer('finished_at'),
  },
  (t) => [primaryKey({ columns: [t.runId, t.nodeId, t.visit, t.attempt] })],
);

/**
 * Declared human gates (`approval` steps) opened by a factory run (openspec
 * factory-definition-and-measurement, D4). Transitions from `open` are written
 * with a compare-and-set so concurrent answers settle exactly once.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factoryGateAnswers = sqliteTable(
  'factory_gate_answers',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => factoryRuns.id, { onDelete: 'cascade' }),
    stepId: text('step_id').notNull(),
    visit: text('visit').notNull().default('1'),
    message: text('message').notNull(),
    state: text('state').notNull().default('open'),
    headSha: text('head_sha'),
    answeredBy: text('answered_by'),
    comment: text('comment'),
    openedAt: text('opened_at').notNull(),
    expiresAt: text('expires_at'),
    answeredAt: text('answered_at'),
  },
  (t) => [uniqueIndex('factory_gate_answers_run_step_visit').on(t.runId, t.stepId, t.visit)],
);

/**
 * Post-merge LLM scorer grades per (run, scorer) (openspec
 * factory-definition-and-measurement, D5). Never read by admission, review or merge.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factoryScores = sqliteTable(
  'factory_scores',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => factoryRuns.id, { onDelete: 'cascade' }),
    factoryId: text('factory_id')
      .notNull()
      .references(() => factorySettings.id, { onDelete: 'cascade' }),
    scorerName: text('scorer_name').notNull(),
    scorerCommit: text('scorer_commit'),
    state: text('state').notNull().default('claimed'),
    label: text('label'),
    score: integer('score'),
    passed: integer('passed'),
    rationale: text('rationale'),
    threadId: text('thread_id'),
    /** The run outcome graded (openspec factory-outcomes-over-time, D8): one score per outcome. */
    gradedState: text('graded_state').notNull().default('merged'),
    createdAt: text('created_at').notNull(),
    scoredAt: text('scored_at'),
  },
  (t) => [
    uniqueIndex('factory_scores_run_scorer_outcome').on(t.runId, t.scorerName, t.gradedState),
  ],
);

/**
 * What happened to a merged run's change in the 14 days after its merge
 * (openspec factory-outcomes-over-time, D5): one row per merged run, a state
 * machine `watching` → `held` | `regressed` written only by the factory's
 * `durability` module, by compare-and-set. No gate reads it.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factoryMergeChecks = sqliteTable(
  'factory_merge_checks',
  {
    runId: text('run_id')
      .primaryKey()
      .references(() => factoryRuns.id, { onDelete: 'cascade' }),
    factoryId: text('factory_id')
      .notNull()
      .references(() => factorySettings.id, { onDelete: 'cascade' }),
    /** `watching` while the 14 days run, then `held` or `regressed` (final). */
    state: text('state').notNull().default('watching'),
    mergedAt: text('merged_at').notNull(),
    watchUntil: text('watch_until').notNull(),
    /** The merge commit a revert names, and the branch it landed on. */
    mergeSha: text('merge_sha'),
    baseBranch: text('base_branch'),
    /** The run's issue and pull request numbers when it merged; null without one. */
    issueNumber: integer('issue_number'),
    prNumber: integer('pr_number'),
    /** `reverted` | `reopened` | `follow_up`, its reference (commit or issue) and when it happened. */
    signal: text('signal'),
    signalRef: text('signal_ref'),
    signalAt: text('signal_at'),
    nextCheckAt: text('next_check_at').notNull(),
    checkedAt: text('checked_at'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('factory_merge_checks_due').on(t.factoryId, t.state, t.nextCheckAt)],
);

/**
 * What the agent implementing a run noticed outside its ticket (openspec
 * project-orchestrator-tools, D8). Written only by
 * `runs/factory-run-findings.ts`; no gate reads it.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factoryRunFindings = sqliteTable(
  'factory_run_findings',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => factoryRuns.id, { onDelete: 'cascade' }),
    factoryId: text('factory_id')
      .notNull()
      .references(() => factorySettings.id, { onDelete: 'cascade' }),
    /** The implementing thread that reported it. */
    threadId: text('thread_id').notNull(),
    /** `bug` | `flaky-test` | `debt` | `follow-up`. */
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    detail: text('detail').notNull().default(''),
    /** JSON array of file paths. */
    paths: text('paths').notNull().default('[]'),
    /** `open` | `issue_opened` | `dismissed`. */
    state: text('state').notNull().default('open'),
    /** The issue it became; null while an open is in flight (`claimedAt` set). */
    issueNumber: integer('issue_number'),
    claimedAt: text('claimed_at'),
    dismissReason: text('dismiss_reason'),
    /** Who dismissed it: a user id, or `thread:<id>` for an agent. */
    dismissedBy: text('dismissed_by'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    index('factory_run_findings_run').on(t.runId, t.createdAt),
    index('factory_run_findings_factory').on(t.factoryId, t.createdAt),
  ],
);

/**
 * A thread's subscription to its owner's factory runs (openspec
 * project-orchestrator-tools, D7): one row per thread. The watcher's tick
 * reads the run events after `cursor` and wakes the thread with them.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factoryRunWakes = sqliteTable(
  'factory_run_wakes',
  {
    threadId: text('thread_id').primaryKey(),
    userId: text('user_id').notNull(),
    projectId: text('project_id').notNull(),
    factoryId: text('factory_id')
      .notNull()
      .references(() => factorySettings.id, { onDelete: 'cascade' }),
    /** JSON array of run ids, or null for every run of the factory. */
    runIds: text('run_ids'),
    /** The time of the last event delivered (ISO); events after it are new. */
    cursor: text('cursor').notNull(),
    /** JSON: each covered run's last state key seen (`live`, `waits:<state>`, `ended:<state>`). */
    seen: text('seen').notNull().default('{}'),
    wakesLeft: integer('wakes_left').notNull(),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('factory_run_wakes_factory').on(t.factoryId)],
);

/**
 * One decision a factory gate made on a run, and how the run got past it
 * (openspec factory-gate-outcomes, D1): `state` is `open` until the run gets
 * past the gate (`resolved`, with `resolved_by` and `carried_sha`).
 */
export const factoryGateOutcomes = sqliteTable('factory_gate_outcomes', {
  id: text('id').primaryKey(),
  runId: text('run_id')
    .notNull()
    .references(() => factoryRuns.id, { onDelete: 'cascade' }),
  factoryId: text('factory_id')
    .notNull()
    .references(() => factorySettings.id, { onDelete: 'cascade' }),
  gate: text('gate').notNull(),
  headSha: text('head_sha'),
  outcome: text('outcome').notNull(),
  reason: text('reason'),
  mode: text('mode').notNull().default('enforce'),
  state: text('state').notNull(),
  threadId: text('thread_id'),
  costUsd: real('cost_usd'),
  startedAt: text('started_at'),
  decidedAt: text('decided_at').notNull(),
  resolvedBy: text('resolved_by'),
  resolvedAt: text('resolved_at'),
  carriedSha: text('carried_sha'),
});

/**
 * GitHub webhook deliveries seen by `POST /api/webhooks/github`
 * (openspec factory-definition-and-measurement, D6): unique `delivery_id`
 * drops replays atomically; rows older than 7 days are pruned.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factoryWebhookDeliveries = sqliteTable('factory_webhook_deliveries', {
  deliveryId: text('delivery_id').primaryKey(),
  repository: text('repository'),
  event: text('event').notNull(),
  receivedAt: text('received_at').notNull(),
});

/**
 * Benchmark suite runs (openspec factory-definition-and-measurement, D7):
 * never mixed with `factory_runs` so the live board and run list stay clean.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factoryBenchmarkRuns = sqliteTable('factory_benchmark_runs', {
  id: text('id').primaryKey(),
  factoryId: text('factory_id')
    .notNull()
    .references(() => factorySettings.id, { onDelete: 'cascade' }),
  suiteName: text('suite_name').notNull(),
  suiteCommit: text('suite_commit'),
  /** State machine: running → completed | cancelled. */
  state: text('state').notNull().default('running'),
  startedByUserId: text('started_by_user_id').notNull(),
  createdAt: text('created_at').notNull(),
  endedAt: text('ended_at'),
});

/**
 * Individual benchmark trials (one task × one configuration).
 * State machine: queued → running → proved | failed | cancelled (CAS).
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factoryBenchmarkTrials = sqliteTable('factory_benchmark_trials', {
  id: text('id').primaryKey(),
  benchmarkRunId: text('benchmark_run_id')
    .notNull()
    .references(() => factoryBenchmarkRuns.id, { onDelete: 'cascade' }),
  factoryId: text('factory_id')
    .notNull()
    .references(() => factorySettings.id, { onDelete: 'cascade' }),
  taskId: text('task_id').notNull(),
  issueNumber: integer('issue_number').notNull(),
  baseSha: text('base_sha').notNull(),
  configurationName: text('configuration_name').notNull(),
  /** JSON-encoded `FactoryStageAgents` for this trial's configuration. */
  stageAgentsJson: text('stage_agents_json').notNull(),
  /** State machine: queued → running → proved | failed | cancelled. */
  state: text('state').notNull().default('queued'),
  branchName: text('branch_name'),
  durationMs: integer('duration_ms'),
  agentFixes: integer('agent_fixes').notNull().default(0),
  /** 1 when an OS network policy was enforced; 0 when network was open. */
  networkPolicyEnforced: integer('network_policy_enforced').notNull().default(0),
  /** JSON map of scorerName -> label. */
  scorerLabelsJson: text('scorer_labels_json'),
  error: text('error'),
  createdAt: text('created_at').notNull(),
  startedAt: text('started_at'),
  endedAt: text('ended_at'),
});

/**
 * Concurrency-group slots shared across server instances (D5): a lease per
 * holder (`<runId>/<nodeId>/<visit>`), renewed while the node runs and
 * expired when its server stops renewing it.
 */
// fallow-ignore-next-line code-duplication
export const workflowConcurrencyLeases = sqliteTable(
  'workflow_concurrency_leases',
  {
    groupKey: text('group_key').notNull(),
    holder: text('holder').notNull(),
    expiresAt: integer('expires_at').notNull(),
    acquiredAt: integer('acquired_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.groupKey, t.holder] })],
);

/**
 * Requests waiting for a concurrency-group slot, granted to the first
 * waiter by `priority` then `requested_at` (D5). A batching group (D5b)
 * records the leader a waiter was gathered by and the outcome it settled.
 */
// fallow-ignore-next-line code-duplication
export const workflowConcurrencyWaiters = sqliteTable(
  'workflow_concurrency_waiters',
  {
    groupKey: text('group_key').notNull(),
    holder: text('holder').notNull(),
    /** The limit this waiter's node declares (the host may have replaced it). */
    slotLimit: integer('slot_limit').notNull(),
    priority: integer('priority').notNull().default(0),
    requestedAt: integer('requested_at').notNull(),
    /** Renewed while the waiting server is alive; an expired waiter is dropped. */
    expiresAt: integer('expires_at').notNull(),
    batchMax: integer('batch_max'),
    batchWaitMs: integer('batch_wait_ms'),
    /** JSON: the waiter's input to the node, for a batch leader. */
    input: text('input'),
    /** The leader holder that gathered this waiter into its batch, or null. */
    leader: text('leader'),
    /** JSON `SettledOutcome` the leader settled, or null while pending. */
    outcome: text('outcome'),
  },
  (t) => [primaryKey({ columns: [t.groupKey, t.holder] })],
);

/**
 * Guided factory flow configuration setup (openspec `factory-flow-bootstrap`,
 * D4): generates and verifies `regression_proof` rules in a worktree on the
 * member's runner before committing to the default branch or opening a PR.
 * Partial unique index `factory_flow_setups_one_open` enforces at most one
 * non-ended setup per `(project_id, user_id, flow_name)`.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factoryFlowSetups = sqliteTable('factory_flow_setups', {
  id: text('id').primaryKey(),
  projectId: text('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull(),
  flowName: text('flow_name').notNull(),
  defaultBranch: text('default_branch').notNull(),
  baseSha: text('base_sha').notNull(),
  threadId: text('thread_id').references(() => threads.id, { onDelete: 'set null' }),
  branch: text('branch').notNull(),
  worktreePath: text('worktree_path'),
  runnerId: text('runner_id'),
  /** State machine: generating → verifying → proposed → committing → committed | push_rejected → pr_open | discarded | failed. */
  state: text('state').notNull().default('generating'),
  startingFile: text('starting_file').notNull(),
  /** `'repo'` when copied from the default branch, `'builtin'` when starting from a built-in flow. */
  startingSource: text('starting_source').notNull(),
  /** JSON: array of `{ path, content }` built-in prompt files bundled when `startingSource === 'builtin'`. */
  builtinPrompts: text('builtin_prompts'),
  proposedFile: text('proposed_file'),
  proposedFileSha: text('proposed_file_sha'),
  /** `'rules'` | `'opt-out'`: recorded when entering `committing`. */
  commitVariant: text('commit_variant'),
  /** JSON: `TestStackFacts` returned by `detectTestStack`. */
  facts: text('facts'),
  verifyJobId: text('verify_job_id'),
  /** JSON: per-rule verification verdicts and uncovered notes. */
  verdicts: text('verdicts'),
  error: text('error'),
  commitSha: text('commit_sha'),
  prNumber: integer('pr_number'),
  prUrl: text('pr_url'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  endedAt: text('ended_at'),
});
