/* eslint-disable max-lines */
/**
 * Unified PostgreSQL schema — all tables for both runtime and server.
 *
 * Mirrors schema.sqlite.ts 1-for-1 using pgTable() definitions.
 * Column names, table names, defaults, and foreign keys are identical
 * so the application layer works unchanged regardless of dialect.
 */

import { sql } from 'drizzle-orm';
import {
  pgTable,
  text,
  real,
  integer,
  bigint,
  boolean,
  primaryKey,
  customType,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';

import {
  DEFAULT_FOLLOW_UP_MODE,
  DEFAULT_MODEL,
  DEFAULT_PROVIDER,
  DEFAULT_THREAD_MODE,
  DEFAULT_PERMISSION_MODE,
} from '../models.js';

/**
 * 0/1 INTEGER column read and written as a boolean — the Postgres twin of
 * SQLite's `integer(..., { mode: 'boolean' })`, for columns the migrations
 * create as INTEGER on both dialects.
 */
const intBoolean = customType<{ data: boolean; driverData: number }>({
  dataType() {
    return 'integer';
  },
  toDriver(value) {
    return value ? 1 : 0;
  },
  fromDriver(value) {
    return Boolean(value);
  },
});

/**
 * Timestamp column stored as ISO-8601 text (VARCHAR) for compatibility with
 * the SQLite schema where all dates are TEXT. Also accepts Date objects
 * (serializes them to ISO strings) for Better Auth compatibility.
 */
const dateText = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'TEXT';
  },
  toDriver(value: string | Date): string {
    return value instanceof Date ? value.toISOString() : value;
  },
  fromDriver(value: string): string {
    return value;
  },
});

// ── Runtime tables ─────────────────────────────────────────────

// fallow-ignore-next-line code-duplication
export const projects = pgTable('projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  path: text('path').notNull(),
  color: text('color'),
  followUpMode: text('follow_up_mode').notNull().default(DEFAULT_FOLLOW_UP_MODE),
  fastMode: integer('fast_mode').notNull().default(0),
  redirectChecks: integer('redirect_checks').notNull().default(1),
  defaultProvider: text('default_provider'),
  defaultModel: text('default_model'),
  defaultEffort: text('default_effort'),
  // Legacy project-level thread mode. No longer the runtime source for the web
  // client (that is each user's project_sandbox_settings row,
  // project-runtime-settings); still read by the Chrome extension.
  defaultMode: text('default_mode'),
  defaultPermissionMode: text('default_permission_mode'),
  defaultBranch: text('default_branch'),
  urls: text('urls'),
  systemPrompt: text('system_prompt'),
  launcherUrl: text('launcher_url'),
  defaultAgentTemplateId: text('default_agent_template_id'),
  userId: text('user_id').notNull(),
  // Owning organization for org→project role inheritance (unified-rbac-grants).
  // NULL = personal project. Replaces the `team_projects` join table.
  organizationId: text('organization_id'),
  sortOrder: integer('sort_order').notNull().default(0),
  closed: integer('closed').notNull().default(0),
  /** JSON `ProjectWorktreeCleanup` (storage-cleanup); null = inherit the user's policy. */
  worktreeCleanup: text('worktree_cleanup'),
  createdAt: text('created_at').notNull(),
});

export const designs = pgTable('designs', {
  id: text('id').primaryKey(),
  projectId: text('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull(),
  name: text('name').notNull(),
  type: text('type').notNull(),
  fidelity: text('fidelity'),
  speakerNotes: integer('speaker_notes').notNull().default(0),
  folderPath: text('folder_path').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const threads = pgTable('threads', {
  id: text('id').primaryKey(),
  /** Nullable for scratch threads (no project). */
  projectId: text('project_id').references(() => projects.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull(),
  isScratch: integer('is_scratch').notNull().default(0),
  /** The agent may only read: the runner starts it in a read-only sandbox (migration 112). */
  readOnly: integer('read_only').notNull().default(0),
  /** The agent's tool policy, copied at creation (JSON `StoredToolPolicy`); null before `agent-tool-policy`. */
  toolPolicy: text('tool_policy'),
  /** What the factory stage its agent works for allows it (JSON `FactoryStageEnvironment`); null: no limits. */
  stageEnvironment: text('stage_environment'),
  createdBy: text('created_by'),
  title: text('title').notNull(),
  mode: text('mode').notNull(),
  provider: text('provider').notNull().default(DEFAULT_PROVIDER),
  permissionMode: text('permission_mode').notNull().default(DEFAULT_PERMISSION_MODE),
  status: text('status').notNull().default('pending'),
  branch: text('branch'),
  baseBranch: text('base_branch'),
  worktreePath: text('worktree_path'),
  sessionId: text('session_id'),
  cost: real('cost').notNull().default(0),
  archived: integer('archived').notNull().default(0),
  pinned: integer('pinned').notNull().default(0),
  stage: text('stage').notNull().default('backlog'),
  model: text('model').notNull().default(DEFAULT_MODEL),
  initialPrompt: text('initial_prompt'),
  source: text('source').notNull().default('web'),
  externalRequestId: text('external_request_id'),
  parentThreadId: text('parent_thread_id'),
  designId: text('design_id'),
  runtime: text('runtime').notNull().default('local'),
  containerUrl: text('container_url'),
  containerName: text('container_name'),
  initTools: text('init_tools'),
  initCwd: text('init_cwd'),
  initSlashCommands: text('init_slash_commands'),
  runnerId: text('runner_id'),
  mergedAt: text('merged_at'),
  contextRecoveryReason: text('context_recovery_reason'),
  agentProfileId: text('agent_profile_id'),
  agentProfileName: text('agent_profile_name'),
  agentProfileProvider: text('agent_profile_provider'),
  agentTemplateId: text('agent_template_id'), // unused: agent templates were removed
  templateVariables: text('template_variables'), // JSON: filled variable values
  /** The template as it was when the thread was created (JSON row), so its owner's later edits do not reach the thread. */
  agentTemplateCopy: text('agent_template_copy'),
  fileCheckpointingEnabled: integer('file_checkpointing_enabled').notNull().default(0),
  /** The owner lets messages from other threads reach the agent without holding them (migration 153). */
  acceptsThreadMessages: integer('accepts_thread_messages').notNull().default(0),
  /** The owner paused the follow-up queue: only a message sent now leaves it. Cleared when it empties. */
  queuePaused: integer('queue_paused').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  completedAt: text('completed_at'),
});

/**
 * A message one thread's agent sent to another thread of the same owner
 * (openspec thread-to-thread-messages). `held` until the owner sends it, unless
 * the receiver takes messages directly. States and transitions:
 * `server/src/services/thread-messages/thread-message-store.ts`.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const threadMessages = pgTable('thread_messages', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  fromThreadId: text('from_thread_id').notNull(),
  toThreadId: text('to_thread_id').notNull(),
  content: text('content').notNull(),
  /** 1 for a message from a turn the owner started; +1 per thread-to-thread hop. */
  chainDepth: integer('chain_depth').notNull().default(1),
  /** `held` | `delivering` | `delivered` | `discarded` | `failed`. */
  state: text('state').notNull(),
  /** Why the last delivery did not happen, shown on the held card. */
  failure: text('failure'),
  createdAt: text('created_at').notNull(),
  decidedAt: text('decided_at'),
  deliveredAt: text('delivered_at'),
  /** The owner's `thread.message` activity that follows this message. */
  activityId: text('activity_id'),
});

/**
 * An orchestrator's crew (openspec orchestrator-crew-wake): what its wake last
 * saw of the threads it started. Made when it starts one; its only writer is
 * `server/src/services/thread-crews/crew-store.ts`.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const threadCrews = pgTable('thread_crews', {
  threadId: text('thread_id')
    .primaryKey()
    .references(() => threads.id, { onDelete: 'cascade' }),
  /** JSON: each child's last state key seen (`live`, `waits`, `ended:<status>:<time>`). */
  seen: text('seen').notNull().default('{}'),
  /** Wakes left until the owner writes. */
  wakesLeft: integer('wakes_left').notNull(),
  /** Grows with each write of `seen`: what a claim compares. */
  version: integer('version').notNull().default(0),
  createdAt: text('created_at').notNull(),
});

