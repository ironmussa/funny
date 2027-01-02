// Runtime tables of the SQLite schema (re-exported from `../schema.sqlite.js`).
import { sql } from 'drizzle-orm';
import {
  sqliteTable,
  text,
  real,
  integer,
  primaryKey,
  uniqueIndex,
  index,
} from 'drizzle-orm/sqlite-core';

import {
  DEFAULT_FOLLOW_UP_MODE,
  DEFAULT_MODEL,
  DEFAULT_PROVIDER,
  DEFAULT_THREAD_MODE,
  DEFAULT_PERMISSION_MODE,
} from '../../models.js';

// fallow-ignore-next-line code-duplication
export const projects = sqliteTable('projects', {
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
  defaultAgentTemplateId: text('default_agent_template_id'), // default template for new threads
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

export const designs = sqliteTable('designs', {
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
export const threads = sqliteTable('threads', {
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
  initSlashCommands: text('init_slash_commands'), // SDK-reported slash commands (JSON string[])
  runnerId: text('runner_id'), // which runner handles this thread (multi/team mode)
  mergedAt: text('merged_at'), // set when worktree is merged+cleaned — explicit post-merge signal
  contextRecoveryReason: text('context_recovery_reason'), // why context recovery is needed (model_changed, provider_changed)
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
export const threadMessages = sqliteTable('thread_messages', {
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
export const threadCrews = sqliteTable('thread_crews', {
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
export const threadSessions = sqliteTable(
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

export const messages = sqliteTable('messages', {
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

/**
 * A message's content folded for search (`normalizeSearchText`: no case, no
 * diacritics), so a case-insensitive search is one `LIKE` on this column
 * instead of a scan of every message with a non-ASCII character. Kept out of
 * `messages` so thread reads (`select()`) do not load it.
 *
 * The server's migration `202612242110_message_search_index` gives the table an integer key (`id`, not
 * declared here) and triggers that keep `message_search_index`, its trigram
 * index, in step with every write.
 */
export const messageSearchText = sqliteTable('message_search_text', {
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
export const autoModelTurns = sqliteTable(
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

export const startupCommands = sqliteTable('startup_commands', {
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

export const toolCalls = sqliteTable('tool_calls', {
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
export const pendingPermissionRequests = sqliteTable(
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
export const repoAutomations = sqliteTable(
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
export const repoAutomationSyncs = sqliteTable('repo_automation_syncs', {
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

export const automations = sqliteTable(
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

export const automationRuns = sqliteTable('automation_runs', {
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
export const automationFindings = sqliteTable(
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
export const automationOccurrenceClaims = sqliteTable(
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

export const watchers = sqliteTable('watchers', {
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
  nextWakeAt: integer('next_wake_at').notNull(),
  lastDelayMs: integer('last_delay_ms').notNull().default(0),
  wakeCount: integer('wake_count').notNull().default(0),
  maxWakes: integer('max_wakes').notNull().default(20),
  // Epoch-ms hard lifetime ceiling; null = no deadline.
  deadline: integer('deadline'),
  status: text('status').notNull().default('pending'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const jobs = sqliteTable('jobs', {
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
  // OS pid of the detached session leader; null until known. Liveness is
  // probed with `kill -0`; the exitfile is authoritative for completion.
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
export const activities = sqliteTable(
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

export const userProfiles = sqliteTable('user_profiles', {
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

export const stageHistory = sqliteTable('stage_history', {
  id: text('id').primaryKey(),
  threadId: text('thread_id')
    .notNull()
    .references(() => threads.id, { onDelete: 'cascade' }),
  fromStage: text('from_stage'),
  toStage: text('to_stage').notNull(),
  changedAt: text('changed_at').notNull(),
});

export const threadComments = sqliteTable('thread_comments', {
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
 * Per-thread share grants. A thread owner grants a specific user read+comment
 * access to a single thread. Identity-gated: access is decided by the requesting
 * user's id against this table, not by a link/token. See the `thread-sharing`
 * change. PK `(thread_id, shared_with_user_id)` makes a re-share idempotent.
 */
export const threadShares = sqliteTable(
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
export const messageQueue = sqliteTable('message_queue', {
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
export const mcpConnections = sqliteTable(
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

export const pipelines = sqliteTable('pipelines', {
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

export const pipelineRuns = sqliteTable('pipeline_runs', {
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

export const teamProjects = sqliteTable(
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

export const threadEvents = sqliteTable('thread_events', {
  id: text('id').primaryKey(),
  threadId: text('thread_id')
    .notNull()
    .references(() => threads.id, { onDelete: 'cascade' }),
  eventType: text('event_type').notNull(),
  data: text('data').notNull(),
  createdAt: text('created_at').notNull(),
});

export const instanceSettings = sqliteTable('instance_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/**
 * Per-user, per-project tool permission rules. Used to persist
 * "always allow in this project" choices the user makes from the
 * permission approval card.
 *
 * - `pattern` is null to match any input for that tool, otherwise
 *   for Bash it's a command prefix and for other tools it's an
 *   exact match against the serialized tool input (see
 *   serializeToolInput in agent-message-handler).
 * - `decision` is 'allow' or 'deny'.
 */
export const permissionRules = sqliteTable('permission_rules', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  projectPath: text('project_path').notNull(),
  toolName: text('tool_name').notNull(),
  pattern: text('pattern'),
  decision: text('decision').notNull(),
  createdAt: text('created_at').notNull(),
});

export const agentExecutionProfiles = sqliteTable('agent_execution_profiles', {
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
export const projectAgentProfileBindings = sqliteTable(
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
