// ── Server-only tables (multi/team mode) ───────────────────────
// Re-exported from `../schema.sqlite.js`.
import {
  sqliteTable,
  text,
  integer,
  primaryKey,
  index,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

import { projects } from './runtime-tables.js';

// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const runners = sqliteTable('runners', {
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

export const runnerProjectAssignments = sqliteTable(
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
export const projectRunnerSettings = sqliteTable('project_runner_settings', {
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
export const runnerPolicyVersion = sqliteTable('runner_policy_version', {
  id: integer('id').primaryKey(),
  version: integer('version').notNull(),
});

export const runnerTasks = sqliteTable('runner_tasks', {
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

export const projectMembers = sqliteTable(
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

/**
 * Where a user without a `project_members` row (an organization member who
 * opened a shared project) works on it. A path, never access: nothing decides
 * a role from this table.
 */
export const projectLocalPaths = sqliteTable(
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
 * Unified resource-access grants (unified-rbac-grants). One row = one subject's
 * canonical role on one resource. `resource_type` ∈ {'org','project','thread'};
 * `role` is the canonical lattice value {'owner','admin','contributor','viewer'}.
 * The composite PK makes a re-grant idempotent. Collapses `project_members.role`,
 * `thread_shares`, and `team_projects` behind a single authorizer that walks the
 * thread→project→org inheritance chain. Org rows are shadow-synced from Better
 * Auth `member` (which stays canonical for org membership).
 */
export const resourceGrants = sqliteTable(
  'resource_grants',
  {
    subjectId: text('subject_id').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id').notNull(),
    role: text('role').notNull(),
    grantedBy: text('granted_by').notNull(),
    createdAt: text('created_at').notNull(),
  },
  // Lookup indexes (idx_resource_grants_resource / _subject) are created in the
  // server migration, matching how thread_shares' index is defined.
  (t) => [primaryKey({ columns: [t.subjectId, t.resourceType, t.resourceId] })],
);

/**
 * Per-collaborator project configuration, split out from authorization
 * (unified-rbac-grants). Holds the member's own local working directory for a
 * project — a config fact, not an access fact. Membership/role lives in
 * `resource_grants`; this table only answers "where is this user's local copy?".
 */
export const projectMemberConfig = sqliteTable(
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

export const inviteLinks = sqliteTable('invite_links', {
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
export const runnerEnrollments = sqliteTable('runner_enrollments', {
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
export const threadSandboxes = sqliteTable('thread_sandboxes', {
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
export const infraConnections = sqliteTable('infra_connections', {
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
export const sandboxQueue = sqliteTable('sandbox_queue', {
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
export const sandboxTemplates = sqliteTable(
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
export const sandboxCapacity = sqliteTable('sandbox_capacity', {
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
export const projectSandboxSettings = sqliteTable(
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
export const runnerProvisionTokens = sqliteTable('runner_provision_tokens', {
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
export const personalAccessTokens = sqliteTable('personal_access_tokens', {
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
export const githubConnections = sqliteTable('github_connections', {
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
export const githubInstallRequests = sqliteTable(
  'github_install_requests',
  {
    userId: text('user_id').notNull(),
    /** `owner/name`, lowercase. */
    repo: text('repo').notNull(),
    requestedAt: text('requested_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.repo] })],
);

export const runnerOperationIdempotency = sqliteTable(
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

export const runnerEventReceipts = sqliteTable(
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

/**
 * A user's storage cleanup (openspec `storage-cleanup`): the policy of
 * Settings → Worktrees → Cleanup, when the next hourly run is due (claimed
 * with a compare-and-set so one server process runs it), and the last run's report.
 */
export const worktreeCleanupSettings = sqliteTable('worktree_cleanup_settings', {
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
export const userUiState = sqliteTable(
  'user_ui_state',
  {
    userId: text('user_id').notNull(),
    key: text('key').notNull(),
    value: text('value').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);

/** Per-user Pulse configuration and pointer to the active Pulse thread (`/pulse`). */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const pulseSettings = sqliteTable('pulse_settings', {
  userId: text('user_id').primaryKey(),
  threadId: text('thread_id'),
  paused: integer('paused').notNull().default(0),
  sessionTurnCount: integer('session_turn_count').notNull().default(0),
  updatedAt: text('updated_at').notNull(),
});

/** Live structured index of pending and recent entities tracked by Pulse for each user. */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const pulseIndex = sqliteTable(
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
export const pulsePendingEvents = sqliteTable(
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