/** Every session associated with a thread, including sessions replaced on recovery. */
export const threadSessions = pgTable(
  'thread_sessions',
  {
    threadId: text('thread_id')
      .notNull()
      .references(() => threads.id, { onDelete: 'cascade' }),
    sessionId: text('session_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.threadId, table.sessionId] }),
    index('idx_thread_sessions_session').on(table.sessionId),
  ],
);

export const messages = pgTable('messages', {
  id: text('id').primaryKey(),
  threadId: text('thread_id')
    .notNull()
    .references(() => threads.id, { onDelete: 'cascade' }),
  role: text('role').notNull(),
  content: text('content').notNull(),
  images: text('images'),
  model: text('model'),
  permissionMode: text('permission_mode'),
  effort: text('effort'),
  author: text('author'),
  timestamp: text('timestamp').notNull(),
});

/** A message's content folded for search (see the SQLite schema). */
export const messageSearchText = pgTable('message_search_text', {
  messageId: text('message_id')
    .primaryKey()
    .references(() => messages.id, { onDelete: 'cascade' }),
  text: text('text').notNull(),
});

/**
 * One turn of a thread set to the automatic model (openspec
 * `auto-model-routing`): what was chosen and how the turn ended. Its states are
 * in `server/services/model-router/turn-log.ts`. It never holds the prompt: that is
 * the message's, and goes with it.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const autoModelTurns = pgTable(
  'auto_model_turns',
  {
    id: text('id').primaryKey(),
    threadId: text('thread_id')
      .notNull()
      .references(() => threads.id, { onDelete: 'cascade' }),
    /** The user message that started the turn. */
    messageId: text('message_id'),
    userId: text('user_id').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    /** `light` | `mid` | `frontier`: the level judged, whatever model could run. */
    level: text('level').notNull(),
    /** `judged` | `continuation` | `on-top` | `stuck` | `not-installed` | `engine-failed`. */
    reason: text('reason').notNull(),
    /** 0 to 1, when the classifier was asked. */
    difficulty: real('difficulty'),
    /** Who judged the message: `provider:model`, or `local-classifier`; null when nobody did. */
    judgeModel: text('judge_model'),
    /** The version of the judge's instructions or rules. */
    judgeVersion: text('judge_version'),
    /** The level it said, before the thread's own history counted. */
    judgeLevel: text('judge_level'),
    judgeMs: integer('judge_ms'),
    /** The level of the thread's turn before; null on its first one. */
    previousLevel: text('previous_level'),
    /** `running` | `completed` | `failed` | `stopped` | `interrupted` | `replaced`. */
    state: text('state').notNull(),
    startedAt: text('started_at').notNull(),
    endedAt: text('ended_at'),
    /** The thread's cost when the turn started, in USD. */
    costBefore: real('cost_before').notNull(),
    /** What the turn cost, in USD. */
    cost: real('cost'),
    toolCalls: integer('tool_calls'),
    failedToolCalls: integer('failed_tool_calls'),
    /** `passed` | `failed`: the last `funny_run_checks` of the turn; null without one. */
    checks: text('checks'),
  },
  (table) => [index('idx_auto_model_turns_thread').on(table.threadId, table.startedAt)],
);

export const startupCommands = pgTable('startup_commands', {
  id: text('id').primaryKey(),
  projectId: text('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  command: text('command').notNull(),
  port: integer('port'),
  portEnvVar: text('port_env_var'),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: text('created_at').notNull(),
});

export const toolCalls = pgTable('tool_calls', {
  id: text('id').primaryKey(),
  messageId: text('message_id')
    .notNull()
    .references(() => messages.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  input: text('input'),
  output: text('output'),
  author: text('author'),
  parentToolCallId: text('parent_tool_call_id'),
});

/** Durable metadata for one provider-native permission continuation. */
export const pendingPermissionRequests = pgTable(
  'pending_permission_requests',
  {
    requestId: text('request_id').primaryKey(),
    threadId: text('thread_id')
      .notNull()
      .references(() => threads.id, { onDelete: 'cascade' }),
    runId: text('run_id').notNull(),
    transport: text('transport').notNull(),
    toolCallId: text('tool_call_id').notNull(),
    toolName: text('tool_name').notNull(),
    toolInput: text('tool_input'),
    canAlwaysAllow: integer('can_always_allow').notNull().default(0),
    canDeny: integer('can_deny').notNull().default(0),
    status: text('status').notNull().default('active'),
    resolvedDecision: text('resolved_decision'),
    createdAt: text('created_at').notNull(),
    resolvedAt: text('resolved_at'),
    expiredAt: text('expired_at'),
  },
  (table) => [
    uniqueIndex('pending_permission_requests_one_active_per_run')
      .on(table.threadId, table.runId)
      .where(sql`${table.status} = 'active'`),
  ],
);

/**
 * The automations a project's repository defines (openspec repo-automations,
 * D8 and D13): one row per file of `.funny/automations/` on its default branch.
 */
export const repoAutomations = pgTable(
  'repo_automations',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    // The `id` written in the file; null while the file has none that is valid.
    definitionId: text('definition_id'),
    path: text('path').notNull(),
    // JSON of the last valid `RepoDefinition`.
    definition: text('definition'),
    // JSON of what it was read from: each path with git's id of its content.
    sources: text('sources'),
    definitionVersion: text('definition_version'),
    commitSha: text('commit_sha'),
    // Why the file is not valid now; `definition` stays in force.
    error: text('error'),
    removedAt: text('removed_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [uniqueIndex('repo_automations_project_definition').on(t.projectId, t.definitionId)],
);

/** Where the reading of each project's `.funny/automations/` stands (D9). */
export const repoAutomationSyncs = pgTable('repo_automation_syncs', {
  projectId: text('project_id')
    .primaryKey()
    .references(() => projects.id, { onDelete: 'cascade' }),
  // The last one resolved: it is read also while no runner can say it.
  repository: text('repository'),
  branch: text('branch'),
  commitSha: text('commit_sha'),
  checkedAt: text('checked_at'),
  nextCheckAt: text('next_check_at').notNull(),
  // A server process reads it until then; null: none does.
  leaseUntil: text('lease_until'),
  error: text('error'),
});

export const automations = pgTable(
  'automations',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    name: text('name').notNull(),
    prompt: text('prompt').notNull(),
    schedule: text('schedule').notNull(),
    provider: text('provider').notNull().default(DEFAULT_PROVIDER),
    model: text('model').notNull().default(DEFAULT_MODEL),
    mode: text('mode').notNull().default(DEFAULT_THREAD_MODE),
    permissionMode: text('permission_mode').notNull().default(DEFAULT_PERMISSION_MODE),
    effort: text('effort'),
    baseBranch: text('base_branch'),
    // JSON of an `AutomationCheck`; null: the automation has no check.
    checkConfig: text('check_config'),
    // JSON of an `AutomationIssues`; null: its findings open no issue.
    issuesConfig: text('issues_config'),
    // Where its runs work: an `AutomationPlace`.
    runsIn: text('runs_in').notNull().default('worktree'),
    // The issue every grouped one hangs from, and when it was last asked for: a
    // server that stopped before storing its number looks for it from then on.
    permanentIssue: integer('permanent_issue'),
    permanentIssueAskedAt: text('permanent_issue_asked_at'),
    enabled: integer('enabled').notNull().default(1),
    maxRunHistory: integer('max_run_history').notNull().default(20),
    lastRunAt: text('last_run_at'),
    nextRunAt: text('next_run_at'),
    // `repo`: defined by a file of the repository, whose fields are copied here.
    source: text('source').notNull().default('ui'),
    // The definition a member turned on: one automation per definition.
    repoAutomationId: text('repo_automation_id'),
    // The check and place its owner approved, as JSON: a run starts only with those.
    approvedCheck: text('approved_check'),
    // JSON of a `StoredSkill`: the skill's files, as of `definition_commit`.
    skillConfig: text('skill_config'),
    definitionVersion: text('definition_version'),
    definitionCommit: text('definition_commit'),
    // Being saved to the repository: the `id` its file has, and the pull request.
    pendingDefinitionId: text('pending_definition_id'),
    pendingPullRequest: text('pending_pull_request'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [uniqueIndex('automations_repo_automation').on(t.repoAutomationId)],
);

export const automationRuns = pgTable('automation_runs', {
  id: text('id').primaryKey(),
  automationId: text('automation_id')
    .notNull()
    .references(() => automations.id, { onDelete: 'cascade' }),
  // Null while a check runs, and for a run that started no agent.
  threadId: text('thread_id').references(() => threads.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('running'),
  triageStatus: text('triage_status').notNull().default('pending'),
  hasFindings: integer('has_findings'),
  summary: text('summary'),
  startedAt: text('started_at').notNull(),
  completedAt: text('completed_at'),
  // A run still `checking` or `opening` past this has lost its server; one asked
  // for its answer again, and still `running`, may have lost the request.
  checkDeadlineAt: text('check_deadline_at'),
  // The agent's reply that was not valid ('' when it had none): it is asked
  // again only while this is null, so once.
  refusedReplyId: text('refused_reply_id'),
  // When the runner's shutdown cut its agent off: only such a failed run goes on.
  interruptedAt: text('interrupted_at'),
  // Why it failed (AUTOMATION_RUN_FAILURES); null on a run from before the column.
  failureCause: text('failure_cause'),
  // When the worktree or sandbox made for the run was removed: null while there may be one.
  workspaceClearedAt: text('workspace_cleared_at'),
  // The version of its repository definition that it follows.
  definitionVersion: text('definition_version'),
  definitionCommit: text('definition_commit'),
});

/**
 * What an automation's check has found (openspec repo-automations, D5): one row
 * per finding, by the hash of what identifies it. A finding is pending while it
 * is present and no completed run handled it.
 */
export const automationFindings = pgTable(
  'automation_findings',
  {
    automationId: text('automation_id')
      .notNull()
      .references(() => automations.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    content: text('content').notNull(),
    firstSeenAt: text('first_seen_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
    /** The run it was last given to. */
    runId: text('run_id'),
    handledAt: text('handled_at'),
    goneAt: text('gone_at'),
    /** The issue opened for it. */
    issueNumber: integer('issue_number'),
    issueUrl: text('issue_url'),
    /** When its issue was asked for: set with no number, the answer was lost. */
    issueAskedAt: text('issue_asked_at'),
    /** Why the agent said it needs nothing. */
    dismissedReason: text('dismissed_reason'),
  },
  (t) => [primaryKey({ columns: [t.automationId, t.key] })],
);

/**
 * One row per scheduled occurrence a server process has taken (openspec
 * automation-execution, "A scheduled occurrence starts at most one run"). An
 * occurrence is keyed by the next run time it was taken from and the one it
 * moves the automation to (`<from>><to>` in `next_run_at`): every process that
 * reaches the same occurrence reads and computes the same ones, whatever its
 * clock, and `next_run_at` on the automation can be rewritten under the claim
 * (scheduling writes it unconditionally), so the key holds where that column
 * cannot. Taken before the run's thread is launched; old rows are pruned.
 */
export const automationOccurrenceClaims = pgTable(
  'automation_occurrence_claims',
  {
    automationId: text('automation_id')
      .notNull()
      .references(() => automations.id, { onDelete: 'cascade' }),
    nextRunAt: text('next_run_at').notNull(),
    claimedAt: text('claimed_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.automationId, t.nextRunAt] })],
);

/**
 * Per-(project, user) issue factory (change issue-factory): a toggle plus the
 * watched label, the flow to run, and how many issues may be in flight. One row
 * per user per project; runs hang off `factory_runs`.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const factorySettings = pgTable(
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
export const factoryRuns = pgTable('factory_runs', {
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
export const factoryLanes = pgTable(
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
export const factoryTriggers = pgTable('factory_triggers', {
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
export const factoryAccountPauses = pgTable(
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
export const factoryAccountUsage = pgTable(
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
export const factoryIncidents = pgTable('factory_incidents', {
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
export const factoryFlakyTests = pgTable(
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
// fallow-ignore-next-line code-duplication
export const factoryPrComments = pgTable('factory_pr_comments', {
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

export const factoryApprovalRequests = pgTable('factory_approval_requests', {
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
export const factoryBatches = pgTable('factory_batches', {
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
export const factoryBatchAttempts = pgTable('factory_batch_attempts', {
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
export const workflowNodeExecutions = pgTable(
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
    startedAt: bigint('started_at', { mode: 'number' }).notNull(),
    finishedAt: bigint('finished_at', { mode: 'number' }),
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
export const factoryGateAnswers = pgTable(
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
export const factoryScores = pgTable(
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
export const factoryMergeChecks = pgTable(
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
export const factoryRunFindings = pgTable(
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
export const factoryRunWakes = pgTable(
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
export const factoryGateOutcomes = pgTable('factory_gate_outcomes', {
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
export const factoryWebhookDeliveries = pgTable('factory_webhook_deliveries', {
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
export const factoryBenchmarkRuns = pgTable('factory_benchmark_runs', {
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
export const factoryBenchmarkTrials = pgTable('factory_benchmark_trials', {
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
export const workflowConcurrencyLeases = pgTable(
  'workflow_concurrency_leases',
  {
    groupKey: text('group_key').notNull(),
    holder: text('holder').notNull(),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
    acquiredAt: bigint('acquired_at', { mode: 'number' }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.groupKey, t.holder] })],
);

/**
 * Requests waiting for a concurrency-group slot, granted to the first
 * waiter by `priority` then `requested_at` (D5). A batching group (D5b)
 * records the leader a waiter was gathered by and the outcome it settled.
 */
// fallow-ignore-next-line code-duplication
export const workflowConcurrencyWaiters = pgTable(
  'workflow_concurrency_waiters',
  {
    groupKey: text('group_key').notNull(),
    holder: text('holder').notNull(),
    /** The limit this waiter's node declares (the host may have replaced it). */
    slotLimit: integer('slot_limit').notNull(),
    priority: integer('priority').notNull().default(0),
    requestedAt: bigint('requested_at', { mode: 'number' }).notNull(),
    /** Renewed while the waiting server is alive; an expired waiter is dropped. */
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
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
export const factoryFlowSetups = pgTable('factory_flow_setups', {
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

export const watchers = pgTable('watchers', {
  id: text('id').primaryKey(),
  threadId: text('thread_id')
    .notNull()
    .references(() => threads.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull(),
  // The runner it wakes the agent on: the one that last armed it.
  runnerId: text('runner_id'),
  key: text('key').notNull(),
  label: text('label').notNull(),
  // Epoch-ms when the watcher next fires; compared in the due-time scanner.
  // Postgres `integer` is int4 (max ~2.1e9) — epoch-ms (~1.7e12) overflows it,
  // so epoch-ms columns MUST be bigint. SQLite's INTEGER is 8 bytes already.
  nextWakeAt: bigint('next_wake_at', { mode: 'number' }).notNull(),
  lastDelayMs: integer('last_delay_ms').notNull().default(0),
  wakeCount: integer('wake_count').notNull().default(0),
  maxWakes: integer('max_wakes').notNull().default(20),
  // Epoch-ms hard lifetime ceiling; null = no deadline.
  deadline: bigint('deadline', { mode: 'number' }),
  status: text('status').notNull().default('pending'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const jobs = pgTable('jobs', {
  id: text('id').primaryKey(),
  threadId: text('thread_id')
    .notNull()
    .references(() => threads.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull(),
  // The runner that launched it, which alone may read or end it.
  runnerId: text('runner_id'),
  command: text('command').notNull(),
  cwd: text('cwd'),
  label: text('label'),
  pid: integer('pid'),
  logPath: text('log_path').notNull(),
  exitPath: text('exit_path').notNull(),
  kind: text('kind').notNull().default('command'),
  status: text('status').notNull().default('running'),
  exitCode: integer('exit_code'),
  startedAt: text('started_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

// fallow-ignore-start code-duplication -- every table is declared once per dialect (SQLite and PostgreSQL)
export const activities = pgTable(
  'activities',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    runnerId: text('runner_id'),
    kind: text('kind').notNull(),
    projectId: text('project_id'),
    threadId: text('thread_id'),
    title: text('title').notNull(),
    status: text('status').notNull().default('running'),
    step: text('step'),
    error: text('error'),
    // JSON of the kind's input (shared/src/activities/kinds.ts).
    input: text('input').notNull().default('{}'),
    // JSON `ActivityResultRef`.
    resultRef: text('result_ref'),
    // `user` | `implicit` | `system` (track-funny-actions, design D4).
    origin: text('origin').notNull().default('user'),
    // JSON array of `ActivityEffect`.
    effects: text('effects'),
    startedAt: text('started_at').notNull(),
    endedAt: text('ended_at'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_activities_user_started').on(table.userId, table.startedAt),
    index('idx_activities_runner_status').on(table.runnerId, table.status),
  ],
);
// fallow-ignore-end code-duplication

export const userProfiles = pgTable('user_profiles', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().unique(),
  gitName: text('git_name'),
  gitEmail: text('git_email'),
  providerKeys: text('provider_keys'), // JSON: Record<string, encrypted_string>
  setupCompleted: integer('setup_completed').notNull().default(0),
  defaultEditor: text('default_editor'),
  useInternalEditor: integer('use_internal_editor'),
  terminalShell: text('terminal_shell'),
  toolPermissions: text('tool_permissions'),
  theme: text('theme'),
  /** JSON string[] of enabled built-in ACP provider ids; null = no override
   *  (all built-ins active — the FUNNY_PROVIDERS default). Persists the
   *  Settings > Providers toggle across runner restarts. */
  activeBuiltinProviders: text('active_builtin_providers'),
  /** SHA-256 of the invite token, in the column that once held it in clear. */
  runnerInviteTokenHash: text('runner_invite_token'),
  /** The invite token encrypted with the keyring, to show it again. */
  runnerInviteTokenEnc: text('runner_invite_token_enc'),
  /** ISO timestamp when the invite token expires; null = no expiry (legacy) */
  runnerInviteTokenExpiresAt: text('runner_invite_token_expires_at'),
  /** ISO timestamp when the invite token was first consumed; null = unused */
  runnerInviteTokenUsedAt: text('runner_invite_token_used_at'),
  /** The user's default runner (project-runner-binding). */
  generalRunnerId: text('general_runner_id'),
  /** JSON `UtilityModelSetting` for helper generations; null = the default (thread-recap). */
  utilityModel: text('utility_model'),
  /** 1 = show a recap when the user comes back to a thread (thread-recap). */
  threadRecapEnabled: integer('thread_recap_enabled').notNull().default(1),
  /** Minutes away from a thread before a recap is offered (thread-recap). */
  threadRecapMinAbsenceMinutes: integer('thread_recap_min_absence_minutes').notNull().default(5),
  /** 1 = the user's agents may operate their desktop apps (`funny_desktop`); off by default. */
  desktopToolsEnabled: integer('desktop_tools_enabled').notNull().default(0),
  /** 0 = no screen capture after desktop actions for the panel (replaces FUNNY_DESKTOP_FRAMES=0). */
  desktopFramesEnabled: integer('desktop_frames_enabled').notNull().default(1),
  /** 0 = no agent cursor overlay on the user's screen during desktop actions. */
  desktopCursorEnabled: integer('desktop_cursor_enabled').notNull().default(1),
  /** 1 = the user's agents may run headed desktop actions (their real mouse and keyboard); off by default. */
  desktopHeadedEnabled: integer('desktop_headed_enabled').notNull().default(0),
  /** Android emulators that run at once before an agent waits in line (device-emulator-queue). */
  deviceMaxEmulators: integer('device_max_emulators').notNull().default(1),
  /** JSON `ThreadMessageLimitChanges`: the limits the user changed; null = the defaults. */
  threadMessageLimits: text('thread_message_limits'),
  /** JSON `AgentThreadModel[]`: the models the user's agents may start a thread on; null = the defaults. */
  agentThreadModels: text('agent_thread_models'),
  /** JSON `AutoModelLevelChanges`: the levels the user changed; null = the defaults. */
  autoModelLevels: text('auto_model_levels'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const stageHistory = pgTable('stage_history', {
  id: text('id').primaryKey(),
  threadId: text('thread_id')
    .notNull()
    .references(() => threads.id, { onDelete: 'cascade' }),
  fromStage: text('from_stage'),
  toStage: text('to_stage').notNull(),
  changedAt: text('changed_at').notNull(),
});

export const threadComments = pgTable('thread_comments', {
  id: text('id').primaryKey(),
  threadId: text('thread_id')
    .notNull()
    .references(() => threads.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull(),
  source: text('source').notNull().default('user'),
  content: text('content').notNull(),
  createdAt: text('created_at').notNull(),
});

/**
 * Per-thread share grants — see schema.sqlite.ts for the full contract.
 * Identity-gated read+comment access to a single thread; PK makes re-share
 * idempotent.
 */
export const threadShares = pgTable(
  'thread_shares',
  {
    threadId: text('thread_id')
      .notNull()
      .references(() => threads.id, { onDelete: 'cascade' }),
    sharedWithUserId: text('shared_with_user_id').notNull(),
    sharedByUserId: text('shared_by_user_id').notNull(),
    // Permission level: 'view' (read + comment + presence) or 'steer' (view +
    // git read-only + follow-ups). See change `thread-sharing-steer`.
    level: text('level').notNull().default('view'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.threadId, t.sharedWithUserId] })],
);

// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const messageQueue = pgTable('message_queue', {
  id: text('id').primaryKey(),
  threadId: text('thread_id')
    .notNull()
    .references(() => threads.id, { onDelete: 'cascade' }),
  content: text('content').notNull(),
  provider: text('provider'),
  model: text('model'),
  permissionMode: text('permission_mode'),
  images: text('images'),
  allowedTools: text('allowed_tools'),
  disallowedTools: text('disallowed_tools'),
  fileReferences: text('file_references'),
  /** A message from another thread (`ThreadMessageDelivery` JSON), thread-to-thread-messages. */
  threadMessage: text('thread_message'),
  /** `wake`: funny queued it for the agent (a watcher, a finished setup). Null: a person's, or `threadMessage`'s. */
  origin: text('origin'),
  sortOrder: integer('sort_order').notNull().default(0),
  /** The owner sends it now: it leaves first, even while the queue is paused. */
  sendNow: integer('send_now').notNull().default(0),
  createdAt: text('created_at').notNull(),
});

/**
 * A member's sign-in to an MCP server of a project (openspec
 * mcp-sign-in-for-every-agent). Written only by the server's
 * `services/mcp-connections/store.ts`. A stored state machine: `active` or
 * `ended`; an ended one holds no credential. `*_enc` columns are encrypted with
 * the keyring; `access_token_hash` names the token a write was decided on.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const mcpConnections = pgTable(
  'mcp_connections',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    serverName: text('server_name').notNull(),
    /** The only address the token is sent to: the one the member signed in to. */
    serverUrl: text('server_url').notNull(),
    resource: text('resource').notNull(),
    tokenEndpoint: text('token_endpoint').notNull(),
    clientId: text('client_id').notNull(),
    clientSecretEnc: text('client_secret_enc'),
    scope: text('scope'),
    state: text('state').notNull(),
    accessTokenEnc: text('access_token_enc'),
    accessTokenHash: text('access_token_hash'),
    /** ISO 8601, or null when the server stated no expiry. */
    accessExpiresAt: text('access_expires_at'),
    refreshTokenEnc: text('refresh_token_enc'),
    /** The runner renewing the token. `lease_until` without a `lease_id`: a renewal just failed. */
    leaseId: text('lease_id'),
    leaseUntil: text('lease_until'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [uniqueIndex('mcp_connections_owner_server').on(t.projectId, t.userId, t.serverName)],
);

export const pipelines = pgTable('pipelines', {
  id: text('id').primaryKey(),
  projectId: text('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull(),
  name: text('name').notNull(),
  enabled: integer('enabled').notNull().default(1),
  reviewModel: text('review_model').notNull().default(DEFAULT_MODEL),
  fixModel: text('fix_model').notNull().default(DEFAULT_MODEL),
  maxIterations: integer('max_iterations').notNull().default(10),
  precommitFixEnabled: integer('precommit_fix_enabled').notNull().default(0),
  precommitFixModel: text('precommit_fix_model').notNull().default(DEFAULT_MODEL),
  precommitFixMaxIterations: integer('precommit_fix_max_iterations').notNull().default(3),
  reviewerPrompt: text('reviewer_prompt'),
  correctorPrompt: text('corrector_prompt'),
  precommitFixerPrompt: text('precommit_fixer_prompt'),
  commitMessagePrompt: text('commit_message_prompt'),
  testEnabled: integer('test_enabled').notNull().default(0),
  testCommand: text('test_command'),
  testFixEnabled: integer('test_fix_enabled').notNull().default(0),
  testFixModel: text('test_fix_model').notNull().default(DEFAULT_MODEL),
  testFixMaxIterations: integer('test_fix_max_iterations').notNull().default(3),
  testFixerPrompt: text('test_fixer_prompt'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const pipelineRuns = pgTable('pipeline_runs', {
  id: text('id').primaryKey(),
  pipelineId: text('pipeline_id')
    .notNull()
    .references(() => pipelines.id, { onDelete: 'cascade' }),
  threadId: text('thread_id')
    .notNull()
    .references(() => threads.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('running'),
  currentStage: text('current_stage').notNull().default('reviewer'),
  iteration: integer('iteration').notNull().default(0),
  maxIterations: integer('max_iterations').notNull().default(10),
  commitSha: text('commit_sha'),
  verdict: text('verdict'),
  findings: text('findings'),
  reviewerThreadId: text('reviewer_thread_id'),
  fixerThreadId: text('fixer_thread_id'),
  precommitIteration: integer('precommit_iteration'),
  hookName: text('hook_name'),
  hookError: text('hook_error'),
  createdAt: text('created_at').notNull(),
  completedAt: text('completed_at'),
});

export const teamProjects = pgTable(
  'team_projects',
  {
    teamId: text('team_id').notNull(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.teamId, table.projectId] })],
);

export const threadEvents = pgTable('thread_events', {
  id: text('id').primaryKey(),
  threadId: text('thread_id')
    .notNull()
    .references(() => threads.id, { onDelete: 'cascade' }),
  eventType: text('event_type').notNull(),
  data: text('data').notNull(),
  createdAt: text('created_at').notNull(),
});

export const instanceSettings = pgTable('instance_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/**
 * Per-user, per-project tool permission rules. Used to persist
 * "always allow in this project" choices the user makes from the
 * permission approval card. See sqlite schema for column docs.
 */
export const permissionRules = pgTable('permission_rules', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  projectPath: text('project_path').notNull(),
  toolName: text('tool_name').notNull(),
  pattern: text('pattern'),
  decision: text('decision').notNull(),
  createdAt: text('created_at').notNull(),
});

export const agentExecutionProfiles = pgTable('agent_execution_profiles', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  name: text('name').notNull(),
  provider: text('provider').notNull(),
  config: text('config').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const projectAgentProfileBindings = pgTable(
  'project_agent_profile_bindings',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    profileId: text('profile_id')
      .notNull()
      .references(() => agentExecutionProfiles.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] })],
);

// ── Server-only tables (multi/team mode) ───────────────────────

// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const runners = pgTable('runners', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  hostname: text('hostname').notNull(),
  userId: text('user_id'),
  /** SHA-256 of the bearer (server `lib/stored-token.ts`), in the column that once held it in clear. */
  tokenHash: text('token').notNull().unique(),
  /** The bearer encrypted with the keyring. */
  tokenEnc: text('token_enc'),
  status: text('status').notNull().default('offline'),
  os: text('os').notNull().default('unknown'),
  workspace: text('workspace'),
  httpUrl: text('http_url'),
  publicMediaUrl: text('public_media_url'),
  /** 'general' serves projectless + non-overridden work; 'dedicated' only its projects. */
  role: text('role').notNull().default('general'),
  /** For role 'sandbox': the only thread this runner may serve (change thread-sandboxes). */
  threadId: text('thread_id'),
  activeThreadIds: text('active_thread_ids').notNull().default('[]'),
  registeredAt: text('registered_at').notNull(),
  lastHeartbeatAt: text('last_heartbeat_at').notNull(),
});

export const runnerProjectAssignments = pgTable(
  'runner_project_assignments',
  {
    runnerId: text('runner_id')
      .notNull()
      .references(() => runners.id, { onDelete: 'cascade' }),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    localPath: text('local_path').notNull(),
    assignedAt: text('assigned_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.runnerId, t.projectId] })],
);

/**
 * The runner of each project (project-runner-binding): `dedicatedRunnerId`, one
 * of its owner's, is the ONLY one it runs on; null = the owner's default runner.
 * `githubToken` is an optional encrypted per-project git credential overriding
 * the owner's PAT. The table `project_runner_grants` (extra runners of a
 * project) is no longer read or written.
 */
export const projectRunnerSettings = pgTable('project_runner_settings', {
  projectId: text('project_id')
    .primaryKey()
    .references(() => projects.id, { onDelete: 'cascade' }),
  dedicatedRunnerId: text('dedicated_runner_id'),
  githubToken: text('github_token'),
  updatedAt: text('updated_at').notNull(),
});

/**
 * One row (id = 1) whose `version` increments on every change to runner
 * routing policy (runner role, default runner, project runner,
 * sandbox binding, runner deletion). Every server instance compares it with
 * the version its routing caches were filled at and drops them when it moved,
 * so a revocation applies on all instances at once (runner-scope.ts).
 */
export const runnerPolicyVersion = pgTable('runner_policy_version', {
  id: integer('id').primaryKey(),
  version: integer('version').notNull(),
});

export const runnerTasks = pgTable('runner_tasks', {
  id: text('id').primaryKey(),
  runnerId: text('runner_id')
    .notNull()
    .references(() => runners.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  threadId: text('thread_id').notNull(),
  payload: text('payload').notNull(),
  status: text('status').notNull().default('pending'),
  resultData: text('result_data'),
  resultError: text('result_error'),
  createdAt: text('created_at').notNull(),
  completedAt: text('completed_at'),
});

export const projectMembers = pgTable(
  'project_members',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    role: text('role').notNull().default('member'),
    localPath: text('local_path'),
    joinedAt: text('joined_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] })],
);

/** Where a user without a `project_members` row works on a project. See schema.sqlite.ts. */
export const projectLocalPaths = pgTable(
  'project_local_paths',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    localPath: text('local_path').notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] })],
);

/**
 * Unified resource-access grants (unified-rbac-grants). See schema.sqlite.ts for
 * the full contract. Mirror definition.
 */
export const resourceGrants = pgTable(
  'resource_grants',
  {
    subjectId: text('subject_id').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id').notNull(),
    role: text('role').notNull(),
    grantedBy: text('granted_by').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.subjectId, t.resourceType, t.resourceId] })],
);

/**
 * Per-collaborator project configuration (local working path), split out from
 * authorization (unified-rbac-grants). Mirror definition.
 */
export const projectMemberConfig = pgTable(
  'project_member_config',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    localPath: text('local_path'),
    joinedAt: text('joined_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] })],
);

export const inviteLinks = pgTable('invite_links', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').notNull(),
  /** SHA-256 of the token (server `lib/stored-token.ts`), in the column that once held it in clear. */
  tokenHash: text('token').notNull().unique(),
  /** The token encrypted with the keyring. */
  tokenEnc: text('token_enc'),
  role: text('role').notNull().default('member'),
  createdBy: text('created_by').notNull(),
  expiresAt: text('expires_at'),
  maxUses: text('max_uses'),
  useCount: text('use_count').notNull().default('0'),
  revoked: text('revoked').notNull().default('0'),
  createdAt: text('created_at').notNull(),
});

// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const runnerEnrollments = pgTable('runner_enrollments', {
  id: text('id').primaryKey(),
  /** Short, human-readable code shown to the operator (unique). */
  userCode: text('user_code').notNull().unique(),
  /** Hash of the long poll token the runner holds (unique). */
  pollTokenHash: text('poll_token_hash').notNull().unique(),
  /** pending | approved | consumed */
  status: text('status').notNull().default('pending'),
  hostname: text('hostname').notNull(),
  os: text('os').notNull().default('unknown'),
  /** Originating IP of the runner's start request (shown to the approver). */
  ip: text('ip'),
  /** Set on approval — the registered runner id to deliver. */
  runnerId: text('runner_id'),
  /** Set on approval — the runner's bearer to deliver once, encrypted; cleared on delivery. */
  runnerTokenEnc: text('runner_token'),
  approverUserId: text('approver_user_id'),
  /** Failed approval attempts against this code (lockout guard). */
  failedAttempts: integer('failed_attempts').notNull().default(0),
  createdAt: text('created_at').notNull(),
  expiresAt: text('expires_at').notNull(),
});

/**
 * The sandbox a thread runs in (change thread-sandboxes): which provider
 * account and machine, its runner, and the normalized lifecycle state.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const threadSandboxes = pgTable('thread_sandboxes', {
  threadId: text('thread_id').primaryKey(),
  userId: text('user_id').notNull(),
  connectionId: text('connection_id').notNull(),
  provider: text('provider').notNull(),
  /** Provider machine id; null until the provider accepted the create. */
  sandboxId: text('sandbox_id'),
  runnerId: text('runner_id'),
  sizeId: text('size_id').notNull(),
  /** `base` | `android` (`@funny/shared/sandbox-variant`). */
  variant: text('variant').notNull().default('base'),
  /** Repository cloned into the sandbox; reused for the project's next sandbox. */
  repoUrl: text('repo_url'),
  /** SHA-256 of the sandbox's LLM proxy token; the row going away revokes it. */
  llmTokenHash: text('llm_token_hash'),
  /** How the runner reaches the server: `direct` (null) or `reverse` (the server dials in). */
  runnerLink: text('runner_link'),
  /** queued | provisioning | installing | connecting | bootstrapping | running | stopping | stopped | failed | lost */
  state: text('state').notNull(),
  error: text('error'),
  /** Bumped on every re-provision; part of the provider idempotency key. */
  generation: integer('generation').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/**
 * A user's credential for a sandbox provider such as Boat (change
 * thread-sandboxes). The credential is encrypted at rest and never returned.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const infraConnections = pgTable('infra_connections', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  provider: text('provider').notNull(),
  label: text('label').notNull(),
  /** Non-secret provider config, validated by the provider's schema. */
  configJson: text('config_json').notNull().default('{}'),
  credentialEnc: text('credential_enc').notNull(),
  /** Account label reported by the provider at validation time. */
  accountLabel: text('account_label'),
  /** Machines its owner lets it run at once; null: as many as the provider accepts. */
  maxMachines: integer('max_machines'),
  createdAt: text('created_at').notNull(),
  lastValidatedAt: text('last_validated_at'),
});

/**
 * Threads that wait for a machine of a connection (openspec
 * factory-sandbox-capacity): a new sandbox, or a stopped one to wake. Written
 * only by `services/thread-sandboxes/sandbox-queue.ts`. The row goes when the
 * thread's message was handed over, or its start failed.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const sandboxQueue = pgTable('sandbox_queue', {
  threadId: text('thread_id').primaryKey(),
  connectionId: text('connection_id').notNull(),
  userId: text('user_id').notNull(),
  /** create | wake */
  kind: text('kind').notNull(),
  /** Lower goes first (`SANDBOX_RANKS`). */
  rank: integer('rank').notNull(),
  /** JSON: what to provision, and the messages to hand to the agent then. */
  payload: text('payload').notNull(),
  queuedAt: text('queued_at').notNull(),
});

/**
 * The runner templates this server built in a connection's provider account.
 * Other funny servers may use the same account, so only what is here may be
 * deleted. Written only by `services/thread-sandboxes/template-ledger.ts`; a
 * row goes once the provider deleted the template, or with its connection.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const sandboxTemplates = pgTable(
  'sandbox_templates',
  {
    connectionId: text('connection_id').notNull(),
    /** The provider's reference: a snapshot id or a checkpoint name. */
    ref: text('ref').notNull(),
    /** The server build it was made for. */
    version: text('version').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.connectionId, t.ref] })],
);

/**
 * How fast a connection starts machines, and what holds it (openspec
 * factory-sandbox-capacity). Same writer as `sandbox_queue`.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const sandboxCapacity = pgTable('sandbox_capacity', {
  connectionId: text('connection_id').primaryKey(),
  /** Creates and wakes per minute: rises slowly, falls when the provider refuses. */
  startsPerMinute: integer('starts_per_minute').notNull(),
  paceChangedAt: text('pace_changed_at').notNull(),
  nextStartAt: text('next_start_at').notNull(),
  /** The provider refused: nothing starts before this time. */
  blockedUntil: text('blocked_until'),
  /** full (no machine free) | pace (too many starts) */
  blockedBy: text('blocked_by'),
  blockedReason: text('blocked_reason'),
});

/**
 * A user's sandbox for one project (change project-sandboxes): which of their
 * own provider connections new threads use, at what size, and whether the
 * composer starts with the sandbox on. Per user, so in a shared project nobody
 * launches machines on another member's account. Rows of a connection are
 * removed with it by the connection service.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const projectSandboxSettings = pgTable(
  'project_sandbox_settings',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    connectionId: text('connection_id').notNull(),
    sizeId: text('size_id').notNull(),
    // Kind of machine: 'base' | 'android' (`@funny/shared/sandbox-variant`).
    variant: text('variant').notNull().default('base'),
    // Where this user's new threads run on this project: 'local' | 'worktree' | 'sandbox'.
    // connection_id/size_id are only meaningful when mode = 'sandbox'.
    mode: text('mode').notNull().default('local'),
    // 1 when this user's issue factory runs its threads in the sandbox
    // (connection_id/size_id), 0 for worktrees. Independent of `mode`.
    factorySandbox: integer('factory_sandbox').notNull().default(0),
    // 1 when this user's sandboxes also copy their work to a repository anyone can read.
    publicBackup: integer('public_backup').notNull().default(0),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] })],
);

/**
 * Single-use, short-lived token that lets a freshly provisioned sandbox runner
 * register itself as the `sandbox` runner of one thread without device-link
 * approval (change thread-sandboxes). Only the SHA-256 hash is stored.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const runnerProvisionTokens = pgTable('runner_provision_tokens', {
  id: text('id').primaryKey(),
  tokenHash: text('token_hash').notNull().unique(),
  userId: text('user_id').notNull(),
  projectId: text('project_id'),
  threadId: text('thread_id').notNull(),
  createdAt: text('created_at').notNull(),
  expiresAt: text('expires_at').notNull(),
  /** Set atomically when a runner registers with the token. */
  usedAt: text('used_at'),
  /** The runner created by the registration. */
  runnerId: text('runner_id'),
});

/**
 * Personal API tokens (openspec public-rest-api-v1): a user's credential for
 * the public REST API `/api/v1`, and nothing else. Only the SHA-256 hash of the
 * token is stored; `prefix` is its first characters, to tell tokens apart in
 * the list. A token stops working once `revoked_at` is set or `expires_at` is
 * past.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const personalAccessTokens = pgTable('personal_access_tokens', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  name: text('name').notNull(),
  prefix: text('prefix').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: text('created_at').notNull(),
  expiresAt: text('expires_at').notNull(),
  lastUsedAt: text('last_used_at'),
  revokedAt: text('revoked_at'),
});

/**
 * A user's own connection to GitHub through the deployment's App (openspec
 * github-app-one-click-connect, D3), one per user. Written only by
 * `services/github-app/connections.ts` in the server. Tokens are encrypted,
 * and null once the connection ended; `access_token_hash` names the token a
 * write was decided on.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const githubConnections = pgTable('github_connections', {
  userId: text('user_id').primaryKey(),
  /** The App the connection goes through; it is worth nothing with another. */
  appId: text('app_id').notNull(),
  githubUserId: text('github_user_id').notNull(),
  login: text('login').notNull(),
  state: text('state').notNull(),
  accessTokenEnc: text('access_token_enc'),
  accessTokenHash: text('access_token_hash'),
  /** ISO 8601, or null for an App whose user tokens do not expire. */
  accessExpiresAt: text('access_expires_at'),
  refreshTokenEnc: text('refresh_token_enc'),
  refreshExpiresAt: text('refresh_expires_at'),
  /** The process renewing the tokens; GitHub accepts a refresh token once. */
  leaseId: text('lease_id'),
  leaseUntil: text('lease_until'),
  connectedAt: text('connected_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/** A repository whose App installation waits for an organization owner's approval. */
// Dialect mirror, as above.
// fallow-ignore-next-line code-duplication
export const githubInstallRequests = pgTable(
  'github_install_requests',
  {
    userId: text('user_id').notNull(),
    /** `owner/name`, lowercase. */
    repo: text('repo').notNull(),
    requestedAt: text('requested_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.repo] })],
);

export const runnerOperationIdempotency = pgTable(
  'runner_operation_idempotency',
  {
    runnerId: text('runner_id').notNull(),
    operationKind: text('operation_kind').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    requestFingerprint: text('request_fingerprint').notNull(),
    status: text('status').notNull(),
    outcomeJson: text('outcome_json'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    expiresAt: text('expires_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.runnerId, t.operationKind, t.idempotencyKey] })],
);

export const runnerEventReceipts = pgTable(
  'runner_event_receipts',
  {
    runnerId: text('runner_id').notNull(),
    threadId: text('thread_id').notNull(),
    executionId: text('execution_id').notNull(),
    highestContiguousSequence: text('highest_contiguous_sequence').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.runnerId, t.executionId] })],
);

// ── Better Auth tables ──────────────────────────────────────────

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  // Better Auth treats emailVerified/banned as booleans. Postgres is strictly
  // typed, so these MUST be boolean columns — SQLite (schema.sqlite.ts) keeps
  // them as integers since it stores booleans as 0/1 transparently.
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  createdAt: dateText('created_at').notNull(),
  updatedAt: dateText('updated_at').notNull(),
  username: text('username').unique(),
  displayUsername: text('display_username'),
  role: text('role'),
  banned: boolean('banned'),
  banReason: text('ban_reason'),
  banExpires: dateText('ban_expires'),
});

// Better Auth requires matching fields in both dialect-specific schemas.
// fallow-ignore-next-line code-duplication
export const session = pgTable('session', {
  id: text('id').primaryKey(),
  expiresAt: dateText('expires_at').notNull(),
  token: text('token').notNull().unique(),
  createdAt: dateText('created_at').notNull(),
  updatedAt: dateText('updated_at').notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  impersonatedBy: text('impersonated_by'),
  activeOrganizationId: text('active_organization_id'),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
});

export const account = pgTable('account', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: dateText('access_token_expires_at'),
  refreshTokenExpiresAt: dateText('refresh_token_expires_at'),
  scope: text('scope'),
  password: text('password'),
  createdAt: dateText('created_at').notNull(),
  updatedAt: dateText('updated_at').notNull(),
});

export const verification = pgTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: dateText('expires_at').notNull(),
  createdAt: dateText('created_at'),
  updatedAt: dateText('updated_at'),
});

export const organization = pgTable('organization', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').unique(),
  logo: text('logo'),
  createdAt: dateText('created_at').notNull(),
  metadata: text('metadata'),
});

export const member = pgTable('member', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id')
    .notNull()
    .references(() => organization.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  role: text('role').notNull(),
  createdAt: dateText('created_at').notNull(),
});

// ── Agent Templates (global, per-user) ──────────────────
export const agentTemplates = pgTable('agent_templates', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  name: text('name').notNull(),
  description: text('description'),
  icon: text('icon'),
  color: text('color'),
  model: text('model'),
  systemPromptMode: text('system_prompt_mode').notNull().default('prepend'),
  systemPrompt: text('system_prompt'),
  disallowedTools: text('disallowed_tools'), // JSON array
  mcpServers: text('mcp_servers'), // JSON array
  builtinSkillsDisabled: text('builtin_skills_disabled'), // JSON array
  customSkillPaths: text('custom_skill_paths'), // JSON array
  agentName: text('agent_name'),
  shared: intBoolean('shared').notNull().default(false), // visible to all users
  variables: text('variables'), // JSON array
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

// Better Auth requires matching fields in both dialect-specific schemas.
// fallow-ignore-next-line code-duplication
export const invitation = pgTable('invitation', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id')
    .notNull()
    .references(() => organization.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  role: text('role'),
  status: text('status').notNull(),
  createdAt: dateText('created_at').notNull(),
  expiresAt: dateText('expires_at').notNull(),
  inviterId: text('inviter_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
});

/** Browser push subscriptions, isolated by authenticated user. */
export const pushSubscriptions = pgTable('push_subscriptions', {
  endpoint: text('endpoint').primaryKey(),
  userId: text('user_id').notNull(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
});

/**
 * Project secrets (openspec `project-secrets`): named values handed to the
 * project's agents as environment variables. `scope = 'project'` rows are
 * shared by the members and carry `user_id = ''` (not NULL: a unique index
 * treats NULLs as distinct, which would allow duplicate shared names);
 * `scope = 'user'` rows belong to one member. `ciphertext` is keyring-encrypted.
 */
// fallow-ignore-next-line code-duplication
export const projectSecrets = pgTable(
  'project_secrets',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    scope: text('scope').notNull(),
    userId: text('user_id').notNull().default(''),
    name: text('name').notNull(),
    ciphertext: text('ciphertext').notNull(),
    allowInSandbox: integer('allow_in_sandbox').notNull().default(0),
    description: text('description'),
    updatedBy: text('updated_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [uniqueIndex('project_secrets_scope_name').on(t.projectId, t.scope, t.userId, t.name)],
);

/** See the SQLite schema (`schema-sqlite/auth-tables.ts`). */
// fallow-ignore-next-line code-duplication
export const secretRequests = pgTable(
  'secret_requests',
  {
    id: text('id').primaryKey(),
    threadId: text('thread_id').notNull(),
    userId: text('user_id').notNull(),
    projectId: text('project_id'),
    name: text('name').notNull(),
    reason: text('reason').notNull(),
    delivery: text('delivery').notNull(),
    state: text('state').notNull(),
    ciphertext: text('ciphertext'),
    shared: integer('shared').notNull().default(0),
    allowInSandbox: integer('allow_in_sandbox').notNull().default(0),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull(),
    answeredAt: text('answered_at'),
    deliveredAt: text('delivered_at'),
  },
  (t) => [
    index('secret_requests_thread_state').on(t.threadId, t.state),
    index('secret_requests_user_created').on(t.userId, t.createdAt),
  ],
);

/** See the SQLite schema (`schema-sqlite/auth-tables.ts`). */
// fallow-ignore-next-line code-duplication
export const threadSpawnRequests = pgTable(
  'thread_spawn_requests',
  {
    id: text('id').primaryKey(),
    threadId: text('thread_id').notNull(),
    userId: text('user_id').notNull(),
    projectId: text('project_id').notNull(),
    title: text('title').notNull(),
    prompt: text('prompt').notNull(),
    mode: text('mode').notNull(),
    model: text('model').notNull(),
    state: text('state').notNull(),
    startedThreadId: text('started_thread_id'),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    answeredAt: text('answered_at'),
  },
  (t) => [
    index('thread_spawn_requests_thread_state').on(t.threadId, t.state),
    index('thread_spawn_requests_user_created').on(t.userId, t.createdAt),
  ],
);

// ── Artifacts (openspec form-artifacts) ──
// fallow-ignore-next-line code-duplication
export const artifacts = pgTable(
  'artifacts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    /** A label for filtering, not an owner: the project may be gone. */
    projectId: text('project_id'),
    /** The thread whose agent made it. */
    threadId: text('thread_id'),
    type: text('type').notNull(),
    title: text('title').notNull(),
    /** JSON, validated by the type's content schema. */
    content: text('content').notNull(),
    createdAt: text('created_at').notNull(),
    /** Bumped by each accepted edit of a board (compare-and-set); 1 for a form. */
    version: integer('version').notNull().default(1),
    /** JSON summary of the edit that made `version`, for the canvas to animate. */
    lastEdit: text('last_edit'),
  },
  (t) => [index('idx_artifacts_user_created').on(t.userId, t.createdAt)],
);

// fallow-ignore-next-line code-duplication
export const artifactLinks = pgTable(
  'artifact_links',
  {
    id: text('id').primaryKey(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    label: text('label'),
    createdAt: text('created_at').notNull(),
    openedAt: text('opened_at'),
    submittedAt: text('submitted_at'),
    revokedAt: text('revoked_at'),
  },
  (t) => [index('idx_artifact_links_artifact').on(t.artifactId)],
);

// fallow-ignore-next-line code-duplication
export const artifactAnswers = pgTable(
  'artifact_answers',
  {
    linkId: text('link_id')
      .notNull()
      .references(() => artifactLinks.id, { onDelete: 'cascade' }),
    questionId: text('question_id').notNull(),
    answer: text('answer').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.linkId, t.questionId] })],
);

/**
 * A user's storage cleanup (openspec `storage-cleanup`): the policy of
 * Settings → Worktrees → Cleanup, when the next hourly run is due (claimed
 * with a compare-and-set so one server process runs it), and the last run's report.
 */
export const worktreeCleanupSettings = pgTable('worktree_cleanup_settings', {
  userId: text('user_id').primaryKey(),
  /** JSON `WorktreeCleanupPolicy`. */
  policy: text('policy').notNull(),
  nextRunAt: text('next_run_at'),
  /** JSON `CleanupReport` of the last run. */
  lastReport: text('last_report'),
  updatedAt: text('updated_at').notNull(),
});

/**
 * A user's interface state that follows them between browsers (grid, sidebar,
 * appearance, panel sizes): one row per `localStorage` key listed in
 * `@funny/shared/contracts/ui-state`, holding the exact string the browser stores.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const userUiState = pgTable(
  'user_ui_state',
  {
    userId: text('user_id').notNull(),
    key: text('key').notNull(),
    value: text('value').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);

// ── Code Tours ────────────────────────────────────────
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const codeTours = pgTable(
  'code_tours',
  {
    id: text('id').primaryKey(),
    threadId: text('thread_id').notNull().unique(),
    projectId: text('project_id'),
    userId: text('user_id').notNull(),
    title: text('title').notNull(),
    version: integer('version').notNull().default(1),
    /** JSON `CodeTourDocument`. */
    document: text('document').notNull(),
    /** JSON `CodeTourProgress`. */
    progress: text('progress').notNull().default('{"checkedStepIds":[],"checkedFiles":[]}'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('idx_code_tours_user').on(t.userId, t.updatedAt)],
);

// ── Workflow runs (openspec durable-workflow-runs) ─────────────
/** A workflow run on a thread. Its states are in `workflow-run-machine.ts`; times are epoch ms. */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const workflowRuns = pgTable(
  'workflow_runs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    projectId: text('project_id').notNull(),
    threadId: text('thread_id')
      .notNull()
      .references(() => threads.id, { onDelete: 'cascade' }),
    workflowName: text('workflow_name').notNull(),
    /** JSON `WorkflowBundle`: what the run executes, whatever its files become. */
    definition: text('definition').notNull(),
    digest: text('digest').notNull(),
    /** JSON object. */
    inputs: text('inputs').notNull(),
    status: text('status').notNull(),
    currentStep: text('current_step'),
    /** Why no step moves on, when it is not an approval (the runner is offline). */
    waitReason: text('wait_reason'),
    error: text('error'),
    /** What started it: `manual`. */
    source: text('source').notNull(),
    /** The server process that drives it. */
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: bigint('lease_expires_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    endedAt: bigint('ended_at', { mode: 'number' }),
  },
  (t) => [
    uniqueIndex('workflow_runs_one_working')
      .on(t.threadId)
      .where(sql`status = 'running'`),
    index('workflow_runs_project').on(t.projectId, t.userId, t.createdAt),
  ],
);

/**
 * The journal of workflow runs: the columns of `workflow_node_executions`. An
 * execution of a called workflow keeps the root run's id, with
 * `<calling node>/<visit>/` before its node id.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const workflowRunExecutions = pgTable(
  'workflow_run_executions',
  {
    runId: text('run_id')
      .notNull()
      .references(() => workflowRuns.id, { onDelete: 'cascade' }),
    nodeId: text('node_id').notNull(),
    visit: text('visit').notNull(),
    attempt: integer('attempt').notNull(),
    status: text('status').notNull(),
    output: text('output'),
    error: text('error'),
    data: text('data'),
    startedAt: bigint('started_at', { mode: 'number' }).notNull(),
    finishedAt: bigint('finished_at', { mode: 'number' }),
  },
  (t) => [primaryKey({ columns: [t.runId, t.nodeId, t.visit, t.attempt] })],
);

/** An approval step of a run: one question, answered once (`workflow-run-machine.ts`). */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const workflowRunApprovals = pgTable(
  'workflow_run_approvals',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => workflowRuns.id, { onDelete: 'cascade' }),
    nodeId: text('node_id').notNull(),
    visit: text('visit').notNull(),
    /** The attempt of the step that asked: a restart keeps it, a resumed run asks anew. */
    attempt: integer('attempt').notNull(),
    message: text('message').notNull(),
    captureResponse: integer('capture_response').notNull(),
    status: text('status').notNull(),
    response: text('response'),
    deadline: bigint('deadline', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    answeredAt: bigint('answered_at', { mode: 'number' }),
  },
  (t) => [uniqueIndex('workflow_run_approvals_question').on(t.runId, t.nodeId, t.visit, t.attempt)],
);

/** Per-user Pulse configuration and pointer to the active Pulse thread (`/pulse`). */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const pulseSettings = pgTable('pulse_settings', {
  userId: text('user_id').primaryKey(),
  threadId: text('thread_id'),
  paused: integer('paused').notNull().default(0),
  sessionTurnCount: integer('session_turn_count').notNull().default(0),
  updatedAt: text('updated_at').notNull(),
});

/** Live structured index of pending and recent entities tracked by Pulse for each user. */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const pulseIndex = pgTable(
  'pulse_index',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    projectId: text('project_id'),
    projectName: text('project_name'),
    title: text('title').notNull(),
    status: text('status').notNull(),
    summary: text('summary').notNull(),
    deepLink: text('deep_link').notNull(),
    metaJson: text('meta_json'),
    lastEventAt: text('last_event_at').notNull(),
    seenAt: text('seen_at'),
    resolvedAt: text('resolved_at'),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('pulse_index_user_entity_uq').on(t.userId, t.entityType, t.entityId),
    index('idx_pulse_index_user_status').on(t.userId, t.status),
  ],
);

/** Debounced event queue claimed once across server processes to wake a user's Pulse thread. */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const pulsePendingEvents = pgTable(
  'pulse_pending_events',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    eventKind: text('event_kind').notNull(),
    payloadJson: text('payload_json').notNull(),
    createdAt: text('created_at').notNull(),
    deliverAfter: text('deliver_after').notNull(),
    claimedAt: text('claimed_at'),
    deliveredAt: text('delivered_at'),
  },
  (t) => [index('idx_pulse_pending_user_deliver').on(t.userId, t.deliveredAt, t.deliverAfter)],
);
