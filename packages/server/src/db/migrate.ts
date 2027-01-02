/* eslint-disable max-lines */
/**
 * Central server migrations — dialect-agnostic.
 *
 * Uses the shared migration infrastructure from @funny/shared.
 * Each package defines its own migrations array and calls `runMigrations()`.
 *
 * The raw SQL uses TEXT/INTEGER/REAL types which work identically in both
 * SQLite and PostgreSQL. Dialect-specific features (FTS5, tsvector) are
 * guarded by `ctx().dialect` checks.
 */

import {
  type Migration,
  createMigrationContext,
  runMigrations,
  migrateThreadSessions,
  sql,
} from '@funny/shared/db/migrate';
import { getTableColumns } from 'drizzle-orm';
import { nanoid } from 'nanoid';

import { encrypt } from '../lib/crypto.js';
import { log } from '../lib/logger.js';
import { storeToken } from '../lib/stored-token.js';
import { db, dbDialect } from './index.js';
import { factorySettings } from './schema.js';

// Lazily create context — db may not be ready at import time
let migrationContext: ReturnType<typeof createMigrationContext> | null = null;
function ctx() {
  if (!migrationContext) migrationContext = createMigrationContext(db, dbDialect);
  return migrationContext;
}

const migrations: Migration[] = [
  {
    name: '001_projects',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          path TEXT NOT NULL DEFAULT '',
          color TEXT,
          follow_up_mode TEXT NOT NULL DEFAULT 'interrupt',
          default_provider TEXT,
          default_model TEXT,
          default_mode TEXT,
          default_permission_mode TEXT,
          default_branch TEXT,
          urls TEXT,
          system_prompt TEXT,
          launcher_url TEXT,
          user_id TEXT NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        )
      `);

      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS project_members (
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'member',
          local_path TEXT,
          joined_at TEXT NOT NULL,
          PRIMARY KEY (project_id, user_id)
        )
      `);

      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_project_members_user
        ON project_members (user_id)
      `);
    },
  },
  {
    name: '002_runners',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS runners (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          hostname TEXT NOT NULL,
          user_id TEXT,
          token TEXT NOT NULL UNIQUE,
          status TEXT NOT NULL DEFAULT 'offline',
          os TEXT NOT NULL DEFAULT 'unknown',
          workspace TEXT,
          http_url TEXT,
          active_thread_ids TEXT NOT NULL DEFAULT '[]',
          registered_at TEXT NOT NULL,
          last_heartbeat_at TEXT NOT NULL
        )
      `);

      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS runner_project_assignments (
          runner_id TEXT NOT NULL REFERENCES runners(id) ON DELETE CASCADE,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          local_path TEXT NOT NULL,
          assigned_at TEXT NOT NULL,
          PRIMARY KEY (runner_id, project_id)
        )
      `);

      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_runner_assignments_project
        ON runner_project_assignments (project_id)
      `);

      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS runner_tasks (
          id TEXT PRIMARY KEY,
          runner_id TEXT NOT NULL REFERENCES runners(id) ON DELETE CASCADE,
          type TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          payload TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          result_data TEXT,
          result_error TEXT,
          created_at TEXT NOT NULL,
          completed_at TEXT
        )
      `);

      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_runner_tasks_runner_status
        ON runner_tasks (runner_id, status)
      `);
    },
  },
  {
    name: '003_user_profiles',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS user_profiles (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL UNIQUE,
          git_name TEXT,
          git_email TEXT,
          github_token TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
    },
  },
  {
    name: '004_instance_settings',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS instance_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
    },
  },
  {
    name: '005_runner_http_url',
    async up() {
      await ctx().addColumn('runners', 'http_url', 'TEXT');
    },
  },
  {
    name: '006_threads',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS threads (
          id TEXT PRIMARY KEY,
          project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
          runner_id TEXT REFERENCES runners(id) ON DELETE SET NULL,
          user_id TEXT NOT NULL,
          title TEXT,
          status TEXT NOT NULL DEFAULT 'idle',
          stage TEXT NOT NULL DEFAULT 'backlog',
          model TEXT,
          mode TEXT,
          branch TEXT,
          created_at TEXT NOT NULL,
          completed_at TEXT
        )
      `);

      // Add runner_id if the table already existed without it
      await ctx().addColumn('threads', 'runner_id', 'TEXT');

      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_threads_project
        ON threads (project_id)
      `);

      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_threads_runner
        ON threads (runner_id)
      `);

      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_threads_user
        ON threads (user_id)
      `);
    },
  },
  {
    name: '007_runners_user_id',
    async up() {
      // The runners table may have been created by the runtime package (migration 041_runners)
      // with a different schema (project_paths instead of user_id). Ensure user_id exists.
      await ctx().addColumn('runners', 'user_id', 'TEXT');
    },
  },
  {
    name: '008_invite_links',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS invite_links (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL,
          token TEXT NOT NULL UNIQUE,
          role TEXT NOT NULL DEFAULT 'member',
          created_by TEXT NOT NULL,
          expires_at TEXT,
          max_uses TEXT,
          use_count TEXT NOT NULL DEFAULT '0',
          revoked TEXT NOT NULL DEFAULT '0',
          created_at TEXT NOT NULL
        )
      `);

      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_invite_links_token
        ON invite_links (token)
      `);

      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_invite_links_org
        ON invite_links (organization_id)
      `);
    },
  },

  // ── Migrations to match runtime tables ──────────────────────────

  {
    name: '009_messages',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          timestamp TEXT NOT NULL,
          images TEXT,
          model TEXT,
          permission_mode TEXT,
          author TEXT
        )
      `);

      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_messages_thread_timestamp
        ON messages (thread_id, timestamp)
      `);
    },
  },

  {
    name: '010_messages_search_vector',
    async up() {
      if (ctx().dialect === 'pg') {
        // PostgreSQL: add tsvector column + GIN index for full-text search
        await ctx().exec(
          sql.raw(`
          ALTER TABLE messages ADD COLUMN IF NOT EXISTS search_vector tsvector
            GENERATED ALWAYS AS (to_tsvector('english', content)) STORED
        `),
        );
        await ctx().exec(
          sql.raw(`
          CREATE INDEX IF NOT EXISTS idx_messages_search_vector
          ON messages USING gin(search_vector)
        `),
        );
      }
      // SQLite: see 202612242110_message_search_index.
    },
  },

  {
    name: '011_tool_calls',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS tool_calls (
          id TEXT PRIMARY KEY,
          message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          input TEXT,
          output TEXT,
          author TEXT
        )
      `);
    },
  },

  {
    name: '012_startup_commands',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS startup_commands (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          label TEXT NOT NULL,
          command TEXT NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          port INTEGER,
          port_env_var TEXT,
          created_at TEXT NOT NULL
        )
      `);
    },
  },

  {
    name: '013_automations',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS automations (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          prompt TEXT NOT NULL,
          schedule TEXT NOT NULL,
          model TEXT NOT NULL DEFAULT 'sonnet',
          mode TEXT NOT NULL DEFAULT 'worktree',
          permission_mode TEXT NOT NULL DEFAULT 'autoEdit',
          provider TEXT NOT NULL DEFAULT 'claude',
          base_branch TEXT,
          enabled INTEGER NOT NULL DEFAULT 1,
          max_run_history INTEGER NOT NULL DEFAULT 20,
          last_run_at TEXT,
          next_run_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);

      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS automation_runs (
          id TEXT PRIMARY KEY,
          automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          status TEXT NOT NULL DEFAULT 'running',
          triage_status TEXT NOT NULL DEFAULT 'pending',
          has_findings INTEGER,
          summary TEXT,
          started_at TEXT NOT NULL,
          completed_at TEXT
        )
      `);
    },
  },

  {
    name: '014_mcp_oauth_tokens',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS mcp_oauth_tokens (
          id TEXT PRIMARY KEY,
          server_name TEXT NOT NULL,
          project_path TEXT NOT NULL,
          server_url TEXT NOT NULL,
          access_token TEXT NOT NULL,
          refresh_token TEXT,
          token_type TEXT NOT NULL DEFAULT 'Bearer',
          expires_at TEXT,
          scope TEXT,
          token_endpoint TEXT,
          client_id TEXT,
          client_secret TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
    },
  },

  {
    name: '015_thread_comments',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS thread_comments (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT 'user',
          content TEXT NOT NULL,
          created_at TEXT NOT NULL
        )
      `);
    },
  },

  {
    name: '016_message_queue',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS message_queue (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          content TEXT NOT NULL,
          provider TEXT,
          model TEXT,
          permission_mode TEXT,
          images TEXT,
          allowed_tools TEXT,
          disallowed_tools TEXT,
          file_references TEXT,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        )
      `);

      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_message_queue_thread
        ON message_queue (thread_id, sort_order)
      `);
    },
  },

  {
    name: '017_stage_history',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS stage_history (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          from_stage TEXT,
          to_stage TEXT NOT NULL,
          changed_at TEXT NOT NULL
        )
      `);
    },
  },

  {
    name: '018_pipelines',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS pipelines (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          review_model TEXT NOT NULL DEFAULT 'sonnet',
          fix_model TEXT NOT NULL DEFAULT 'sonnet',
          max_iterations INTEGER NOT NULL DEFAULT 10,
          precommit_fix_enabled INTEGER NOT NULL DEFAULT 0,
          precommit_fix_model TEXT NOT NULL DEFAULT 'sonnet',
          precommit_fix_max_iterations INTEGER NOT NULL DEFAULT 3,
          reviewer_prompt TEXT,
          corrector_prompt TEXT,
          precommit_fixer_prompt TEXT,
          commit_message_prompt TEXT,
          test_enabled INTEGER NOT NULL DEFAULT 0,
          test_command TEXT,
          test_fix_enabled INTEGER NOT NULL DEFAULT 0,
          test_fix_model TEXT NOT NULL DEFAULT 'sonnet',
          test_fix_max_iterations INTEGER NOT NULL DEFAULT 3,
          test_fixer_prompt TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);

      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS pipeline_runs (
          id TEXT PRIMARY KEY,
          pipeline_id TEXT NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          status TEXT NOT NULL DEFAULT 'running',
          current_stage TEXT NOT NULL DEFAULT 'reviewer',
          iteration INTEGER NOT NULL DEFAULT 0,
          max_iterations INTEGER NOT NULL DEFAULT 10,
          commit_sha TEXT,
          verdict TEXT,
          findings TEXT,
          fixer_thread_id TEXT,
          reviewer_thread_id TEXT,
          precommit_iteration INTEGER,
          hook_name TEXT,
          hook_error TEXT,
          created_at TEXT NOT NULL,
          completed_at TEXT
        )
      `);

      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_pipeline_runs_pipeline
        ON pipeline_runs (pipeline_id)
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_pipeline_runs_thread
        ON pipeline_runs (thread_id)
      `);
    },
  },

  {
    name: '019_team_projects',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS team_projects (
          team_id TEXT NOT NULL,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          created_at TEXT NOT NULL,
          PRIMARY KEY (team_id, project_id)
        )
      `);

      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_team_projects_team ON team_projects (team_id)
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_team_projects_project ON team_projects (project_id)
      `);
    },
  },

  {
    name: '020_thread_events',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS thread_events (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          event_type TEXT NOT NULL,
          data TEXT NOT NULL,
          created_at TEXT NOT NULL
        )
      `);

      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_thread_events_thread_created
        ON thread_events (thread_id, created_at)
      `);
    },
  },

  {
    name: '021_pty_sessions',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS pty_sessions (
          id TEXT PRIMARY KEY,
          tmux_session TEXT NOT NULL UNIQUE,
          user_id TEXT NOT NULL,
          cwd TEXT NOT NULL,
          shell TEXT,
          cols INTEGER NOT NULL DEFAULT 80,
          rows INTEGER NOT NULL DEFAULT 24,
          project_id TEXT,
          label TEXT,
          terminal_state TEXT,
          created_at TEXT NOT NULL
        )
      `);
    },
  },

  {
    name: '022_project_hooks',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS project_hooks (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          hook_type TEXT NOT NULL DEFAULT 'postCommit',
          label TEXT NOT NULL,
          command TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        )
      `);
    },
  },

  // ── Add missing columns to existing server tables ───────────────

  {
    name: '023_threads_missing_columns',
    async up() {
      await ctx().addColumn('threads', 'archived', 'INTEGER NOT NULL', '0');
      await ctx().addColumn('threads', 'permission_mode', 'TEXT NOT NULL', "'autoEdit'");
      await ctx().addColumn('threads', 'base_branch', 'TEXT');
      await ctx().addColumn('threads', 'automation_id', 'TEXT');
      await ctx().addColumn('threads', 'pinned', 'INTEGER NOT NULL', '0');
      await ctx().addColumn('threads', 'initial_prompt', 'TEXT');
      await ctx().addColumn('threads', 'provider', 'TEXT NOT NULL', "'claude'");
      await ctx().addColumn('threads', 'external_request_id', 'TEXT');
      await ctx().addColumn('threads', 'init_tools', 'TEXT');
      await ctx().addColumn('threads', 'init_cwd', 'TEXT');
      await ctx().addColumn('threads', 'source', 'TEXT NOT NULL', "'web'");
      await ctx().addColumn('threads', 'parent_thread_id', 'TEXT');
      await ctx().addColumn('threads', 'created_by', 'TEXT');
      await ctx().addColumn('threads', 'runtime', 'TEXT NOT NULL', "'local'");
      await ctx().addColumn('threads', 'container_url', 'TEXT');
      await ctx().addColumn('threads', 'container_name', 'TEXT');
      await ctx().addColumn('threads', 'worktree_path', 'TEXT');
      await ctx().addColumn('threads', 'session_id', 'TEXT');
      await ctx().addColumn('threads', 'cost', 'REAL NOT NULL', '0');
    },
  },

  {
    name: '024_projects_missing_columns',
    async up() {
      await ctx().addColumn('projects', 'path', 'TEXT');
      await ctx().addColumn('projects', 'user_id', 'TEXT NOT NULL', "''");
      await ctx().addColumn('projects', 'sort_order', 'INTEGER NOT NULL', '0');
      await ctx().addColumn('projects', 'color', 'TEXT');
      await ctx().addColumn('projects', 'follow_up_mode', 'TEXT NOT NULL', "'interrupt'");
      await ctx().addColumn('projects', 'default_provider', 'TEXT');
      await ctx().addColumn('projects', 'default_model', 'TEXT');
      await ctx().addColumn('projects', 'default_mode', 'TEXT');
      await ctx().addColumn('projects', 'default_permission_mode', 'TEXT');
      await ctx().addColumn('projects', 'urls', 'TEXT');
      await ctx().addColumn('projects', 'default_branch', 'TEXT');
      await ctx().addColumn('projects', 'system_prompt', 'TEXT');
      await ctx().addColumn('projects', 'launcher_url', 'TEXT');
    },
  },

  {
    name: '025_user_profiles_missing_columns',
    async up() {
      await ctx().addColumn('user_profiles', 'setup_completed', 'INTEGER NOT NULL', '0');
      await ctx().addColumn('user_profiles', 'default_editor', 'TEXT');
      await ctx().addColumn('user_profiles', 'use_internal_editor', 'INTEGER');
      await ctx().addColumn('user_profiles', 'terminal_shell', 'TEXT');
      await ctx().addColumn('user_profiles', 'tool_permissions', 'TEXT');
      await ctx().addColumn('user_profiles', 'theme', 'TEXT');
      await ctx().addColumn('user_profiles', 'assemblyai_api_key', 'TEXT');
    },
  },

  {
    name: '026_runner_invite_token',
    async up() {
      await ctx().addColumn('user_profiles', 'runner_invite_token', 'TEXT');
    },
  },

  {
    // Better Auth tables for SQLite.
    name: '027_better_auth_tables',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS "user" (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          email TEXT NOT NULL UNIQUE,
          email_verified INTEGER NOT NULL DEFAULT 0,
          image TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          username TEXT UNIQUE,
          role TEXT,
          banned INTEGER,
          ban_reason TEXT,
          ban_expires TEXT
        )
      `);

      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS session (
          id TEXT PRIMARY KEY,
          expires_at TEXT NOT NULL,
          token TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          ip_address TEXT,
          user_agent TEXT,
          user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE
        )
      `);

      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS account (
          id TEXT PRIMARY KEY,
          account_id TEXT NOT NULL,
          provider_id TEXT NOT NULL,
          user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
          access_token TEXT,
          refresh_token TEXT,
          id_token TEXT,
          access_token_expires_at TEXT,
          refresh_token_expires_at TEXT,
          scope TEXT,
          password TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);

      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS verification (
          id TEXT PRIMARY KEY,
          identifier TEXT NOT NULL,
          value TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          created_at TEXT,
          updated_at TEXT
        )
      `);

      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS organization (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          slug TEXT UNIQUE,
          logo TEXT,
          created_at TEXT NOT NULL,
          metadata TEXT
        )
      `);

      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS member (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
          role TEXT NOT NULL,
          created_at TEXT NOT NULL
        )
      `);

      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS invitation (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
          email TEXT NOT NULL,
          role TEXT,
          status TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          inviter_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE
        )
      `);
    },
  },

  {
    name: '028_threads_merged_at',
    async up() {
      await ctx().addColumn('threads', 'merged_at', 'TEXT');
    },
  },

  {
    name: '029_arcs',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS arcs (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          created_at TEXT NOT NULL
        )
      `);

      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_arcs_project_name
        ON arcs (project_id, user_id, name)
      `);

      await ctx().addColumn('threads', 'arc_id', 'TEXT');
      await ctx().addColumn('threads', 'purpose', 'TEXT NOT NULL', "'implement'");
    },
  },

  {
    name: '030_tool_call_parent',
    async up() {
      await ctx().addColumn('tool_calls', 'parent_tool_call_id', 'TEXT');
    },
  },
  {
    name: '031_backfill_runner_user_id',
    async up() {
      // Backfill null user_id on runners with the first admin user.
      // Also deduplicate: keep only the most recently registered runner per hostname.
      const c = ctx();

      // 1. Backfill user_id from first admin user
      await c.exec(sql`
        UPDATE runners SET user_id = (
          SELECT id FROM "user" WHERE role = 'admin' LIMIT 1
        )
        WHERE user_id IS NULL
      `);

      // 2. Deduplicate: delete all but the newest runner per hostname
      // Also clean up their project assignments first
      await c.exec(sql`
        DELETE FROM runner_project_assignments WHERE runner_id NOT IN (
          SELECT id FROM runners r1
          WHERE registered_at = (
            SELECT MAX(registered_at) FROM runners r2 WHERE r2.hostname = r1.hostname
          )
        )
      `);
      await c.exec(sql`
        DELETE FROM runners WHERE id NOT IN (
          SELECT id FROM runners r1
          WHERE registered_at = (
            SELECT MAX(registered_at) FROM runners r2 WHERE r2.hostname = r1.hostname
          )
        )
      `);
    },
  },
  {
    name: '032_provider_keys',
    async up() {
      await ctx().addColumn('user_profiles', 'provider_keys', 'TEXT');
    },
  },
  {
    name: '033_threads_context_recovery_reason',
    async up() {
      await ctx().addColumn('threads', 'context_recovery_reason', 'TEXT');
    },
  },
  {
    name: '034_threads_updated_at',
    async up() {
      await ctx().addColumn('threads', 'updated_at', 'TEXT NOT NULL', "''");
      // Backfill existing rows: use completed_at if available, otherwise created_at
      await ctx().exec(
        sql.raw(
          `UPDATE threads SET updated_at = COALESCE(completed_at, created_at) WHERE updated_at = ''`,
        ),
      );
    },
  },
  {
    name: '036_fix_betterauth_pg_columns',
    async up() {
      if (ctx().dialect !== 'pg') return;

      // Better Auth may have auto-created tables with camelCase column names
      // before our migration 027 ran (CREATE TABLE IF NOT EXISTS was then a no-op).
      // Rename camelCase → snake_case so Drizzle queries work.
      const renames: Array<{ table: string; from: string; to: string }> = [
        // "user" table
        { table: '"user"', from: '"emailVerified"', to: 'email_verified' },
        { table: '"user"', from: '"createdAt"', to: 'created_at' },
        { table: '"user"', from: '"updatedAt"', to: 'updated_at' },
        { table: '"user"', from: '"banReason"', to: 'ban_reason' },
        { table: '"user"', from: '"banExpires"', to: 'ban_expires' },
        // session table
        { table: 'session', from: '"expiresAt"', to: 'expires_at' },
        { table: 'session', from: '"createdAt"', to: 'created_at' },
        { table: 'session', from: '"updatedAt"', to: 'updated_at' },
        { table: 'session', from: '"ipAddress"', to: 'ip_address' },
        { table: 'session', from: '"userAgent"', to: 'user_agent' },
        { table: 'session', from: '"userId"', to: 'user_id' },
        // account table
        { table: 'account', from: '"accountId"', to: 'account_id' },
        { table: 'account', from: '"providerId"', to: 'provider_id' },
        { table: 'account', from: '"userId"', to: 'user_id' },
        { table: 'account', from: '"accessToken"', to: 'access_token' },
        { table: 'account', from: '"refreshToken"', to: 'refresh_token' },
        { table: 'account', from: '"idToken"', to: 'id_token' },
        {
          table: 'account',
          from: '"accessTokenExpiresAt"',
          to: 'access_token_expires_at',
        },
        {
          table: 'account',
          from: '"refreshTokenExpiresAt"',
          to: 'refresh_token_expires_at',
        },
        { table: 'account', from: '"createdAt"', to: 'created_at' },
        { table: 'account', from: '"updatedAt"', to: 'updated_at' },
        // verification table
        { table: 'verification', from: '"expiresAt"', to: 'expires_at' },
        { table: 'verification', from: '"createdAt"', to: 'created_at' },
        { table: 'verification', from: '"updatedAt"', to: 'updated_at' },
        // organization table
        { table: 'organization', from: '"createdAt"', to: 'created_at' },
        // member table
        { table: 'member', from: '"organizationId"', to: 'organization_id' },
        { table: 'member', from: '"userId"', to: 'user_id' },
        { table: 'member', from: '"createdAt"', to: 'created_at' },
        // invitation table
        {
          table: 'invitation',
          from: '"organizationId"',
          to: 'organization_id',
        },
        { table: 'invitation', from: '"expiresAt"', to: 'expires_at' },
        { table: 'invitation', from: '"inviterId"', to: 'inviter_id' },
      ];

      for (const { table, from, to } of renames) {
        try {
          await ctx().exec(sql.raw(`ALTER TABLE ${table} RENAME COLUMN ${from} TO ${to}`));
        } catch {
          // Column already has correct name — ignore
        }
      }
    },
  },

  {
    name: '035_backfill_worktree_branch',
    async up() {
      // Fix threads where mode='worktree' and worktree_path is set but branch is NULL.
      // The worktree folder name uses hyphens: <projectSlug>-<titleSlug>-<threadId6>
      // The git branch uses a slash:            <projectSlug>/<titleSlug>-<threadId6>
      // Derive the branch by extracting the folder name and replacing the first '-' with '/'.
      const dialect = ctx().dialect;
      if (dialect === 'sqlite') {
        await ctx().exec(
          sql.raw(`
            UPDATE threads
            SET branch = (
              SELECT
                SUBSTR(folder, 1, INSTR(folder, '-') - 1) || '/' || SUBSTR(folder, INSTR(folder, '-') + 1)
              FROM (
                SELECT SUBSTR(worktree_path, LENGTH(RTRIM(worktree_path, REPLACE(worktree_path, '/', ''))) + 1) AS folder
              )
            )
            WHERE mode = 'worktree'
              AND worktree_path IS NOT NULL
              AND worktree_path != ''
              AND (branch IS NULL OR branch = '')
          `),
        );
      } else {
        await ctx().exec(
          sql.raw(`
            UPDATE threads
            SET branch = REGEXP_REPLACE(
              SPLIT_PART(RTRIM(worktree_path, '/'), '/', -1),
              '-', '/', 1
            )
            WHERE mode = 'worktree'
              AND worktree_path IS NOT NULL
              AND worktree_path != ''
              AND (branch IS NULL OR branch = '')
          `),
        );
      }
    },
  },
  {
    name: '037_automations_source',
    async up() {
      await ctx().exec(
        sql.raw(`ALTER TABLE automations ADD COLUMN source TEXT NOT NULL DEFAULT 'ui'`),
      );
    },
  },
  {
    name: '038_projects_memory_enabled',
    async up() {
      await ctx().addColumn('projects', 'memory_enabled', 'INTEGER NOT NULL', '0');
    },
  },
  {
    name: '039_agent_templates',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS agent_templates (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          description TEXT,
          icon TEXT,
          color TEXT,
          model TEXT,
          system_prompt_mode TEXT NOT NULL DEFAULT 'prepend',
          system_prompt TEXT,
          disallowed_tools TEXT,
          mcp_servers TEXT,
          builtin_skills_disabled TEXT,
          custom_skill_paths TEXT,
          memory_override INTEGER,
          custom_memory_paths TEXT,
          agent_name TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await ctx().addColumn('threads', 'agent_template_id', 'TEXT');
    },
  },
  {
    name: '040_projects_default_agent_template',
    async up() {
      await ctx().addColumn('projects', 'default_agent_template_id', 'TEXT');
    },
  },
  {
    name: '041_agent_templates_shared_and_variables',
    async up() {
      await ctx().addColumn('agent_templates', 'shared', 'INTEGER NOT NULL', '0');
      await ctx().addColumn('agent_templates', 'variables', 'TEXT');
      await ctx().addColumn('threads', 'template_variables', 'TEXT');
    },
  },
  {
    name: '042_designs',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS designs (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          type TEXT NOT NULL,
          fidelity TEXT,
          speaker_notes INTEGER NOT NULL DEFAULT 0,
          folder_path TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);

      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_designs_project_user
        ON designs (project_id, user_id)
      `);
    },
  },
  {
    name: '043_permission_rules',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS permission_rules (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          project_path TEXT NOT NULL,
          tool_name TEXT NOT NULL,
          pattern TEXT,
          decision TEXT NOT NULL,
          created_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_permission_rules_lookup
        ON permission_rules (user_id, project_path, tool_name)
      `);
    },
  },
  {
    name: '044_threads_design_id',
    async up() {
      await ctx().addColumn('threads', 'design_id', 'TEXT');
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_threads_design_id
        ON threads (design_id)
      `);
    },
  },
  {
    name: '045_drop_arcs',
    async up() {
      await ctx().exec(sql`DROP INDEX IF EXISTS idx_arcs_project_name`);
      await ctx().exec(sql`DROP TABLE IF EXISTS arcs`);
      try {
        await ctx().exec(sql`ALTER TABLE threads DROP COLUMN arc_id`);
      } catch {
        // ignore — column may not exist
      }
      try {
        await ctx().exec(sql`ALTER TABLE threads DROP COLUMN purpose`);
      } catch {
        // ignore — column may not exist
      }
    },
  },
  {
    // Avoid full scans when joining tool_calls to messages (e.g. follow-up
    // sendMessage calls findLastUnansweredInteractiveToolCall which would
    // otherwise time out on threads with many tool_calls).
    name: '046_idx_tool_calls_message_id',
    async up() {
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_tool_calls_message_id
        ON tool_calls (message_id)
      `);
    },
  },
  {
    name: '047_projects_closed',
    async up() {
      await ctx().addColumn('projects', 'closed', 'INTEGER NOT NULL', '0');
    },
  },
  {
    // Scheduler state: tracks which threads have been
    // claimed for dispatch, attempt counts for retry/backoff, last
    // event timestamp for stall detection, and aggregated token usage.
    name: '048_scheduler_runs',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS scheduler_runs (
          thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
          pipeline_run_id TEXT,
          attempt INTEGER NOT NULL DEFAULT 0,
          next_retry_at_ms INTEGER,
          last_event_at_ms INTEGER NOT NULL,
          last_error TEXT,
          claimed_at_ms INTEGER NOT NULL,
          user_id TEXT NOT NULL,
          tokens_total INTEGER NOT NULL DEFAULT 0,
          updated_at_ms INTEGER NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_scheduler_runs_user
        ON scheduler_runs (user_id)
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_scheduler_runs_retry
        ON scheduler_runs (next_retry_at_ms)
      `);
    },
  },
  {
    name: '049_thread_dependencies',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS thread_dependencies (
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          blocked_by TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          PRIMARY KEY (thread_id, blocked_by)
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_thread_dependencies_blocked_by
        ON thread_dependencies (blocked_by)
      `);
    },
  },
  {
    // Marks threads whose Claude SDK session was started with
    // `enableFileCheckpointing: true`. Old threads default to 0 — the UI uses
    // this to gray out "Rewind code" / "Fork + rewind" since those threads
    // have no per-message file snapshots to restore.
    name: '050_threads_file_checkpointing_enabled',
    async up() {
      await ctx().addColumn('threads', 'file_checkpointing_enabled', 'INTEGER NOT NULL', '0');
    },
  },
  {
    // Per-thread opt-in flag. When 1, the standalone scheduler may claim
    // and dispatch this thread. When 0 (default), threads remain manual —
    // the scheduler ignores them in `listEligibleCandidates`.
    name: '051_threads_scheduler_managed',
    async up() {
      await ctx().addColumn('threads', 'scheduler_managed', 'INTEGER NOT NULL', '0');
    },
  },
  {
    // Security H5: bound runner-invite-token lifetime + single-use semantics.
    // Without an expiry, a leaked invite token grants permanent runner-
    // registration ability under the victim's account. We add two ISO-timestamp
    // columns the validator checks on every use:
    //  - runner_invite_token_expires_at — past => expired
    //  - runner_invite_token_used_at    — non-null => already consumed
    // Missing/null `expires_at` means "no expiry recorded" (legacy tokens)
    // and is treated as expired so they must be rotated.
    name: '052_runner_invite_token_expires_at',
    async up() {
      await ctx().addColumn('user_profiles', 'runner_invite_token_expires_at', 'TEXT');
      await ctx().addColumn('user_profiles', 'runner_invite_token_used_at', 'TEXT');
    },
  },
  {
    // Scratch threads: lightweight, projectless threads. `project_id` is
    // already nullable at the SQL level (see migration 006_threads) so we
    // only need the new `is_scratch` boolean column. Existing rows default
    // to 0 (not scratch).
    name: '053_threads_is_scratch',
    async up() {
      await ctx().addColumn('threads', 'is_scratch', 'INTEGER NOT NULL', '0');
    },
  },
  {
    // Capture the effort/reasoning level the user picked at send-time so the
    // message bubble can show it as a chip alongside model + permission mode.
    name: '054_messages_effort',
    async up() {
      await ctx().addColumn('messages', 'effort', 'TEXT');
    },
  },
  {
    // Per-project default for Claude fast mode (speed). New threads in the
    // project inherit it; resolved at agent-start and forwarded to the SDK
    // via the inline `settings.fastMode` option.
    name: '055_projects_fast_mode',
    async up() {
      await ctx().addColumn('projects', 'fast_mode', 'INTEGER NOT NULL', '0');
    },
  },
  {
    // The 'ask' follow-up mode was removed (scratch / quick-chat threads cover
    // that workflow). Normalize any project still set to 'ask' to the app
    // default 'queue' so the value stays in the supported enum.
    name: '056_projects_drop_ask_follow_up',
    async up() {
      await ctx().exec(
        sql`UPDATE projects SET follow_up_mode = 'queue' WHERE follow_up_mode = 'ask'`,
      );
    },
  },
  {
    // Agent watchers (deferred-wake "snooze"): a durable scheduled wake an
    // agent registers via the funny_watch tool. `next_wake_at`/`deadline` are
    // epoch-ms so the due-time scanner can compare with `<=`. The
    // (status, next_wake_at) index serves listDue(); (thread_id, key) serves
    // the idempotent createOrReschedule lookup.
    name: '057_watchers',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS watchers (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          key TEXT NOT NULL,
          label TEXT NOT NULL,
          next_wake_at INTEGER NOT NULL,
          last_delay_ms INTEGER NOT NULL DEFAULT 0,
          wake_count INTEGER NOT NULL DEFAULT 0,
          max_wakes INTEGER NOT NULL DEFAULT 20,
          deadline INTEGER,
          status TEXT NOT NULL DEFAULT 'pending',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_watchers_due
        ON watchers (status, next_wake_at)
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_watchers_thread_key
        ON watchers (thread_id, key)
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_watchers_user
        ON watchers (user_id)
      `);
    },
  },
  {
    // Per-user persisted selection of which built-in ACP providers are active in
    // the model picker (provider-toggle persistence). JSON array of enabled ids;
    // NULL = no override (all built-ins active — the FUNNY_PROVIDERS default).
    // The runner reads this on startup and reconciles its in-memory registry so
    // a user's toggles survive a runner restart.
    name: '058_user_profiles_active_builtin_providers',
    async up() {
      await ctx().addColumn('user_profiles', 'active_builtin_providers', 'TEXT');
    },
  },
  {
    // Agent jobs: funny-owned detached background processes (funny_run_command).
    // The process is reparented to init; status is re-derived from the
    // exitfile + pid liveness, so nothing here depends on a process handle.
    name: '059_jobs',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS jobs (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          command TEXT NOT NULL,
          cwd TEXT,
          label TEXT,
          pid INTEGER,
          log_path TEXT NOT NULL,
          exit_path TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'running',
          exit_code INTEGER,
          started_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs (status)`);
      await ctx().exec(sql`CREATE INDEX IF NOT EXISTS idx_jobs_thread ON jobs (thread_id)`);
      await ctx().exec(sql`CREATE INDEX IF NOT EXISTS idx_jobs_user ON jobs (user_id)`);
    },
  },

  {
    // Better Auth's username() plugin writes a `displayUsername` field on the
    // user model (the original-case username; `username` itself is normalized
    // to lowercase). Migration 027 created the "user" table without this
    // column, so seeding the default admin failed on a fresh database with
    // `The field "displayUsername" does not exist in the "user" Drizzle schema`.
    name: '060_user_display_username',
    async up() {
      // "user" is a reserved word in Postgres — must stay quoted.
      await ctx().addColumn('"user"', 'display_username', 'TEXT');
    },
  },

  {
    // Better Auth treats `emailVerified` and `banned` as booleans. Migration
    // 027 created them as INTEGER (SQLite-friendly), but Postgres is strictly
    // typed and rejects the boolean values Better Auth inserts ("column banned
    // is of type integer but expression is of type boolean"), which broke the
    // default-admin seed on a fresh Postgres database. Convert the columns to
    // boolean on Postgres only; SQLite stores booleans as 0/1 transparently.
    name: '061_user_boolean_flags_pg',
    async up() {
      if (ctx().dialect !== 'pg') return;
      await ctx().exec(sql.raw('ALTER TABLE "user" ALTER COLUMN email_verified DROP DEFAULT'));
      await ctx().exec(
        sql.raw(
          'ALTER TABLE "user" ALTER COLUMN email_verified TYPE boolean USING (email_verified <> 0)',
        ),
      );
      await ctx().exec(sql.raw('ALTER TABLE "user" ALTER COLUMN email_verified SET DEFAULT false'));
      await ctx().exec(
        sql.raw('ALTER TABLE "user" ALTER COLUMN banned TYPE boolean USING (banned <> 0)'),
      );
    },
  },

  {
    // Epoch-ms columns were created as INTEGER (int4, max ~2.1e9) but store
    // millisecond timestamps (~1.7e12), so every insert/compare on Postgres
    // failed with `value "…" is out of range for type integer` — breaking the
    // watcher scanner and the scheduler run state. Widen them to bigint on
    // Postgres only; SQLite's INTEGER is already 8 bytes.
    name: '062_epoch_ms_bigint_pg',
    async up() {
      if (ctx().dialect !== 'pg') return;
      const widen: Array<[string, string]> = [
        ['watchers', 'next_wake_at'],
        ['watchers', 'deadline'],
        ['scheduler_runs', 'next_retry_at_ms'],
        ['scheduler_runs', 'last_event_at_ms'],
        ['scheduler_runs', 'claimed_at_ms'],
        ['scheduler_runs', 'updated_at_ms'],
      ];
      for (const [table, column] of widen) {
        await ctx().exec(sql.raw(`ALTER TABLE ${table} ALTER COLUMN ${column} TYPE bigint`));
      }
    },
  },
  {
    // Device-link runner enrollment (OAuth-device-flow shaped). A runner with
    // no credentials starts an enrollment, shows a short user_code to the
    // operator, and polls (keyed by poll_token_hash) until a logged-in user
    // approves it — at which point runner_id + runner_token are filled in and
    // delivered once (status pending → approved → consumed). Rows self-expire
    // via expires_at; the service sweeps them lazily.
    name: '063_runner_enrollments',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS runner_enrollments (
          id TEXT PRIMARY KEY,
          user_code TEXT NOT NULL UNIQUE,
          poll_token_hash TEXT NOT NULL UNIQUE,
          status TEXT NOT NULL DEFAULT 'pending',
          hostname TEXT NOT NULL,
          os TEXT NOT NULL DEFAULT 'unknown',
          ip TEXT,
          runner_id TEXT,
          runner_token TEXT,
          approver_user_id TEXT,
          failed_attempts INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_runner_enrollments_expires
        ON runner_enrollments (expires_at)
      `);
    },
  },

  {
    // Per-thread share grants (thread-sharing). Identity-gated read+comment
    // access; PK (thread_id, shared_with_user_id) makes a re-share idempotent.
    // The index backs "shared with me" lookups by the invited user.
    name: '064_thread_shares',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS thread_shares (
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          shared_with_user_id TEXT NOT NULL,
          shared_by_user_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (thread_id, shared_with_user_id)
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_thread_shares_user
        ON thread_shares (shared_with_user_id)
      `);
    },
  },

  {
    // Share permission level: 'view' (read + comment + presence) or 'steer'
    // (view + git read-only + follow-ups). Default 'view' keeps every existing
    // grant at today's behavior. See change `thread-sharing-steer`.
    name: '065_thread_shares_level',
    async up() {
      await ctx().addColumn('thread_shares', 'level', 'TEXT NOT NULL', "'view'");
    },
  },
  {
    name: '066_runner_public_media_url',
    async up() {
      // Transport C: browser-reachable base URL for direct media streaming.
      await ctx().addColumn('runners', 'public_media_url', 'TEXT');
    },
  },
  {
    // unified-rbac-grants, Phase 1. Owning org for org→project role
    // inheritance; NULL = personal. Backfilled from `team_projects` in a later
    // phase, after which `team_projects` is retired. No behavior change yet.
    name: '067_projects_organization_id',
    async up() {
      await ctx().addColumn('projects', 'organization_id', 'TEXT');
    },
  },
  {
    // unified-rbac-grants, Phase 1. Single source of truth for resource access
    // grants (org/project/thread). Composite PK makes a re-grant idempotent.
    // Created empty — no reads/writes wired until later phases.
    name: '068_resource_grants',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS resource_grants (
          subject_id TEXT NOT NULL,
          resource_type TEXT NOT NULL,
          resource_id TEXT NOT NULL,
          role TEXT NOT NULL,
          granted_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (subject_id, resource_type, resource_id)
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_resource_grants_resource
        ON resource_grants (resource_type, resource_id)
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_resource_grants_subject
        ON resource_grants (subject_id, resource_type)
      `);
    },
  },
  {
    // unified-rbac-grants, Phase 1. Per-collaborator project config (local
    // working path), split out from authorization. Membership/role moves to
    // `resource_grants`; this table only answers "where is the user's copy?".
    name: '069_project_member_config',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS project_member_config (
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          local_path TEXT,
          joined_at TEXT NOT NULL,
          PRIMARY KEY (project_id, user_id)
        )
      `);
    },
  },
  {
    // unified-rbac-grants, Phase 6. Backfill the unified table from the legacy
    // membership tables, and denormalize the org→project edge. Idempotent via
    // `ON CONFLICT DO NOTHING` (composite PK) — safe to re-run and safe alongside
    // the Phase 4 dual-write (existing rows are kept). Org membership stays
    // canonical in Better Auth `member` (design D1), so it is NOT copied here.
    //
    // Role mapping (legacy → canonical lattice):
    //   project_members.role: admin→admin, owner→owner, viewer→viewer, else→contributor
    //   thread_shares.level:  steer→contributor, else (view)→viewer
    name: '070_backfill_resource_grants',
    async up() {
      await backfillResourceGrants((q) => ctx().exec(q));
    },
  },
  {
    // SDK-reported slash commands captured at session init (JSON string[]),
    // persisted so the slash-command autocomplete survives a reload before the
    // next agent run. Mirrors `init_tools` / `init_cwd`.
    name: '071_threads_init_slash_commands',
    async up() {
      await ctx().addColumn('threads', 'init_slash_commands', 'TEXT');
    },
  },
  {
    // User-scoped agent execution profiles. Today this stores Claude config
    // directory overrides and project bindings; the thread snapshot columns
    // preserve which profile was used after a binding changes or is deleted.
    name: '072_agent_execution_profiles',
    async up() {
      await ctx().addColumn('threads', 'agent_profile_id', 'TEXT');
      await ctx().addColumn('threads', 'agent_profile_name', 'TEXT');
      await ctx().addColumn('threads', 'agent_profile_provider', 'TEXT');
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS agent_execution_profiles (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          provider TEXT NOT NULL,
          config TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_agent_execution_profiles_user
        ON agent_execution_profiles (user_id)
      `);
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS project_agent_profile_bindings (
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          profile_id TEXT NOT NULL REFERENCES agent_execution_profiles(id) ON DELETE CASCADE,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (project_id, user_id)
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_project_agent_profile_bindings_profile
        ON project_agent_profile_bindings (profile_id)
      `);
    },
  },
  {
    // Durable, client-safe metadata for a provider-native permission request.
    // The resolver itself stays in the runner process and cannot be restored.
    name: '073_pending_permission_requests',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS pending_permission_requests (
          request_id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          run_id TEXT NOT NULL,
          transport TEXT NOT NULL,
          tool_call_id TEXT NOT NULL,
          tool_name TEXT NOT NULL,
          tool_input TEXT,
          can_always_allow INTEGER NOT NULL DEFAULT 0,
          can_deny INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'active',
          resolved_decision TEXT,
          created_at TEXT NOT NULL,
          resolved_at TEXT,
          expired_at TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_pending_permission_requests_active_thread
        ON pending_permission_requests (thread_id, status)
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_pending_permission_requests_run
        ON pending_permission_requests (thread_id, run_id, status)
      `);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS pending_permission_requests_one_active_per_run
        ON pending_permission_requests (thread_id, run_id)
        WHERE status = 'active'
      `);
    },
  },
  {
    name: '074_projects_default_effort',
    async up() {
      await ctx().addColumn('projects', 'default_effort', 'TEXT');
    },
  },
  {
    name: '075_runner_operation_idempotency',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS runner_operation_idempotency (
          runner_id TEXT NOT NULL,
          operation_kind TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          request_fingerprint TEXT NOT NULL,
          status TEXT NOT NULL,
          outcome_json TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          PRIMARY KEY (runner_id, operation_kind, idempotency_key)
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_runner_operation_idempotency_expiry
        ON runner_operation_idempotency (expires_at)
      `);
    },
  },
  {
    name: '076_runner_event_receipts',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS runner_event_receipts (
          runner_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          execution_id TEXT NOT NULL,
          highest_contiguous_sequence TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (runner_id, execution_id)
        )
      `);
    },
  },
  {
    name: '077_push_subscriptions',
    up: async () => {
      await ctx().exec(sql`CREATE TABLE IF NOT EXISTS push_subscriptions (
        endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL,
        p256dh TEXT NOT NULL, auth TEXT NOT NULL
      )`);
      await ctx().exec(
        sql`CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON push_subscriptions(user_id)`,
      );
    },
  },
  {
    name: '078_thread_sessions',
    async up() {
      await migrateThreadSessions(ctx().exec);
    },
  },
  {
    name: '079_project_runner_binding',
    async up() {
      await ctx().addColumn('runners', 'role', 'TEXT NOT NULL', "'general'");
      await ctx().addColumn('user_profiles', 'general_runner_id', 'TEXT');
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS project_runner_settings (
          project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
          dedicated_runner_id TEXT,
          github_token TEXT,
          updated_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS project_runner_grants (
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          runner_id TEXT NOT NULL REFERENCES runners(id) ON DELETE CASCADE,
          granted_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (project_id, runner_id)
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_project_runner_grants_runner
        ON project_runner_grants (runner_id)
      `);
    },
  },
  {
    // automation-execution: automations are run by the server again after
    // months of not running at all. Disable every one that was enabled so none
    // starts launching agents until its owner deliberately turns it back on.
    name: '080_disable_automations_for_relaunch',
    async up() {
      const now = new Date().toISOString();
      await ctx().exec(
        sql`UPDATE automations SET enabled = 0, updated_at = ${now} WHERE enabled = 1`,
      );
    },
  },
  {
    // Columns no code has read for a long time (memory feature, old automation
    // link, per-user GitHub token / AssemblyAI key superseded elsewhere). Drop
    // them — including any secrets still sitting in them.
    name: '081_drop_retired_columns',
    async up() {
      await ctx().dropColumn('agent_templates', 'memory_override');
      await ctx().dropColumn('agent_templates', 'custom_memory_paths');
      await ctx().dropColumn('projects', 'memory_enabled');
      await ctx().dropColumn('threads', 'automation_id');
      await ctx().dropColumn('user_profiles', 'github_token');
      await ctx().dropColumn('user_profiles', 'assemblyai_api_key');
    },
  },
  {
    name: '082_better_auth_plugin_fields',
    async up() {
      await ctx().addColumn('session', 'impersonated_by', 'TEXT');
      await ctx().addColumn('session', 'active_organization_id', 'TEXT');
      // Existing invitations predate this field; record the migration time.
      await ctx().addColumn(
        'invitation',
        'created_at',
        'TEXT NOT NULL',
        `'${new Date().toISOString()}'`,
      );
    },
  },
  {
    // thread-sandboxes: a runner with role 'sandbox' is bound to one thread.
    name: '083_sandbox_runner_thread',
    async up() {
      await ctx().addColumn('runners', 'thread_id', 'TEXT');
    },
  },
  {
    // thread-sandboxes: single-use tokens for zero-touch sandbox runner enrollment.
    name: '084_runner_provision_tokens',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS runner_provision_tokens (
          id TEXT PRIMARY KEY,
          token_hash TEXT NOT NULL UNIQUE,
          user_id TEXT NOT NULL,
          project_id TEXT,
          thread_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          used_at TEXT,
          runner_id TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_runner_provision_tokens_expires
        ON runner_provision_tokens (expires_at)
      `);
    },
  },
  {
    // thread-sandboxes: encrypted credentials for sandbox providers.
    name: '085_infra_connections',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS infra_connections (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          label TEXT NOT NULL,
          config_json TEXT NOT NULL DEFAULT '{}',
          credential_enc TEXT NOT NULL,
          account_label TEXT,
          created_at TEXT NOT NULL,
          last_validated_at TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_infra_connections_user ON infra_connections (user_id)
      `);
    },
  },
  {
    // thread-sandboxes: the sandbox each sandbox thread runs in.
    name: '086_thread_sandboxes',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS thread_sandboxes (
          thread_id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          connection_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          sandbox_id TEXT,
          runner_id TEXT,
          size_id TEXT NOT NULL,
          state TEXT NOT NULL,
          error TEXT,
          generation INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
    },
  },
  {
    // thread-sandboxes: remember the cloned repository so the next sandbox of the
    // project can be created while the project's own runner is offline.
    name: '087_thread_sandboxes_repo_url',
    async up() {
      await ctx().addColumn('thread_sandboxes', 'repo_url', 'TEXT');
    },
  },
  {
    // thread-sandboxes: per-sandbox token for the server's LLM credential proxy.
    name: '088_thread_sandboxes_llm_token',
    async up() {
      await ctx().addColumn('thread_sandboxes', 'llm_token_hash', 'TEXT');
      await ctx().exec(
        sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_thread_sandboxes_llm_token ON thread_sandboxes(llm_token_hash)`,
      );
    },
  },
  {
    // Every foreign key below had no index, so its lookups (automation run by
    // thread, org membership by user, comments/stage history by thread, …)
    // scanned the table, and each ON DELETE CASCADE from threads, projects,
    // users and organizations scanned every child table. The threads lookups
    // by session_id / external_request_id also run on the runner data channel's
    // ownership checks. Found by checking PRAGMA foreign_key_list against
    // PRAGMA index_list on a fully migrated database.
    name: '089_index_foreign_keys_and_thread_lookups',
    async up() {
      const indexes: Array<[name: string, table: string, column: string]> = [
        ['idx_automation_runs_thread', 'automation_runs', 'thread_id'],
        ['idx_automation_runs_automation', 'automation_runs', 'automation_id'],
        ['idx_automations_project', 'automations', 'project_id'],
        ['idx_thread_comments_thread', 'thread_comments', 'thread_id'],
        ['idx_stage_history_thread', 'stage_history', 'thread_id'],
        ['idx_startup_commands_project', 'startup_commands', 'project_id'],
        ['idx_pipelines_project', 'pipelines', 'project_id'],
        ['idx_project_hooks_project', 'project_hooks', 'project_id'],
        ['idx_session_user', 'session', 'user_id'],
        ['idx_account_user', 'account', 'user_id'],
        ['idx_member_user', 'member', 'user_id'],
        ['idx_member_organization', 'member', 'organization_id'],
        ['idx_invitation_inviter', 'invitation', 'inviter_id'],
        ['idx_invitation_organization', 'invitation', 'organization_id'],
        ['idx_threads_session', 'threads', 'session_id'],
        ['idx_threads_external_request', 'threads', 'external_request_id'],
      ];
      for (const [name, table, column] of indexes) {
        await ctx().exec(sql.raw(`CREATE INDEX IF NOT EXISTS ${name} ON ${table} (${column})`));
      }
    },
  },
  {
    // project-sandboxes: each user's sandbox (connection, size, default) per project.
    name: '090_project_sandbox_settings',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS project_sandbox_settings (
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          connection_id TEXT NOT NULL,
          size_id TEXT NOT NULL,
          enabled_by_default INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (project_id, user_id)
        )
      `);
      // Removing a connection deletes its rows by connection id.
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_project_sandbox_settings_connection
        ON project_sandbox_settings (connection_id)
      `);
    },
  },
  {
    // thread-sandboxes: how the sandbox runner reaches the server (null = direct).
    name: '091_thread_sandboxes_runner_link',
    async up() {
      await ctx().addColumn('thread_sandboxes', 'runner_link', 'TEXT');
    },
  },
  {
    // Routing-policy version: bumped on every runner-scope change and checked
    // before routing caches are used, so revocations reach every instance.
    name: '092_runner_policy_version',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS runner_policy_version (
          id INTEGER PRIMARY KEY,
          version INTEGER NOT NULL
        )
      `);
      await ctx().exec(sql`
        INSERT INTO runner_policy_version (id, version) VALUES (1, 0)
        ON CONFLICT (id) DO NOTHING
      `);
    },
  },
  {
    // Per-project switch for redirecting Claude's raw check commands (`npx
    // vitest`, `tsc`, …) to the funny_run_checks tool. On unless turned off.
    name: '093_projects_redirect_checks',
    async up() {
      await ctx().addColumn('projects', 'redirect_checks', 'INTEGER NOT NULL', '1');
    },
  },
  {
    // public-rest-api-v1: personal API tokens for /api/v1 (hash only).
    name: '094_personal_access_tokens',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS personal_access_tokens (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          prefix TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          last_used_at TEXT,
          revoked_at TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_personal_access_tokens_user
        ON personal_access_tokens (user_id)
      `);
    },
  },
  {
    // project-runtime-settings: the per-(project, user) sandbox row becomes the
    // per-user thread runtime. Add `mode` and backfill it from the old
    // `enabled_by_default` flag (sandbox) or the project's default_mode, then
    // drop the flag. No row still means `local` at the service layer.
    name: '095_project_runtime_mode',
    async up() {
      await ctx().addColumn('project_sandbox_settings', 'mode', 'TEXT NOT NULL', "'local'");
      await ctx().exec(sql`
        UPDATE project_sandbox_settings
        SET mode = CASE
          WHEN enabled_by_default = 1 THEN 'sandbox'
          ELSE COALESCE(
            (SELECT default_mode FROM projects WHERE projects.id = project_sandbox_settings.project_id),
            'local'
          )
        END
      `);
      await ctx().dropColumn('project_sandbox_settings', 'enabled_by_default');
    },
  },
  {
    // project-runtime-settings (phase 2a): the composer now reads each user's
    // runtime row, which defaults to `local` when absent. To keep existing
    // owners who had a `worktree` project default from silently dropping to
    // local, seed a runtime row for the OWNER of every project whose
    // default_mode is 'worktree' and who has no row yet. Members still get no
    // row (= local); this is a one-time migration seed, not a read-time one.
    name: '096_seed_owner_worktree_runtime',
    async up() {
      const now = new Date().toISOString();
      await ctx().exec(sql`
        INSERT INTO project_sandbox_settings (project_id, user_id, connection_id, size_id, mode, updated_at)
        SELECT p.id, p.user_id, '', '', 'worktree', ${now}
        FROM projects p
        WHERE p.default_mode = 'worktree'
          AND NOT EXISTS (
            SELECT 1 FROM project_sandbox_settings s
            WHERE s.project_id = p.id AND s.user_id = p.user_id
          )
      `);
    },
  },
  {
    // issue-factory: per-(project, user) factory settings and one run per issue.
    name: '097_issue_factory',
    // fallow-ignore-next-line code-duplication
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_settings (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 0,
          label TEXT NOT NULL DEFAULT 'ready-for-agent',
          flow_name TEXT NOT NULL DEFAULT 'issue-to-merge',
          max_concurrent INTEGER NOT NULL DEFAULT 2,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS factory_settings_project_user
        ON factory_settings (project_id, user_id)
      `);
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_runs (
          id TEXT PRIMARY KEY,
          factory_id TEXT NOT NULL REFERENCES factory_settings(id) ON DELETE CASCADE,
          issue_number INTEGER NOT NULL,
          pr_url TEXT,
          state TEXT NOT NULL DEFAULT 'queued',
          current_step TEXT,
          thread_ids TEXT,
          started_at TEXT NOT NULL,
          completed_at TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_factory_runs_factory
        ON factory_runs (factory_id)
      `);
    },
  },
  {
    // issue-factory: one run in flight per issue, enforced by the database (the
    // watcher's check alone assumed a single server), and the marker of an agent
    // thread being started, which a resumed run adopts instead of starting another.
    name: '098_factory_runs_one_active_per_issue',
    async up() {
      await ctx().addColumn('factory_runs', 'launch_started_at', 'TEXT');
      // Keep the newest in-flight run of an issue; stop older duplicates.
      await ctx().exec(sql`
        UPDATE factory_runs SET state = 'stopped', completed_at = started_at
        WHERE state NOT IN ('merged', 'failed', 'stopped')
          AND EXISTS (
            SELECT 1 FROM factory_runs newer
            WHERE newer.factory_id = factory_runs.factory_id
              AND newer.issue_number = factory_runs.issue_number
              AND newer.state NOT IN ('merged', 'failed', 'stopped')
              AND (newer.started_at > factory_runs.started_at
                OR (newer.started_at = factory_runs.started_at AND newer.id > factory_runs.id))
          )
      `);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS factory_runs_one_active_per_issue
        ON factory_runs (factory_id, issue_number)
        WHERE state NOT IN ('merged', 'failed', 'stopped')
      `);
    },
  },
  {
    // issue-factory: why a factory cannot make progress, shown in its settings.
    name: '099_factory_settings_blocked_reason',
    async up() {
      await ctx().addColumn('factory_settings', 'blocked_reason', 'TEXT');
    },
  },
  {
    // factory-manual-queue: a factory's mode (manual / automatic), and the queue
    // of issues sent to it. Factories from before this change admitted their
    // label, so they become automatic; a new one starts manual (the default).
    name: '100_factory_manual_queue',
    async up() {
      await ctx().addColumn('factory_settings', 'mode', 'TEXT NOT NULL', "'manual'");
      await ctx().exec(sql`UPDATE factory_settings SET mode = 'automatic'`);
      await ctx().addColumn('factory_runs', 'source', 'TEXT NOT NULL', "'label'");
      await ctx().addColumn('factory_runs', 'flow_name', 'TEXT');
      await ctx().addColumn('factory_runs', 'queue_order', 'INTEGER');
      await ctx().addColumn('factory_runs', 'wait_reason', 'TEXT');
      await ctx().addColumn('factory_runs', 'admitted_at', 'TEXT');
    },
  },
  {
    // A factory thread shows its run (issue #343): the flow's step chain and why
    // the run failed, which before were only in the server log.
    name: '101_factory_runs_steps_and_failure',
    async up() {
      await ctx().addColumn('factory_runs', 'flow_steps', 'TEXT');
      await ctx().addColumn('factory_runs', 'failure_reason', 'TEXT');
    },
  },
  {
    // Integration metrics per run (CI looks, red verdicts, conflicts, agent fixes):
    // a JSON object of counters, so new counters need no migration.
    name: '102_factory_runs_metrics',
    async up() {
      await ctx().addColumn('factory_runs', 'metrics', 'TEXT');
    },
  },
  {
    // workflow-dag-engine: the engine's journal (one row per node execution,
    // replayed when a run resumes; deleted with its factory run) and
    // concurrency-group leases and waiters
    // shared across server instances. Epoch-ms columns are BIGINT on Postgres.
    name: '103_workflow_journal_and_leases',
    async up() {
      const epoch = sql.raw(ctx().dialect === 'pg' ? 'BIGINT' : 'INTEGER');
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS workflow_node_executions (
          run_id TEXT NOT NULL REFERENCES factory_runs(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          visit TEXT NOT NULL,
          attempt INTEGER NOT NULL,
          status TEXT NOT NULL,
          output TEXT,
          error TEXT,
          data TEXT,
          started_at ${epoch} NOT NULL,
          finished_at ${epoch},
          PRIMARY KEY (run_id, node_id, visit, attempt)
        )
      `);
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS workflow_concurrency_leases (
          group_key TEXT NOT NULL,
          holder TEXT NOT NULL,
          expires_at ${epoch} NOT NULL,
          acquired_at ${epoch} NOT NULL,
          PRIMARY KEY (group_key, holder)
        )
      `);
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS workflow_concurrency_waiters (
          group_key TEXT NOT NULL,
          holder TEXT NOT NULL,
          slot_limit INTEGER NOT NULL,
          priority INTEGER NOT NULL DEFAULT 0,
          requested_at ${epoch} NOT NULL,
          expires_at ${epoch} NOT NULL,
          batch_max INTEGER,
          batch_wait_ms INTEGER,
          input TEXT,
          leader TEXT,
          outcome TEXT,
          PRIMARY KEY (group_key, holder)
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_workflow_waiters_order
        ON workflow_concurrency_waiters (group_key, priority, requested_at)
      `);
    },
  },
  {
    // Project secrets (openspec project-secrets). `user_id` is '' for shared
    // rows so the unique index also covers them.
    name: '104_project_secrets',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS project_secrets (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          scope TEXT NOT NULL,
          user_id TEXT NOT NULL DEFAULT '',
          name TEXT NOT NULL,
          ciphertext TEXT NOT NULL,
          allow_in_sandbox INTEGER NOT NULL DEFAULT 0,
          updated_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS project_secrets_scope_name
        ON project_secrets (project_id, scope, user_id, name)
      `);
    },
  },
  {
    // track-background-activities: user-started background operations (clone,
    // worktree setup, git workflow) and their outcome. No foreign keys: a row
    // outlives its thread and project.
    name: '105_activities',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS activities (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          runner_id TEXT,
          kind TEXT NOT NULL,
          project_id TEXT,
          thread_id TEXT,
          title TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'running',
          step TEXT,
          error TEXT,
          input TEXT NOT NULL DEFAULT '{}',
          result_ref TEXT,
          started_at TEXT NOT NULL,
          ended_at TEXT,
          updated_at TEXT NOT NULL
        )
      `);
      await ctx().exec(
        sql`CREATE INDEX IF NOT EXISTS idx_activities_user_started ON activities (user_id, started_at)`,
      );
      await ctx().exec(
        sql`CREATE INDEX IF NOT EXISTS idx_activities_runner_status ON activities (runner_id, status)`,
      );
    },
  },
  {
    name: '106_factory_runs_regression_proof',
    async up() {
      await ctx().addColumn('factory_runs', 'regression_proof', 'TEXT');
    },
  },
  {
    // track-funny-actions (design D4): who started an activity and what it
    // changed. Existing rows read as user-started with no effects.
    name: '107_activities_origin_effects',
    async up() {
      await ctx().addColumn('activities', 'origin', 'TEXT NOT NULL', "'user'");
      await ctx().addColumn('activities', 'effects', 'TEXT');
    },
  },
  {
    // A run that ended with no change (`no_change`) is over: it must not hold
    // its issue in the one-active-run index, or the issue could not be sent again.
    name: '108_factory_runs_no_change_ends_a_run',
    async up() {
      await ctx().exec(sql`DROP INDEX IF EXISTS factory_runs_one_active_per_issue`);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS factory_runs_one_active_per_issue
        ON factory_runs (factory_id, issue_number)
        WHERE state NOT IN ('merged', 'no_change', 'failed', 'stopped')
      `);
    },
  },
  {
    // Change factory-agent-roles, phase 1: the review verdicts and risk class of
    // a run, and the factory's merge policy and stage limits. The new run
    // states (`reviewing`, `merging`) need no column: `state` is free text.
    name: '109_factory_review_and_merge_policy',
    async up() {
      await ctx().addColumn('factory_runs', 'review_verdicts', 'TEXT');
      await ctx().addColumn('factory_runs', 'risk', 'TEXT');
      await ctx().addColumn('factory_settings', 'auto_merge', 'TEXT NOT NULL', "'low_risk'");
      await ctx().addColumn('factory_settings', 'sensitive_paths', 'TEXT');
      await ctx().addColumn('factory_settings', 'stage_limits', 'TEXT');
    },
  },
  {
    // Change factory-agent-roles, phase 2: what triage decided about a run's
    // issue (its contract, or what it asked). The new run states (`triaging`,
    // `needs_info`) need no column.
    name: '110_factory_runs_triage',
    async up() {
      await ctx().addColumn('factory_runs', 'triage', 'TEXT');
    },
  },
  {
    // Change factory-agent-roles, D10: a base branch that turned red after a
    // factory merge. One incident at a time per repository and base branch:
    // the partial unique index is what a compare-and-set open relies on.
    name: '111_factory_incidents',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_incidents (
          id TEXT PRIMARY KEY,
          repo TEXT NOT NULL,
          base_branch TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'open',
          red_sha TEXT NOT NULL,
          candidates TEXT NOT NULL,
          opened_by_factory TEXT NOT NULL,
          affected_factories TEXT,
          sentinel_thread_id TEXT,
          result TEXT,
          opened_at TEXT NOT NULL,
          closed_at TEXT,
          closed_by TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS factory_incidents_one_open
        ON factory_incidents (repo, base_branch)
        WHERE state <> 'closed'
      `);
    },
  },
  {
    // A thread whose agent may only read (the issue factory's reviewer, triage
    // and sentinel): the runner enforces it at every start of the agent.
    name: '112_threads_read_only',
    async up() {
      await ctx().addColumn('threads', 'read_only', 'INTEGER NOT NULL', '0');
    },
  },
  {
    // Change factory-flow-step-options, D6-D7: where a run's flow came from (and
    // at which default-branch commit), the options each agent step ran with,
    // and the factory's per-step overrides. All nullable: older rows show
    // their source as unknown.
    name: '113_factory_flow_step_options',
    async up() {
      await ctx().addColumn('factory_runs', 'flow_source', 'TEXT');
      await ctx().addColumn('factory_runs', 'flow_commit', 'TEXT');
      await ctx().addColumn('factory_runs', 'step_options', 'TEXT');
      await ctx().addColumn('factory_settings', 'step_overrides', 'TEXT');
    },
  },
  {
    // Change factory-integration, D2: the factory's merge queue. A batch is
    // the members one leader tests together on one base commit; its bisection
    // attempts are rows under it, so a restart resumes the batch from them.
    // One batch that has not ended at a time per repository and base branch:
    // the partial unique index is what starting one relies on.
    name: '114_factory_batches',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_batches (
          id TEXT PRIMARY KEY,
          repo TEXT NOT NULL,
          base_branch TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'building',
          attempt INTEGER NOT NULL DEFAULT 1,
          leader_run_id TEXT NOT NULL,
          members TEXT NOT NULL,
          base_sha TEXT,
          staging_branch TEXT NOT NULL,
          queue_branch TEXT NOT NULL,
          queue_sha TEXT,
          result TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          ended_at TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS factory_batches_one_active
        ON factory_batches (repo, base_branch)
        WHERE ended_at IS NULL
      `);
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_batch_attempts (
          id TEXT PRIMARY KEY,
          batch_id TEXT NOT NULL REFERENCES factory_batches(id) ON DELETE CASCADE,
          members TEXT NOT NULL,
          branch TEXT NOT NULL,
          sha TEXT,
          state TEXT NOT NULL DEFAULT 'testing',
          result TEXT,
          created_at TEXT NOT NULL,
          ended_at TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS factory_batch_attempts_batch
        ON factory_batch_attempts (batch_id)
      `);
    },
  },
  {
    // Change factory-integration, D2: each factory's batch size and wait for
    // the merge queue. Null reads as the defaults (5 pull requests, 60 s).
    name: '115_factory_batch_settings',
    async up() {
      await ctx().addColumn('factory_settings', 'batch_size', 'INTEGER');
      await ctx().addColumn('factory_settings', 'batch_wait_ms', 'INTEGER');
    },
  },
  {
    // Change factory-integration, D9: the node a run's `merge` regenerates its
    // change with (`merge.regenerate`), or null. Such a run is merged alone.
    name: '116_factory_runs_regenerate_node',
    async up() {
      await ctx().addColumn('factory_runs', 'regenerate_node', 'TEXT');
    },
  },
  {
    // Change factory-integration, D8: an early integration asked for while a
    // step held the run's checkout, waiting for that step to end. Not a state.
    name: '117_factory_runs_integration_pending',
    async up() {
      await ctx().addColumn('factory_runs', 'integration_pending_at', 'TEXT');
    },
  },
  {
    // Change factory-integration, D10: whether a factory stacks an issue on
    // its blocker's branch (`stack`) or waits for it (`wait`, null), and the
    // run a stacked run is on (JSON: run id, issue, branch, retargeted).
    name: '118_factory_stacking',
    async up() {
      await ctx().addColumn('factory_settings', 'dependencies', 'TEXT');
      await ctx().addColumn('factory_runs', 'stacked_on', 'TEXT');
    },
  },
  {
    // Change flow-triggers: a run records the trigger that started it and the
    // inputs it supplied, and no longer needs an issue (`issue_number = 0`).
    // `source` holds the trigger kind (`manual`, `label`, `schedule`,
    // `run_now`). The one-run-per-issue index now leaves issueless runs out,
    // and a second index allows one working run per schedule trigger (a run
    // parked for a person does not hold its trigger).
    name: '119_factory_flow_triggers',
    async up() {
      await ctx().addColumn('factory_runs', 'trigger_id', 'TEXT');
      await ctx().addColumn('factory_runs', 'trigger_name', 'TEXT');
      await ctx().addColumn('factory_runs', 'inputs', 'TEXT');
      await ctx().exec(sql`DROP INDEX IF EXISTS factory_runs_one_active_per_issue`);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS factory_runs_one_active_per_issue
        ON factory_runs (factory_id, issue_number)
        WHERE issue_number > 0 AND state NOT IN ('merged', 'no_change', 'failed', 'stopped')
      `);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS factory_runs_one_active_per_trigger
        ON factory_runs (factory_id, trigger_id)
        WHERE trigger_id IS NOT NULL
          AND state IN ('requested', 'queued', 'triaging', 'working', 'pr_open', 'waiting_ci', 'fixing', 'reviewing', 'merging')
      `);
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_triggers (
          id TEXT PRIMARY KEY,
          factory_id TEXT NOT NULL REFERENCES factory_settings(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'schedule',
          schedule TEXT NOT NULL,
          flow_name TEXT NOT NULL,
          inputs TEXT,
          enabled INTEGER NOT NULL DEFAULT 1,
          next_run_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS factory_triggers_factory ON factory_triggers (factory_id)
      `);
    },
  },
  {
    // The standalone thread scheduler was removed (#430): nothing reads its
    // run state or its thread dependency edges. The tables go first; the
    // `threads.scheduler_managed` column follows in its own migration, once no
    // deployed server still selects it (`PENDING_DROP` in schema-drift.test.ts).
    name: '120_drop_thread_scheduler_tables',
    async up() {
      await ctx().exec(sql`DROP TABLE IF EXISTS scheduler_runs`);
      await ctx().exec(sql`DROP TABLE IF EXISTS thread_dependencies`);
    },
  },
  {
    // The last of the thread scheduler (#430): the per-thread opt-in flag. Its
    // own migration, one deploy after the code stopped declaring the column, so
    // no running server still selects it.
    name: '121_drop_threads_scheduler_managed',
    async up() {
      await ctx().dropColumn('threads', 'scheduler_managed');
    },
  },
  {
    // Change thread-recap, D4: the user's utility model for helper generations
    // (JSON `UtilityModelSetting`, null = the default) and whether recaps are
    // shown. Existing users start with recaps on.
    name: '122_user_profiles_utility_model',
    async up() {
      await ctx().addColumn('user_profiles', 'utility_model', 'TEXT');
      await ctx().addColumn('user_profiles', 'thread_recap_enabled', 'INTEGER NOT NULL', '1');
    },
  },
  {
    // A member's approval to merge a high-risk change the factory held (JSON:
    // the approved head commit, who, when). Numbered after master's 119-121
    // and #443's 122, so the two sides keep distinct names when merged.
    name: '123_factory_runs_merge_approval',
    async up() {
      await ctx().addColumn('factory_runs', 'merge_approval', 'TEXT');
    },
  },
  {
    // The factory's own size limit for a low-risk change (null: 400) and the
    // globs it leaves out of the size, besides tests, Markdown and the like.
    name: '124_factory_settings_size_risk',
    async up() {
      await ctx().addColumn('factory_settings', 'max_low_risk_lines', 'INTEGER');
      await ctx().addColumn('factory_settings', 'size_ignored_paths', 'TEXT');
    },
  },
  {
    // What the factory does with an issue triage finds too large: `split`
    // opens its parts as issues; null (`ask`) comments the proposed split.
    name: '125_factory_settings_too_big',
    async up() {
      await ctx().addColumn('factory_settings', 'too_big', 'TEXT');
    },
  },
  {
    // The largest adjustment a merge approval follows to a new commit, in
    // lines (openspec factory-approval-survives-integration); null: 0, only
    // the same change.
    name: '126_factory_settings_approval_adjust',
    async up() {
      await ctx().addColumn('factory_settings', 'approval_adjust_max_lines', 'INTEGER');
    },
  },
  {
    // An agent's request that the member approve merging a held high-risk
    // change (openspec factory-agent-tools). One pending request per run: the
    // partial unique index is what makes asking twice return the same request.
    name: '127_factory_approval_requests',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_approval_requests (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          factory_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          sha TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'pending',
          created_at TEXT NOT NULL,
          resolved_at TEXT,
          resolved_by TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS factory_approval_requests_one_pending
        ON factory_approval_requests (run_id)
        WHERE state = 'pending'
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS factory_approval_requests_factory
        ON factory_approval_requests (factory_id, created_at)
      `);
    },
  },
  {
    // Whether a run parked for a member's approval of a high-risk change keeps
    // its likely paths (openspec factory-merge-fewer-bounces, D6); null: no.
    name: '128_factory_settings_hold_paths_awaiting_approval',
    async up() {
      await ctx().addColumn('factory_settings', 'hold_paths_awaiting_approval', 'INTEGER');
    },
  },
  {
    // A member's statement that a run is a lint cleanup: its size and the
    // contract's risk hints then do not make it high risk, as long as the
    // change adds no suppression and touches no lint configuration.
    name: '129_factory_runs_risk_waiver',
    async up() {
      await ctx().addColumn('factory_runs', 'risk_waiver', 'TEXT');
    },
  },
  {
    // The issue's title, so a run with no thread (still queued, or stopped
    // before its flow started) is named by its issue on the factory board.
    name: '130_factory_runs_issue_title',
    async up() {
      await ctx().addColumn('factory_runs', 'issue_title', 'TEXT');
    },
  },
  {
    // Runs from before 130 have no issue title, and the board names a run by
    // it whenever its thread is not among the threads the client loaded.
    name: '131_factory_runs_issue_title_backfill',
    async up() {
      await backfillFactoryRunIssueTitles();
    },
  },
  {
    // The branch a factory merges into; null keeps the repository's default branch.
    name: '132_factory_settings_base_branch',
    async up() {
      await ctx().addColumn('factory_settings', 'base_branch', 'TEXT');
    },
  },
  {
    // Whether a change's size makes it high risk; null: no, so the size gate
    // starts off, also for the factories saved before it could be turned off.
    name: '133_factory_settings_size_gate_enabled',
    async up() {
      await ctx().addColumn('factory_settings', 'size_gate_enabled', 'INTEGER');
    },
  },
  {
    // `done` is a terminal run state (a run without a pull request that
    // finished: an issueless flow, a split parent, an older no-change run),
    // but the one-run-per-issue index still counted it as in flight, so the
    // issue of a `done` run could never be queued again: the enqueue skipped
    // it without a word (#449). The index now leaves out every terminal state.
    name: '134_factory_runs_issue_index_done_terminal',
    async up() {
      await ctx().exec(sql`DROP INDEX IF EXISTS factory_runs_one_active_per_issue`);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS factory_runs_one_active_per_issue
        ON factory_runs (factory_id, issue_number)
        WHERE issue_number > 0 AND state NOT IN ('merged', 'no_change', 'done', 'failed', 'stopped')
      `);
    },
  },
  {
    // The role threads (triage, review) a run started, recorded as each one
    // starts: the board links a triage or a review still working to its thread.
    name: '135_factory_runs_role_threads',
    async up() {
      await ctx().addColumn('factory_runs', 'role_threads', 'TEXT');
    },
  },
  {
    // A member may put a run on hold (`on_hold`): why, who, when and from
    // which state. The state needs no index change: `on_hold` is not
    // terminal, so the one-run-per-issue index keeps the issue held.
    name: '136_factory_runs_hold',
    async up() {
      await ctx().addColumn('factory_runs', 'hold', 'TEXT');
    },
  },
  {
    // Change factory-lanes: a run's base branch is decided once, at admission,
    // and the commit its merge made is kept (a blocker on another branch is
    // finished when that commit is in the waiting run's base). Null on older
    // runs: the factory's setting, and no known merge commit.
    name: '137_factory_runs_base_branch',
    async up() {
      await ctx().addColumn('factory_runs', 'base_branch', 'TEXT');
      await ctx().addColumn('factory_runs', 'lane', 'TEXT');
      await ctx().addColumn('factory_runs', 'merge_sha', 'TEXT');
    },
  },
  {
    // Change factory-lanes: a label `<prefix><name>` sends an issue to the
    // branch `<branch prefix><name>`. One lane per factory and name; its sync
    // with the factory's base branch is a state on the row.
    name: '138_factory_lanes',
    async up() {
      await ctx().addColumn('factory_settings', 'lane_label_prefix', 'TEXT');
      await ctx().addColumn('factory_settings', 'lane_branch_prefix', 'TEXT');
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_lanes (
          id TEXT PRIMARY KEY,
          factory_id TEXT NOT NULL REFERENCES factory_settings(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          branch TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'active',
          ci_warning TEXT,
          created_at TEXT NOT NULL,
          sync_state TEXT NOT NULL DEFAULT 'idle',
          sync_base_sha TEXT,
          sync_pr_number INTEGER,
          sync_thread_id TEXT,
          sync_attempts INTEGER NOT NULL DEFAULT 0,
          sync_started_at TEXT,
          sync_error TEXT,
          last_synced_base_sha TEXT,
          finish_pr_number INTEGER
        )
      `);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS factory_lanes_factory_name
        ON factory_lanes (factory_id, name)
      `);
    },
  },
  {
    // Change factory-lanes, D4: the end of the agent turn a lane sync last
    // judged, so a turn is judged once and the follow-up's turn is told apart
    // from it by a compare, not a clock.
    name: '139_factory_lanes_sync_turn_at',
    async up() {
      await ctx().addColumn('factory_lanes', 'sync_turn_at', 'TEXT');
    },
  },
  {
    // Change factory-lanes, D7: the daily cross-lane conflict check. `conflicts`
    // is a JSON list of `{ lane, paths }` (the other lanes this one conflicts
    // with); `conflicts_note` says why the last check could not run.
    name: '140_factory_lanes_conflicts',
    async up() {
      await ctx().addColumn('factory_lanes', 'conflicts', 'TEXT');
      await ctx().addColumn('factory_lanes', 'conflicts_checked_at', 'TEXT');
      await ctx().addColumn('factory_lanes', 'conflicts_note', 'TEXT');
    },
  },
  {
    // Change factory-lanes D11: the lane prefixes default to `lane:` / `lane/`.
    // A factory saved before keeps the `feature:` / `feature/` it read until
    // now, so its labels and lanes do not change meaning.
    name: '141_factory_lane_prefix_defaults',
    async up() {
      await ctx().exec(sql`
        UPDATE factory_settings SET lane_label_prefix = 'feature:' WHERE lane_label_prefix IS NULL
      `);
      await ctx().exec(sql`
        UPDATE factory_settings SET lane_branch_prefix = 'feature/' WHERE lane_branch_prefix IS NULL
      `);
    },
  },
  {
    // Openspec factory-spec-stage: the spec writer's latest result and its
    // approval (JSON, `FactoryRunSpec`), and the factory's Spec stage (null /
    // 0: off) and Commit spec path (null: the spec is not committed).
    name: '142_factory_spec_stage',
    async up() {
      await ctx().addColumn('factory_runs', 'spec', 'TEXT');
      await ctx().addColumn('factory_settings', 'spec_stage', 'INTEGER');
      await ctx().addColumn('factory_settings', 'commit_spec_path', 'TEXT');
    },
  },
  {
    // An automation's reasoning effort for its runs (null: the model's default),
    // chosen with its provider and model like a project's default.
    name: '143_automation_effort',
    async up() {
      await ctx().addColumn('automations', 'effort', 'TEXT');
    },
  },
  {
    // Change thread-recap: how long (minutes) the user must be away from a
    // thread before a recap is offered. Existing users keep the old 5 minutes.
    name: '144_user_profiles_thread_recap_min_absence',
    async up() {
      await ctx().addColumn(
        'user_profiles',
        'thread_recap_min_absence_minutes',
        'INTEGER NOT NULL',
        '5',
      );
    },
  },
  {
    // Change factory-lanes: the branch a lane's finish pull request merges
    // into ("Finish into"); null: the factory's "merge into" branch. Lets a
    // lane start from (and sync with) one branch and land on another.
    name: '145_factory_lane_finish_branch',
    async up() {
      await ctx().addColumn('factory_settings', 'lane_finish_branch', 'TEXT');
    },
  },
  {
    // Change factory-lanes, D13: a send may name its own branches. A run keeps
    // what its sender asked for (`requested_route`, JSON) until it is admitted;
    // a lane keeps the branch it starts from and the one it is finished into.
    // Null everywhere: the factory's settings, as before.
    name: '146_factory_send_route',
    async up() {
      await ctx().addColumn('factory_runs', 'requested_route', 'TEXT');
      await ctx().addColumn('factory_lanes', 'base_branch', 'TEXT');
      await ctx().addColumn('factory_lanes', 'finish_branch', 'TEXT');
    },
  },
  {
    // Change factory-flow-bootstrap, D4: guided setup for a factory's
    // `regression_proof` rules, with one open setup per (project, user, flow).
    name: '147_factory_flow_setups',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_flow_setups (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          flow_name TEXT NOT NULL,
          default_branch TEXT NOT NULL,
          base_sha TEXT NOT NULL,
          thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
          branch TEXT NOT NULL,
          worktree_path TEXT,
          runner_id TEXT,
          state TEXT NOT NULL DEFAULT 'generating',
          starting_file TEXT NOT NULL,
          starting_source TEXT NOT NULL,
          builtin_prompts TEXT,
          proposed_file TEXT,
          proposed_file_sha TEXT,
          commit_variant TEXT,
          facts TEXT,
          verify_job_id TEXT,
          verdicts TEXT,
          error TEXT,
          commit_sha TEXT,
          pr_number INTEGER,
          pr_url TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          ended_at TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS factory_flow_setups_one_open
        ON factory_flow_setups (project_id, user_id, flow_name)
        WHERE state NOT IN ('committed', 'discarded', 'failed')
      `);
    },
  },
  {
    // Every foreign key is indexed: a thread's terminal status looks its setup
    // up by `thread_id`, and deleting a thread sets it to null.
    name: '148_factory_flow_setups_thread_index',
    async up() {
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS factory_flow_setups_thread
        ON factory_flow_setups (thread_id)
      `);
    },
  },
  {
    // When a lane was last found to contain its base's head (a sync merged, or
    // there was nothing to bring in), so the lanes list can say how fresh it is.
    name: '149_factory_lane_last_synced_at',
    async up() {
      await ctx().addColumn('factory_lanes', 'last_synced_at', 'TEXT');
    },
  },
  {
    // Agent desktop: the user turns `funny_desktop` on for their own agents in
    // Preferences (replaces the runner's FUNNY_DESKTOP_TOOLS). Off for everyone.
    name: '150_user_profiles_desktop_tools_enabled',
    async up() {
      await ctx().addColumn('user_profiles', 'desktop_tools_enabled', 'INTEGER NOT NULL', '0');
    },
  },
  {
    // Agent desktop: the screen captures for the desktop panel are a user
    // preference (replaces the runner's FUNNY_DESKTOP_FRAMES=0). On for everyone.
    name: '151_user_profiles_desktop_frames_enabled',
    async up() {
      await ctx().addColumn('user_profiles', 'desktop_frames_enabled', 'INTEGER NOT NULL', '1');
    },
  },
  {
    // Issue factory lanes: "Finish lane" picks the lane's own commits onto a
    // "Finish into" branch that lacks the lane's base, with an agent for the
    // picks that conflict (openspec factory-lanes, D8).
    name: '152_factory_lane_finish_state',
    async up() {
      await ctx().addColumn('factory_lanes', 'finish_state', 'TEXT NOT NULL', "'idle'");
      await ctx().addColumn('factory_lanes', 'finish_into', 'TEXT');
      await ctx().addColumn('factory_lanes', 'finish_from', 'TEXT');
      await ctx().addColumn('factory_lanes', 'finish_thread_id', 'TEXT');
      await ctx().addColumn('factory_lanes', 'finish_turn_at', 'TEXT');
      await ctx().addColumn('factory_lanes', 'finish_attempts', 'INTEGER NOT NULL', '0');
      await ctx().addColumn('factory_lanes', 'finish_started_at', 'TEXT');
      await ctx().addColumn('factory_lanes', 'finish_error', 'TEXT');
    },
  },
  {
    // Messages between two threads of one owner, held until the owner sends
    // them, and the per-thread switch that lets them through (openspec
    // thread-to-thread-messages).
    name: '153_thread_messages',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS thread_messages (
          id TEXT PRIMARY KEY,
          owner_id TEXT NOT NULL,
          from_thread_id TEXT NOT NULL,
          to_thread_id TEXT NOT NULL,
          content TEXT NOT NULL,
          chain_depth INTEGER NOT NULL DEFAULT 1,
          state TEXT NOT NULL,
          failure TEXT,
          created_at TEXT NOT NULL,
          decided_at TEXT,
          delivered_at TEXT,
          activity_id TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS thread_messages_to_state
        ON thread_messages (to_thread_id, state)
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS thread_messages_from_created
        ON thread_messages (from_thread_id, created_at)
      `);
      await ctx().addColumn('threads', 'accepts_thread_messages', 'INTEGER NOT NULL', '0');
      await ctx().addColumn('message_queue', 'thread_message', 'TEXT');
    },
  },
  {
    // Comments on a factory pull request, read when the factory is opted in,
    // triaged by a read-only agent and sent to the implementer when they ask
    // for a change (openspec factory-pr-comments).
    name: '154_factory_pr_comments',
    async up() {
      await ctx().addColumn('factory_settings', 'pr_comments_since', 'TEXT');
      await ctx().addColumn('factory_settings', 'pr_comment_bots', 'TEXT');
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_pr_comments (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          factory_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          github_id TEXT NOT NULL,
          author TEXT NOT NULL,
          body TEXT NOT NULL,
          url TEXT NOT NULL,
          path TEXT,
          line INTEGER,
          review_state TEXT,
          created_at TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'pending',
          decision TEXT,
          reply TEXT,
          change TEXT,
          triage_thread_id TEXT,
          triage_started_at TEXT,
          triage_attempts INTEGER NOT NULL DEFAULT 0,
          round INTEGER,
          sent_at TEXT,
          sent_from_sha TEXT,
          addressed_sha TEXT,
          failure TEXT,
          updated_at TEXT NOT NULL
        )
      `);
      // A comment read twice inserts nothing.
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS factory_pr_comments_one
        ON factory_pr_comments (run_id, kind, github_id)
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS factory_pr_comments_run_state
        ON factory_pr_comments (run_id, state)
      `);
    },
  },
  {
    // Databases the runtime package created have a NOT NULL project_id, so a
    // scratch thread (no project) could not be saved. 053 expected it nullable.
    name: '156_threads_project_id_nullable',
    async up() {
      await makeThreadsProjectIdNullable();
    },
  },
  {
    // Openspec agent-secret-access: a project secret's description, shown to
    // the agent with its name, and the secrets an agent asks its owner for
    // through a private card. `ciphertext` holds a `file` answer only until
    // the runner takes it.
    name: '157_agent_secret_access',
    async up() {
      await ctx().addColumn('project_secrets', 'description', 'TEXT');
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS secret_requests (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          project_id TEXT,
          name TEXT NOT NULL,
          reason TEXT NOT NULL,
          delivery TEXT NOT NULL,
          state TEXT NOT NULL,
          ciphertext TEXT,
          shared INTEGER NOT NULL DEFAULT 0,
          allow_in_sandbox INTEGER NOT NULL DEFAULT 0,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          answered_at TEXT,
          delivered_at TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS secret_requests_thread_state
        ON secret_requests (thread_id, state)
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS secret_requests_user_created
        ON secret_requests (user_id, created_at)
      `);
    },
  },
  {
    // Openspec factory-spec-node: the flow's `spec` step declares the Spec
    // stage, so the factory setting that turned it on is gone.
    name: '158_drop_factory_spec_stage',
    async up() {
      await ctx().dropColumn('factory_settings', 'spec_stage');
    },
  },
  {
    // Agent desktop: agent-desktop's cursor overlay shows the agent's cursor and
    // action on the user's own screen. A user preference, on for everyone.
    name: '159_user_profiles_desktop_cursor_enabled',
    async up() {
      await ctx().addColumn('user_profiles', 'desktop_cursor_enabled', 'INTEGER NOT NULL', '1');
    },
  },
  {
    // Agent desktop: the user may let their agents run a desktop action headed
    // (their real mouse and keyboard) after the headless one was refused. Off for everyone.
    name: '160_user_profiles_desktop_headed_enabled',
    async up() {
      await ctx().addColumn('user_profiles', 'desktop_headed_enabled', 'INTEGER NOT NULL', '0');
    },
  },
  {
    // form-artifacts: artifacts, their per-respondent links (token hash only) and answers.
    name: '161_artifacts',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS artifacts (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          project_id TEXT,
          thread_id TEXT,
          type TEXT NOT NULL,
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          created_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_artifacts_user_created ON artifacts (user_id, created_at)
      `);
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS artifact_links (
          id TEXT PRIMARY KEY,
          artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
          token_hash TEXT NOT NULL UNIQUE,
          label TEXT,
          created_at TEXT NOT NULL,
          opened_at TEXT,
          submitted_at TEXT,
          revoked_at TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_artifact_links_artifact ON artifact_links (artifact_id)
      `);
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS artifact_answers (
          link_id TEXT NOT NULL REFERENCES artifact_links(id) ON DELETE CASCADE,
          question_id TEXT NOT NULL,
          answer TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (link_id, question_id)
        )
      `);
    },
  },
  {
    // Thread search: each message's content folded for search (no case, no
    // diacritics), so a case-insensitive search is one LIKE on it. Existing
    // messages are filled after startup (`backfillMessageSearchText`); until
    // then search falls back to scanning a message's content.
    name: '162_message_search_text',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS message_search_text (
          message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
          text TEXT NOT NULL
        )
      `);
    },
  },
  {
    // job-check-ins: a job is a `command` (its thread works while it runs) or a
    // `service` (an emulator, a dev server: it never holds its thread).
    name: '163_jobs_kind',
    async up() {
      await ctx().addColumn('jobs', 'kind', 'TEXT NOT NULL', "'command'");
    },
  },
  {
    // storage-cleanup: a user's cleanup policy, next hourly run and last report,
    // and a project's "Automatic worktree cleanup" override (null = inherit).
    name: '164_worktree_cleanup',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS worktree_cleanup_settings (
          user_id TEXT PRIMARY KEY,
          policy TEXT NOT NULL,
          next_run_at TEXT,
          last_report TEXT,
          updated_at TEXT NOT NULL
        )
      `);
      await ctx().addColumn('projects', 'worktree_cleanup', 'TEXT');
    },
  },
  {
    // The interface state that follows a user between browsers (grid, sidebar,
    // appearance, panel sizes): one row per synced localStorage key.
    name: '165_user_ui_state',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS user_ui_state (
          user_id TEXT NOT NULL,
          key TEXT NOT NULL,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (user_id, key)
        )
      `);
    },
  },
  {
    // The server stored every durable runner agent event (tool calls, tool
    // output, context usage, ...) in thread_events and read none of them back
    // but agent:error: ~15 MB a day. It now stores only terminal ones
    // (storesAgentEvent in services/grpc/events-handler.ts); drop the rest.
    name: '166_drop_unread_agent_events',
    // The delete runs after the server listens, in batches
    // (`deferred-cleanups.ts`): in one statement on the production table it
    // outlasted Railway's 300 s healthcheck and every deploy hung on it.
    async up() {},
  },
  {
    // Openspec factory-delivery (D4, D5): the review decision on a lane's
    // finish pull request, and its comments, owned by the lane instead of a
    // run. A comment row has exactly one owner, and a lane's requested change
    // keeps the follow-up issue it was opened as.
    name: '167_factory_lane_pr_comments',
    async up() {
      await ctx().addColumn('factory_lanes', 'finish_review', 'TEXT');
      await makePrCommentsOwnedByRunOrLane();
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS factory_pr_comments_one_lane
        ON factory_pr_comments (lane_id, kind, github_id)
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS factory_pr_comments_lane_state
        ON factory_pr_comments (lane_id, state)
      `);
    },
  },
  {
    // Openspec factory-delivery (D5): one review comment on a lane's finish
    // pull request may ask for several independent fixes, each its own
    // follow-up issue.
    name: '168_factory_pr_comment_follow_up_issues',
    async up() {
      await ctx().addColumn('factory_pr_comments', 'follow_up_issues', 'TEXT');
    },
  },
  {
    // The thread of the agent analysing a lane's finish pull request, while it
    // runs, so the board can open it (it was named only in the description).
    name: '169_factory_lane_finish_analysis_thread',
    async up() {
      await ctx().addColumn('factory_lanes', 'finish_analysis_thread_id', 'TEXT');
    },
  },
  {
    // Openspec factory-stage-agents (D5): the agent a member chose per stage of
    // their factory (triage, spec, review, comment triage, sentinel, lane sync /
    // finish / analysis, flow setup). Nullable: a stage without a choice uses
    // the project's defaults.
    name: '170_factory_stage_agents',
    async up() {
      await ctx().addColumn('factory_settings', 'stage_agents', 'TEXT');
    },
  },
  {
    // When the lane's finish pull request was last built, so "Update pull
    // request" is offered only once a run merged into the lane after it.
    name: '171_factory_lane_finish_built_at',
    async up() {
      await ctx().addColumn('factory_lanes', 'finish_built_at', 'TEXT');
    },
  },
  {
    // Openspec factory-definition-and-measurement (D1): the server build
    // version a built-in flow ran with, so outcome breakdowns group built-in
    // runs by version the way repository flows group by `flow_commit`.
    name: '172_factory_flow_build_version',
    async up() {
      await ctx().addColumn('factory_runs', 'flow_build_version', 'TEXT');
    },
  },
  {
    // Openspec factory-definition-and-measurement (D2): track which definable
    // settings a member explicitly overrode so `.funny/factory.yaml` supplies
    // defaults without changing any existing factory's behavior, and record the
    // definition file's commit on each run.
    name: '173_factory_definition_overrides',
    async up() {
      await ctx().addColumn('factory_settings', 'overridden_fields', 'TEXT');
      await ctx().addColumn('factory_runs', 'definition_commit', 'TEXT');
      await backfillFactoryOverriddenFields();
    },
  },
  {
    // Openspec factory-definition-and-measurement (D4): declared human gates
    // (`approval` steps) opened by a factory run, settled by compare-and-set.
    name: '174_factory_gate_answers',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_gate_answers (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL REFERENCES factory_runs(id) ON DELETE CASCADE,
          step_id TEXT NOT NULL,
          visit TEXT NOT NULL DEFAULT '1',
          message TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'open',
          head_sha TEXT,
          answered_by TEXT,
          comment TEXT,
          opened_at TEXT NOT NULL,
          expires_at TEXT,
          answered_at TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS factory_gate_answers_run_step_visit
        ON factory_gate_answers (run_id, step_id, visit)
      `);
    },
  },
  {
    // Openspec factory-definition-and-measurement (D5): post-merge scorer grades
    // claimed atomically per (run_id, scorer_name).
    name: '175_factory_scores',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_scores (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL REFERENCES factory_runs(id) ON DELETE CASCADE,
          factory_id TEXT NOT NULL REFERENCES factory_settings(id) ON DELETE CASCADE,
          scorer_name TEXT NOT NULL,
          scorer_commit TEXT,
          state TEXT NOT NULL DEFAULT 'claimed',
          label TEXT,
          score INTEGER,
          passed INTEGER,
          rationale TEXT,
          thread_id TEXT,
          created_at TEXT NOT NULL,
          scored_at TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS factory_scores_run_scorer
        ON factory_scores (run_id, scorer_name)
      `);
    },
  },
  {
    // Openspec factory-definition-and-measurement (D6): deduplicate GitHub
    // webhook deliveries atomically by delivery_id and track recent deliveries
    // per repository for adaptive polling.
    name: '176_factory_webhook_deliveries',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_webhook_deliveries (
          delivery_id TEXT PRIMARY KEY,
          repository TEXT,
          event TEXT NOT NULL,
          received_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS factory_webhook_deliveries_repo_received
        ON factory_webhook_deliveries (repository, received_at)
      `);
    },
  },
  {
    // Openspec factory-definition-and-measurement (D7): benchmark suite runs
    // and trials, kept separate from live factory_runs.
    name: '177_factory_benchmarks',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_benchmark_runs (
          id TEXT PRIMARY KEY,
          factory_id TEXT NOT NULL REFERENCES factory_settings(id) ON DELETE CASCADE,
          suite_name TEXT NOT NULL,
          suite_commit TEXT,
          state TEXT NOT NULL DEFAULT 'running',
          started_by_user_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          ended_at TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_benchmark_trials (
          id TEXT PRIMARY KEY,
          benchmark_run_id TEXT NOT NULL REFERENCES factory_benchmark_runs(id) ON DELETE CASCADE,
          factory_id TEXT NOT NULL REFERENCES factory_settings(id) ON DELETE CASCADE,
          task_id TEXT NOT NULL,
          issue_number INTEGER NOT NULL,
          base_sha TEXT NOT NULL,
          configuration_name TEXT NOT NULL,
          stage_agents_json TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'queued',
          branch_name TEXT,
          duration_ms INTEGER,
          agent_fixes INTEGER NOT NULL DEFAULT 0,
          network_policy_enforced INTEGER NOT NULL DEFAULT 0,
          scorer_labels_json TEXT,
          error TEXT,
          created_at TEXT NOT NULL,
          started_at TEXT,
          ended_at TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS factory_benchmark_trials_run
        ON factory_benchmark_trials (benchmark_run_id)
      `);
    },
  },
  {
    // Every foreign key column is indexed (`foreign-key-indexes.test.ts`):
    // deleting a factory cascades to these tables by `factory_id`.
    name: '178_factory_measurement_factory_indexes',
    async up() {
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS factory_scores_factory ON factory_scores (factory_id)
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS factory_benchmark_runs_factory
        ON factory_benchmark_runs (factory_id)
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS factory_benchmark_trials_factory
        ON factory_benchmark_trials (factory_id)
      `);
    },
  },
  {
    // Globs whose files never make two runs wait for each other (null: the
    // default list, translations).
    name: '179_factory_settings_overlap_ignored_paths',
    async up() {
      await ctx().addColumn('factory_settings', 'overlap_ignored_paths', 'TEXT');
    },
  },
  {
    // Openspec factory-gate-outcomes: one row per decision a factory gate makes
    // on a run, and how the run got past it (D1). Deleted with its run.
    name: '180_factory_gate_outcomes',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_gate_outcomes (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL REFERENCES factory_runs(id) ON DELETE CASCADE,
          factory_id TEXT NOT NULL REFERENCES factory_settings(id) ON DELETE CASCADE,
          gate TEXT NOT NULL,
          head_sha TEXT,
          outcome TEXT NOT NULL,
          reason TEXT,
          mode TEXT NOT NULL DEFAULT 'enforce',
          state TEXT NOT NULL,
          thread_id TEXT,
          cost_usd REAL,
          started_at TEXT,
          decided_at TEXT NOT NULL,
          resolved_by TEXT,
          resolved_at TEXT,
          carried_sha TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS factory_gate_outcomes_factory_decided
        ON factory_gate_outcomes (factory_id, decided_at)
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS factory_gate_outcomes_run_gate_state
        ON factory_gate_outcomes (run_id, gate, state)
      `);
    },
  },
  {
    // Issue #618: the branch the run's pull request merges into, as the
    // factory last saw it (create_pr, a retarget). Null on older runs and
    // before a pull request: the board shows the run's own base.
    name: '181_factory_runs_pr_base',
    async up() {
      await ctx().addColumn('factory_runs', 'pr_base', 'TEXT');
    },
  },
  {
    // Openspec factory-run-waits (issue #619): where a merging run's merge
    // waits, as its merge lane records it (JSON `FactoryMergeWait`), or null.
    name: '182_factory_runs_merge_wait',
    async up() {
      await ctx().addColumn('factory_runs', 'merge_wait', 'TEXT');
    },
  },
  {
    // Openspec factory-run-waits (issue #619): the auto-merge policy a run's
    // flow runs with, `.funny/factory.yaml` applied, so the board knows whether
    // a high-risk head waits for an approval; null before its flow started.
    name: '183_factory_runs_auto_merge',
    async up() {
      await ctx().addColumn('factory_runs', 'auto_merge', 'TEXT');
    },
  },
  {
    // Whether the issue factory runs in the enabler's sandbox, chosen apart
    // from where their own new threads run (`mode`). Starts on where the
    // runtime is already `sandbox`, so no factory changes where it runs.
    name: '184_project_sandbox_settings_factory_sandbox',
    async up() {
      await ctx().addColumn('project_sandbox_settings', 'factory_sandbox', 'INTEGER NOT NULL', '0');
      await ctx().exec(sql`
        UPDATE project_sandbox_settings SET factory_sandbox = 1
        WHERE mode = 'sandbox' AND connection_id <> ''
      `);
    },
  },
  {
    // openspec factory-account-limit-pause, D3: a provider account's usage
    // limit pauses its member's factories. One row per member and provider
    // while it lasts (the primary key is what the compare-and-set open uses).
    name: '185_factory_account_pauses',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_account_pauses (
          user_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'paused',
          resets_at TEXT,
          limit_window TEXT,
          probe_run_id TEXT,
          probe_started_at TEXT,
          opened_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (user_id, provider)
        )
      `);
    },
  },
  {
    // Openspec factory-outcomes-over-time (D1): a run's summed thread cost,
    // written when it ends, so its history survives thread deletion.
    name: '186_factory_runs_cost_usd',
    async up() {
      await ctx().addColumn('factory_runs', 'cost_usd', 'REAL');
    },
  },
  {
    // Openspec factory-outcomes-over-time (D5): what happened to a merged
    // run's change in the 14 days after its merge.
    name: '187_factory_merge_checks',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_merge_checks (
          run_id TEXT PRIMARY KEY REFERENCES factory_runs(id) ON DELETE CASCADE,
          factory_id TEXT NOT NULL REFERENCES factory_settings(id) ON DELETE CASCADE,
          state TEXT NOT NULL DEFAULT 'watching',
          merged_at TEXT NOT NULL,
          watch_until TEXT NOT NULL,
          merge_sha TEXT,
          base_branch TEXT,
          issue_number INTEGER,
          pr_number INTEGER,
          signal TEXT,
          signal_ref TEXT,
          signal_at TEXT,
          next_check_at TEXT NOT NULL,
          checked_at TEXT,
          created_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS factory_merge_checks_due
        ON factory_merge_checks (factory_id, state, next_check_at)
      `);
    },
  },
  {
    // Openspec factory-outcomes-over-time (D8): a score is keyed by the run
    // outcome it graded, so a run that failed and later merged gets both.
    name: '188_factory_scores_graded_state',
    async up() {
      await ctx().addColumn('factory_scores', 'graded_state', 'TEXT NOT NULL', "'merged'");
      await ctx().exec(sql`DROP INDEX IF EXISTS factory_scores_run_scorer`);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS factory_scores_run_scorer_outcome
        ON factory_scores (run_id, scorer_name, graded_state)
      `);
    },
  },
  {
    // openspec agent-tool-policy, D1: the tool policy of a thread's agent,
    // copied when the thread is created. Null for a thread from before: the
    // runner then builds the Default policy from its owner's profile at each start.
    name: '189_threads_tool_policy',
    async up() {
      await ctx().addColumn('threads', 'tool_policy', 'TEXT');
    },
  },
  {
    // Openspec project-orchestrator-tools (D8): what a run's implementing
    // agent noticed outside its ticket. No gate reads it.
    name: '190_factory_run_findings',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_run_findings (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL REFERENCES factory_runs(id) ON DELETE CASCADE,
          factory_id TEXT NOT NULL REFERENCES factory_settings(id) ON DELETE CASCADE,
          thread_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          detail TEXT NOT NULL DEFAULT '',
          paths TEXT NOT NULL DEFAULT '[]',
          state TEXT NOT NULL DEFAULT 'open',
          issue_number INTEGER,
          claimed_at TEXT,
          dismiss_reason TEXT,
          dismissed_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS factory_run_findings_run
        ON factory_run_findings (run_id, created_at)
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS factory_run_findings_factory
        ON factory_run_findings (factory_id, created_at)
      `);
    },
  },
  {
    // Openspec project-orchestrator-tools (D7): a thread's subscription to
    // its owner's factory runs, read by the watcher's tick.
    name: '191_factory_run_wakes',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_run_wakes (
          thread_id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          factory_id TEXT NOT NULL REFERENCES factory_settings(id) ON DELETE CASCADE,
          run_ids TEXT,
          cursor TEXT NOT NULL,
          seen TEXT NOT NULL DEFAULT '{}',
          wakes_left INTEGER NOT NULL,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS factory_run_wakes_factory
        ON factory_run_wakes (factory_id)
      `);
    },
  },
  {
    // board-artifacts: a board artifact is edited in place; each accepted edit
    // bumps `version` (compare-and-set) and stores its summary in `last_edit`,
    // which the canvas animates. Forms stay at version 1 with no edit. (Written
    // as 190 on its branch; it was left out when that number was taken.)
    name: '192_artifacts_version',
    async up() {
      await ctx().addColumn('artifacts', 'version', 'INTEGER NOT NULL', '1');
      await ctx().addColumn('artifacts', 'last_edit', 'TEXT');
    },
  },
  {
    // openspec automation-execution: one row per scheduled occurrence taken,
    // keyed by the next run time it moves to, so a process whose `next_run_at`
    // write went backwards (scheduling near an occurrence) cannot start a
    // second run of it.
    name: '193_automation_occurrence_claims',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS automation_occurrence_claims (
          automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
          next_run_at TEXT NOT NULL,
          claimed_at TEXT NOT NULL,
          PRIMARY KEY (automation_id, next_run_at)
        )
      `);
    },
  },
  {
    // Native PR / code code tours, one active codeTour per thread.
    name: '194_code_tours',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS code_tours (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL UNIQUE REFERENCES threads(id) ON DELETE CASCADE,
          project_id TEXT,
          user_id TEXT NOT NULL,
          title TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          document TEXT NOT NULL,
          progress TEXT NOT NULL DEFAULT '{"checkedStepIds":[],"checkedFiles":[]}',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_code_tours_user
        ON code_tours (user_id, updated_at)
      `);
    },
  },
  {
    // The agent template a thread was created with, copied: a shared template
    // belongs to another user, who may change it afterwards.
    name: '195_threads_agent_template_copy',
    async up() {
      await ctx().addColumn('threads', 'agent_template_copy', 'TEXT');
    },
  },
  {
    // A local path set by an organization member used to store a membership
    // (`member`, later `viewer`), which outlived the organization's access.
    name: '196_project_local_paths',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS project_local_paths (
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          local_path TEXT NOT NULL,
          PRIMARY KEY (project_id, user_id)
        )
      `);
      await moveInheritedLocalPaths((q) => ctx().exec(q));
    },
  },
  {
    // The secrets and hosts a factory stage allows its agent. Written by the
    // server only; null for a thread no stage limits.
    name: '197_threads_stage_environment',
    async up() {
      await ctx().addColumn('threads', 'stage_environment', 'TEXT');
    },
  },
  {
    // Runner bearers and invite tokens were stored in clear: whoever read the
    // database could present them. A server from before this migration does not
    // recognize them afterwards.
    name: '198_stored_tokens',
    async up() {
      await ctx().addColumn('runners', 'token_enc', 'TEXT');
      await ctx().addColumn('invite_links', 'token_enc', 'TEXT');
      await ctx().addColumn('user_profiles', 'runner_invite_token_enc', 'TEXT');
      await protectStoredTokens(ctx());
    },
  },
  {
    // openspec sandbox-variants: the kind of machine a project's sandboxes are,
    // and the one each thread's sandbox was made with.
    name: '199_sandbox_variants',
    async up() {
      await ctx().addColumn('project_sandbox_settings', 'variant', 'TEXT NOT NULL', "'base'");
      await ctx().addColumn('thread_sandboxes', 'variant', 'TEXT NOT NULL', "'base'");
    },
  },
  {
    // openspec github-app-one-click-connect: each user's own connection to
    // GitHub through the App, and the installations that wait for an owner.
    name: '200_github_connections',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS github_connections (
          user_id TEXT PRIMARY KEY,
          app_id TEXT NOT NULL,
          github_user_id TEXT NOT NULL,
          login TEXT NOT NULL,
          state TEXT NOT NULL,
          access_token_enc TEXT,
          access_token_hash TEXT,
          access_expires_at TEXT,
          refresh_token_enc TEXT,
          refresh_expires_at TEXT,
          lease_id TEXT,
          lease_until TEXT,
          connected_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_github_connections_github_user
        ON github_connections (github_user_id)
      `);
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS github_install_requests (
          user_id TEXT NOT NULL,
          repo TEXT NOT NULL,
          requested_at TEXT NOT NULL,
          PRIMARY KEY (user_id, repo)
        )
      `);
    },
  },
  {
    // openspec factory-sandbox-capacity: threads wait for a machine instead of
    // failing when the provider's plan is full.
    name: '201_sandbox_capacity',
    async up() {
      await ctx().addColumn('infra_connections', 'max_machines', 'INTEGER');
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS sandbox_queue (
          thread_id TEXT PRIMARY KEY,
          connection_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          rank INTEGER NOT NULL,
          payload TEXT NOT NULL,
          queued_at TEXT NOT NULL
        )
      `);
      await ctx().exec(
        sql`CREATE INDEX IF NOT EXISTS idx_sandbox_queue_order ON sandbox_queue (connection_id, rank, queued_at)`,
      );
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS sandbox_capacity (
          connection_id TEXT PRIMARY KEY,
          starts_per_minute INTEGER NOT NULL,
          pace_changed_at TEXT NOT NULL,
          next_start_at TEXT NOT NULL,
          blocked_until TEXT,
          blocked_by TEXT,
          blocked_reason TEXT
        )
      `);
    },
  },
  {
    // Thread search on SQLite: a trigram index of each message's folded text.
    name: '202612242110_message_search_index',
    async up() {
      if (ctx().dialect === 'sqlite') await indexMessageSearchText(ctx());
    },
  },
  {
    // openspec repo-automations: an automation may run a check before its
    // agent, and a run whose check gave nothing new has no thread.
    name: '202612242114_automation_checks',
    async up() {
      await ctx().addColumn('automations', 'check_config', 'TEXT');
      await ctx().addColumn('automation_runs', 'check_deadline_at', 'TEXT');
      await makeAutomationRunsThreadNullable();
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS automation_findings (
          automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
          key TEXT NOT NULL,
          content TEXT NOT NULL,
          first_seen_at TEXT NOT NULL,
          last_seen_at TEXT NOT NULL,
          run_id TEXT,
          handled_at TEXT,
          gone_at TEXT,
          PRIMARY KEY (automation_id, key)
        )
      `);
    },
  },
  {
    // openspec repo-automations, D7: the findings of a check become issues.
    name: '202612242133_automation_issues',
    async up() {
      await ctx().addColumn('automations', 'issues_config', 'TEXT');
      await ctx().addColumn('automations', 'permanent_issue', 'INTEGER');
      await ctx().addColumn('automations', 'permanent_issue_asked_at', 'TEXT');
      await ctx().addColumn('automation_findings', 'issue_number', 'INTEGER');
      await ctx().addColumn('automation_findings', 'issue_url', 'TEXT');
      await ctx().addColumn('automation_findings', 'issue_asked_at', 'TEXT');
      await ctx().addColumn('automation_findings', 'dismissed_reason', 'TEXT');
    },
  },
  {
    // openspec repo-automations, D8, D10 and D13: automations defined by files
    // of the repository's default branch.
    name: '202612242330_repo_automations',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS repo_automations (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          definition_id TEXT,
          path TEXT NOT NULL,
          definition TEXT,
          sources TEXT,
          definition_version TEXT,
          commit_sha TEXT,
          error TEXT,
          removed_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS repo_automations_project_definition
        ON repo_automations (project_id, definition_id)
      `);
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS repo_automation_syncs (
          project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
          repository TEXT,
          branch TEXT,
          commit_sha TEXT,
          checked_at TEXT,
          next_check_at TEXT NOT NULL,
          lease_until TEXT,
          error TEXT
        )
      `);
      await ctx().addColumn('automations', 'repo_automation_id', 'TEXT');
      await ctx().addColumn('automations', 'approved_check', 'TEXT');
      await ctx().addColumn('automations', 'skill_config', 'TEXT');
      await ctx().addColumn('automations', 'definition_version', 'TEXT');
      await ctx().addColumn('automations', 'definition_commit', 'TEXT');
      await ctx().addColumn('automations', 'pending_definition_id', 'TEXT');
      await ctx().addColumn('automations', 'pending_pull_request', 'TEXT');
      await ctx().addColumn('automation_runs', 'definition_version', 'TEXT');
      await ctx().addColumn('automation_runs', 'definition_commit', 'TEXT');
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS automations_repo_automation
        ON automations (repo_automation_id)
      `);
    },
  },
  {
    // openspec factory-change-kinds, D5: the kind of change a member set on a run.
    name: '202612260256_factory_run_change_kind',
    async up() {
      await ctx().addColumn('factory_runs', 'change_kind', 'TEXT');
    },
  },
  {
    // openspec mcp-sign-in-for-every-agent: each member's sign-ins to the MCP
    // servers of a project. The table it replaces was never written: a runner's
    // sign-in went into the Claude configuration as a header.
    name: '202612260354_mcp_connections',
    async up() {
      await ctx().exec(sql`DROP TABLE IF EXISTS mcp_oauth_tokens`);
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS mcp_connections (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          server_name TEXT NOT NULL,
          server_url TEXT NOT NULL,
          resource TEXT NOT NULL,
          token_endpoint TEXT NOT NULL,
          client_id TEXT NOT NULL,
          client_secret_enc TEXT,
          scope TEXT,
          state TEXT NOT NULL,
          access_token_enc TEXT,
          access_token_hash TEXT,
          access_expires_at TEXT,
          refresh_token_enc TEXT,
          lease_id TEXT,
          lease_until TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS mcp_connections_owner_server
        ON mcp_connections (project_id, user_id, server_name)
      `);
    },
  },
  {
    // An automation's agent whose answer is not valid is asked for it once more.
    name: '202612260443_automation_refused_reply',
    async up() {
      await ctx().addColumn('automation_runs', 'refused_reply_id', 'TEXT');
    },
  },
  {
    // openspec automation-workspace: where a run works, and whether that is gone.
    name: '202612260517_automation_workspace',
    async up() {
      await ctx().addColumn('automations', 'runs_in', 'TEXT NOT NULL', "'worktree'");
      await ctx().addColumn('automation_runs', 'workspace_cleared_at', 'TEXT');
      // Until now a run had no workspace of its own: there is nothing to remove.
      await ctx().exec(sql`
        UPDATE automation_runs SET workspace_cleared_at = started_at
        WHERE workspace_cleared_at IS NULL
      `);
    },
  },
  {
    // Issue #798: the blockers a run's issue names only in its text.
    name: '202612261125_factory_run_unlinked_blockers',
    async up() {
      await ctx().addColumn('factory_runs', 'unlinked_blockers', 'TEXT');
    },
  },
  {
    // A run cut off by its runner's restart goes on when its owner continues the thread.
    name: '202612261914_automation_run_interrupted',
    async up() {
      await ctx().addColumn('automation_runs', 'interrupted_at', 'TEXT');
    },
  },
  {
    // How many Android emulators run at once on the user's runner (device-emulator-queue).
    name: '202612270218_profile_device_max_emulators',
    async up() {
      await ctx().addColumn('user_profiles', 'device_max_emulators', 'INTEGER NOT NULL', '1');
    },
  },
  {
    // The 5-hour usage at which a factory admits nothing new, and the last reading per login (#799).
    name: '202612272021_factory_account_usage',
    async up() {
      await ctx().addColumn('factory_settings', 'usage_hold_percent', 'INTEGER');
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_account_usage (
          user_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          profile_id TEXT NOT NULL,
          utilization REAL,
          resets_at TEXT,
          read_at TEXT NOT NULL,
          PRIMARY KEY (user_id, provider, profile_id)
        )
      `);
    },
  },
  {
    // Workflow runs move from the runner's memory to the server (durable-workflow-runs).
    name: '202612282007_workflow_runs',
    async up() {
      const epoch = sql.raw(ctx().dialect === 'pg' ? 'BIGINT' : 'INTEGER');
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS workflow_runs (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          workflow_name TEXT NOT NULL,
          definition TEXT NOT NULL,
          digest TEXT NOT NULL,
          inputs TEXT NOT NULL,
          status TEXT NOT NULL,
          current_step TEXT,
          wait_reason TEXT,
          error TEXT,
          source TEXT NOT NULL,
          lease_owner TEXT,
          lease_expires_at ${epoch},
          created_at ${epoch} NOT NULL,
          ended_at ${epoch}
        )
      `);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS workflow_runs_one_working
        ON workflow_runs (thread_id) WHERE status = 'running'
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS workflow_runs_project
        ON workflow_runs (project_id, user_id, created_at)
      `);
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS workflow_run_executions (
          run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          visit TEXT NOT NULL,
          attempt INTEGER NOT NULL,
          status TEXT NOT NULL,
          output TEXT,
          error TEXT,
          data TEXT,
          started_at ${epoch} NOT NULL,
          finished_at ${epoch},
          PRIMARY KEY (run_id, node_id, visit, attempt)
        )
      `);
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS workflow_run_approvals (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          visit TEXT NOT NULL,
          attempt INTEGER NOT NULL,
          message TEXT NOT NULL,
          capture_response INTEGER NOT NULL,
          status TEXT NOT NULL,
          response TEXT,
          deadline ${epoch},
          created_at ${epoch} NOT NULL,
          answered_at ${epoch}
        )
      `);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS workflow_run_approvals_question
        ON workflow_run_approvals (run_id, node_id, visit, attempt)
      `);
    },
  },
  {
    // openspec factory-flaky-base-recheck: the re-run of an incident's failed
    // checks, and the tests found flaky with the issue of each.
    name: '202612282014_factory_flaky_recheck',
    async up() {
      await ctx().addColumn('factory_incidents', 'recheck', 'TEXT');
      await ctx().addColumn('factory_incidents', 'seen_sha', 'TEXT');
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS factory_flaky_tests (
          id TEXT PRIMARY KEY,
          repo TEXT NOT NULL,
          key TEXT NOT NULL,
          title TEXT NOT NULL,
          issue_number INTEGER,
          issue_url TEXT,
          times_seen INTEGER NOT NULL,
          last_seen_at TEXT NOT NULL,
          factory_id TEXT NOT NULL,
          pending TEXT,
          asked_at TEXT,
          first_asked_at TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS factory_flaky_tests_repo_key
        ON factory_flaky_tests (repo, key)
      `);
    },
  },
  {
    // Whether a member's sandboxes copy their work to a public repository.
    name: '202612282032_project_sandbox_public_backup',
    async up() {
      await ctx().addColumn('project_sandbox_settings', 'public_backup', 'INTEGER NOT NULL', '0');
    },
  },
  {
    // The runner a command was launched on and a watcher was armed on, which
    // alone act on it. Null on older rows: their thread's runner (`data-scope.ts`).
    name: '202612290536_background_work_runner',
    async up() {
      await ctx().addColumn('jobs', 'runner_id', 'TEXT');
      await ctx().addColumn('watchers', 'runner_id', 'TEXT');
    },
  },
  {
    // Each project runs on one runner, the one stored for it. A user's only
    // runner becomes their default, and the projects without a runner get their
    // owner's default. Who has several and chose none must choose.
    name: '202612290552_one_runner_per_project',
    async up() {
      const now = new Date().toISOString();
      const rows = await ctx().queryAll<{ userId: string; runnerId: string }>(sql`
        SELECT user_id AS "userId", MIN(id) AS "runnerId" FROM runners
        WHERE role = 'general' AND user_id IS NOT NULL
        GROUP BY user_id HAVING COUNT(*) = 1
      `);
      for (const { userId, runnerId } of rows) {
        await ctx().exec(sql`
          INSERT INTO user_profiles (id, user_id, general_runner_id, created_at, updated_at)
          SELECT ${nanoid()}, ${userId}, NULL, ${now}, ${now}
          WHERE NOT EXISTS (SELECT 1 FROM user_profiles WHERE user_id = ${userId})
        `);
        await ctx().exec(sql`
          UPDATE user_profiles SET general_runner_id = ${runnerId}, updated_at = ${now}
          WHERE user_id = ${userId}
        `);
      }
      await ctx().exec(sql`
        INSERT INTO project_runner_settings (project_id, updated_at)
        SELECT id, ${now} FROM projects
        WHERE id NOT IN (SELECT project_id FROM project_runner_settings)
      `);
      await ctx().exec(sql`
        UPDATE project_runner_settings SET updated_at = ${now}, dedicated_runner_id = (
          SELECT r.id FROM projects p
          JOIN user_profiles u ON u.user_id = p.user_id
          JOIN runners r ON r.id = u.general_runner_id AND r.user_id = p.user_id
          WHERE p.id = project_runner_settings.project_id AND r.role = 'general'
        )
        WHERE dedicated_runner_id IS NULL
      `);
    },
  },
  {
    // Openspec spawn-thread-on-another-runner: a thread an agent asked to start
    // on another of its owner's runners, until the owner answers on a card.
    name: '202612290731_thread_spawn_requests',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS thread_spawn_requests (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          title TEXT NOT NULL,
          prompt TEXT NOT NULL,
          mode TEXT NOT NULL,
          model TEXT NOT NULL,
          state TEXT NOT NULL,
          started_thread_id TEXT,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          answered_at TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS thread_spawn_requests_thread_state
        ON thread_spawn_requests (thread_id, state)
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS thread_spawn_requests_user_created
        ON thread_spawn_requests (user_id, created_at)
      `);
    },
  },
  {
    // The owner's control of a thread's follow-up queue: paused, and a message sent now.
    name: '202612301012_message_queue_control',
    async up() {
      await ctx().addColumn('threads', 'queue_paused', 'INTEGER NOT NULL', '0');
      await ctx().addColumn('message_queue', 'send_now', 'INTEGER NOT NULL', '0');
      await ctx().addColumn('message_queue', 'origin', 'TEXT');
    },
  },
  {
    // Why an automation run failed, which decides what its owner is offered.
    name: '202612302235_automation_run_failure_cause',
    async up() {
      await ctx().addColumn('automation_runs', 'failure_cause', 'TEXT');
    },
  },
  {
    // The runner templates this server built, the only ones it may delete.
    name: '202612310914_sandbox_templates',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS sandbox_templates (
          connection_id TEXT NOT NULL,
          ref TEXT NOT NULL,
          version TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (connection_id, ref)
        )
      `);
    },
  },
  {
    name: '202701010755_profile_thread_message_limits',
    async up() {
      await ctx().addColumn('user_profiles', 'thread_message_limits', 'TEXT');
    },
  },
  {
    // Openspec orchestrator-crew-wake: what an orchestrator's wake last saw of
    // the threads it started.
    name: '202701011133_thread_crews',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS thread_crews (
          thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
          seen TEXT NOT NULL DEFAULT '{}',
          wakes_left INTEGER NOT NULL,
          version INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_threads_parent ON threads (parent_thread_id)
      `);
    },
  },
  {
    name: '202701011156_profile_agent_thread_models',
    async up() {
      await ctx().addColumn('user_profiles', 'agent_thread_models', 'TEXT');
    },
  },
  {
    // Openspec auto-model-routing: the model of each level, and how each turn went.
    name: '202701020252_auto_model_levels_and_turns',
    async up() {
      await ctx().addColumn('user_profiles', 'auto_model_levels', 'TEXT');
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS auto_model_turns (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          message_id TEXT,
          user_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          model TEXT NOT NULL,
          level TEXT NOT NULL,
          reason TEXT NOT NULL,
          difficulty REAL,
          state TEXT NOT NULL,
          started_at TEXT NOT NULL,
          ended_at TEXT,
          cost_before REAL NOT NULL,
          cost REAL,
          tool_calls INTEGER,
          failed_tool_calls INTEGER,
          checks TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_auto_model_turns_thread
        ON auto_model_turns (thread_id, started_at)
      `);
    },
  },
  {
    name: '202701020705_pulse_tables',
    async up() {
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS pulse_settings (
          user_id TEXT PRIMARY KEY,
          thread_id TEXT,
          paused INTEGER NOT NULL DEFAULT 0,
          session_turn_count INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS pulse_index (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          project_id TEXT,
          project_name TEXT,
          title TEXT NOT NULL,
          status TEXT NOT NULL,
          summary TEXT NOT NULL,
          deep_link TEXT NOT NULL,
          meta_json TEXT,
          last_event_at TEXT NOT NULL,
          seen_at TEXT,
          resolved_at TEXT,
          updated_at TEXT NOT NULL
        )
      `);
      await ctx().exec(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS pulse_index_user_entity_uq
          ON pulse_index (user_id, entity_type, entity_id)
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_pulse_index_user_status
          ON pulse_index (user_id, status)
      `);
      await ctx().exec(sql`
        CREATE TABLE IF NOT EXISTS pulse_pending_events (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          event_kind TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          deliver_after TEXT NOT NULL,
          claimed_at TEXT,
          delivered_at TEXT
        )
      `);
      await ctx().exec(sql`
        CREATE INDEX IF NOT EXISTS idx_pulse_pending_user_deliver
          ON pulse_pending_events (user_id, delivered_at, deliver_after)
      `);
    },
  },
  {
    // Openspec auto-model-routing, D14: who judged each turn and what they said,
    // so a model of funny's own can later learn from how the turns went.
    name: '202701021012_auto_model_turn_judge',
    async up() {
      await ctx().addColumn('auto_model_turns', 'judge_model', 'TEXT');
      await ctx().addColumn('auto_model_turns', 'judge_version', 'TEXT');
      await ctx().addColumn('auto_model_turns', 'judge_level', 'TEXT');
      await ctx().addColumn('auto_model_turns', 'judge_ms', 'INTEGER');
      await ctx().addColumn('auto_model_turns', 'previous_level', 'TEXT');
    },
  },
];

/** The columns that held a token in clear, and the ones of its encrypted copy. */
const CLEAR_TOKEN_COLUMNS = [
  { table: 'runners', token: 'token', enc: 'token_enc' },
  { table: 'invite_links', token: 'token', enc: 'token_enc' },
  { table: 'user_profiles', token: 'runner_invite_token', enc: 'runner_invite_token_enc' },
] as const;

/**
 * Replace each token stored in clear with its hash and an encrypted copy
 * (`lib/stored-token.ts`). A row is changed in one statement and has a copy
 * afterwards, so a run that was cut short goes on where it stopped.
 */
export async function protectStoredTokens(
  db: Pick<ReturnType<typeof createMigrationContext>, 'exec' | 'queryAll'>,
): Promise<void> {
  for (const { table, token, enc } of CLEAR_TOKEN_COLUMNS) {
    const rows = await db.queryAll<{ id: string; token: string }>(
      sql.raw(
        `SELECT id, ${token} AS token FROM ${table} WHERE ${token} IS NOT NULL AND ${enc} IS NULL`,
      ),
    );
    for (const row of rows) {
      const stored = storeToken(row.token);
      await db.exec(sql`
        UPDATE ${sql.raw(table)}
        SET ${sql.raw(token)} = ${stored.tokenHash}, ${sql.raw(enc)} = ${stored.tokenEnc}
        WHERE id = ${row.id}
      `);
    }
  }

  // An approved enrollment keeps the bearer until the runner collects it; one
  // that was collected does not need it.
  await db.exec(sql`UPDATE runner_enrollments SET runner_token = NULL WHERE status = 'consumed'`);
  const staged = await db.queryAll<{ id: string; token: string }>(
    sql`SELECT id, runner_token AS token FROM runner_enrollments WHERE runner_token LIKE 'runner_%'`,
  );
  for (const row of staged) {
    await db.exec(
      sql`UPDATE runner_enrollments SET runner_token = ${encrypt(row.token)} WHERE id = ${row.id}`,
    );
  }
}

/**
 * Turn the memberships a local path created into plain paths. They are the
 * `viewer` rows (`member` until October 2026) with a path and no project grant:
 * every member added by a person has a grant (dual write, and
 * `backfillResourceGrants` before it).
 * Whoever still reaches the project through an organization keeps that access.
 */
export async function moveInheritedLocalPaths<ExecResult>(
  exec: (q: ReturnType<typeof sql>) => Promise<ExecResult>,
): Promise<void> {
  const inherited = sql`
    role IN ('viewer', 'member') AND local_path IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM resource_grants rg
      WHERE rg.subject_id = project_members.user_id
        AND rg.resource_type = 'project'
        AND rg.resource_id = project_members.project_id
    )`;
  await exec(sql`
    INSERT INTO project_local_paths (project_id, user_id, local_path)
    SELECT project_id, user_id, local_path FROM project_members WHERE ${inherited}
  `);
  await exec(sql`DELETE FROM project_members WHERE ${inherited}`);
}

/**
 * Let a `factory_pr_comments` row belong to a lane: `run_id` becomes nullable,
 * `lane_id` and `issue_number` are added, and a check requires exactly one
 * owner. SQLite cannot drop a NOT NULL nor add a check in place, so its table
 * is rebuilt (nothing references it); PostgreSQL alters it. Idempotent.
 */
async function makePrCommentsOwnedByRunOrLane(): Promise<void> {
  if (ctx().dialect === 'pg') {
    await ctx().exec(sql`ALTER TABLE factory_pr_comments ALTER COLUMN run_id DROP NOT NULL`);
    await ctx().addColumn('factory_pr_comments', 'lane_id', 'TEXT');
    await ctx().addColumn('factory_pr_comments', 'issue_number', 'INTEGER');
    await ctx().exec(sql`
      ALTER TABLE factory_pr_comments DROP CONSTRAINT IF EXISTS factory_pr_comments_one_owner
    `);
    await ctx().exec(sql`
      ALTER TABLE factory_pr_comments ADD CONSTRAINT factory_pr_comments_one_owner
      CHECK ((run_id IS NULL) <> (lane_id IS NULL))
    `);
    return;
  }
  const done = await ctx().queryOne<{ name: string }>(
    sql`SELECT name FROM pragma_table_info('factory_pr_comments') WHERE name = 'lane_id'`,
  );
  if (done) return;
  await ctx().exec(sql`
    CREATE TABLE factory_pr_comments_owned (
      id TEXT PRIMARY KEY,
      run_id TEXT,
      lane_id TEXT,
      factory_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      github_id TEXT NOT NULL,
      author TEXT NOT NULL,
      body TEXT NOT NULL,
      url TEXT NOT NULL,
      path TEXT,
      line INTEGER,
      review_state TEXT,
      created_at TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending',
      decision TEXT,
      reply TEXT,
      change TEXT,
      triage_thread_id TEXT,
      triage_started_at TEXT,
      triage_attempts INTEGER NOT NULL DEFAULT 0,
      round INTEGER,
      sent_at TEXT,
      sent_from_sha TEXT,
      addressed_sha TEXT,
      issue_number INTEGER,
      failure TEXT,
      updated_at TEXT NOT NULL,
      CHECK ((run_id IS NULL) <> (lane_id IS NULL))
    )
  `);
  await ctx().exec(sql`
    INSERT INTO factory_pr_comments_owned (
      id, run_id, factory_id, kind, github_id, author, body, url, path, line, review_state,
      created_at, state, decision, reply, change, triage_thread_id, triage_started_at,
      triage_attempts, round, sent_at, sent_from_sha, addressed_sha, failure, updated_at
    )
    SELECT
      id, run_id, factory_id, kind, github_id, author, body, url, path, line, review_state,
      created_at, state, decision, reply, change, triage_thread_id, triage_started_at,
      triage_attempts, round, sent_at, sent_from_sha, addressed_sha, failure, updated_at
    FROM factory_pr_comments
  `);
  await ctx().exec(sql`DROP TABLE factory_pr_comments`);
  await ctx().exec(sql`ALTER TABLE factory_pr_comments_owned RENAME TO factory_pr_comments`);
  await ctx().exec(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS factory_pr_comments_one
    ON factory_pr_comments (run_id, kind, github_id)
  `);
  await ctx().exec(sql`
    CREATE INDEX IF NOT EXISTS factory_pr_comments_run_state
    ON factory_pr_comments (run_id, state)
  `);
}

/**
 * Let an automation run have no thread. PostgreSQL alters the column; SQLite
 * cannot, so a nullable copy takes its place, as for `threads.project_id`.
 * Idempotent.
 */
async function makeAutomationRunsThreadNullable(): Promise<void> {
  if (ctx().dialect === 'pg') {
    await ctx().exec(sql`ALTER TABLE automation_runs ALTER COLUMN thread_id DROP NOT NULL`);
    return;
  }
  const column = await ctx().queryOne<{ required: number }>(
    sql`SELECT "notnull" AS required FROM pragma_table_info('automation_runs') WHERE name = 'thread_id'`,
  );
  if (!column?.required) return;

  // DROP COLUMN refuses an indexed one.
  await ctx().exec(sql`DROP INDEX IF EXISTS idx_automation_runs_thread`);
  await ctx().exec(sql`
    ALTER TABLE automation_runs
    ADD COLUMN thread_id_nullable TEXT REFERENCES threads(id) ON DELETE CASCADE
  `);
  await ctx().exec(sql`UPDATE automation_runs SET thread_id_nullable = thread_id`);
  await ctx().exec(sql`ALTER TABLE automation_runs DROP COLUMN thread_id`);
  await ctx().exec(sql`ALTER TABLE automation_runs RENAME COLUMN thread_id_nullable TO thread_id`);
  await ctx().exec(sql`CREATE INDEX idx_automation_runs_thread ON automation_runs (thread_id)`);
}

/**
 * Replace a NOT NULL `threads.project_id` with a nullable copy. Only SQLite
 * databases have one. Rebuilding the table would cascade into its messages
 * (foreign keys cannot be turned off inside the migration's transaction), and
 * `ALTER COLUMN … DROP NOT NULL` needs a newer SQLite than macOS ships.
 */
async function makeThreadsProjectIdNullable(): Promise<void> {
  if (ctx().dialect !== 'sqlite') return;
  const column = await ctx().queryOne<{ required: number }>(
    sql`SELECT "notnull" AS required FROM pragma_table_info('threads') WHERE name = 'project_id'`,
  );
  if (!column?.required) return;

  // The only indexes on the column; DROP COLUMN refuses an indexed one.
  await ctx().exec(sql`DROP INDEX IF EXISTS idx_threads_project_id`);
  await ctx().exec(sql`DROP INDEX IF EXISTS idx_threads_project`);
  await ctx().exec(sql`
    ALTER TABLE threads
    ADD COLUMN project_id_nullable TEXT REFERENCES projects(id) ON DELETE CASCADE
  `);
  await ctx().exec(sql`UPDATE threads SET project_id_nullable = project_id`);
  await ctx().exec(sql`ALTER TABLE threads DROP COLUMN project_id`);
  await ctx().exec(sql`ALTER TABLE threads RENAME COLUMN project_id_nullable TO project_id`);
  await ctx().exec(sql`CREATE INDEX idx_threads_project ON threads (project_id)`);
}

/**
 * Fill `factory_runs.issue_title` of the runs that have none from the title of
 * their implementing thread, `[Factory] #<issue> <issue title>` (cut at 200
 * characters, as the factory named it). Only the run's own threads count, and
 * only a title with that exact prefix: review and `thread: new` step threads
 * are named otherwise. Idempotent: it touches only rows still without a title.
 */
async function backfillFactoryRunIssueTitles(): Promise<void> {
  await ctx().exec(sql`
    UPDATE factory_runs SET issue_title = (
      SELECT NULLIF(TRIM(SUBSTR(t.title, LENGTH('[Factory] #' || factory_runs.issue_number || ' ') + 1)), '')
      FROM threads t
      WHERE factory_runs.thread_ids LIKE '%"' || t.id || '"%'
        AND t.title LIKE '[Factory] #' || factory_runs.issue_number || ' %'
      ORDER BY t.created_at
      LIMIT 1
    )
    WHERE issue_title IS NULL
      AND issue_number > 0
      AND thread_ids IS NOT NULL
  `);
}

/**
 * Backfill `resource_grants` + `projects.organization_id` from the legacy
 * membership tables (unified-rbac-grants, Phase 6). Idempotent via
 * `ON CONFLICT DO NOTHING`. Exported so the migration test can run it against a
 * seeded legacy DB without duplicating the SQL.
 *
 * Role mapping (legacy → canonical lattice):
 *   project_members.role: admin→admin, owner→owner, viewer→viewer, else→contributor
 *   thread_shares.level:  steer→contributor, else (view)→viewer
 * Org membership stays canonical in Better Auth `member` (design D1) — not copied.
 */
export async function backfillResourceGrants<ExecResult>(
  exec: (q: ReturnType<typeof sql>) => Promise<ExecResult>,
) {
  // project_members → project grants. `WHERE NOT EXISTS` keeps it idempotent and
  // avoids the INSERT…SELECT…ON CONFLICT parse ambiguity (rejected by SQLite).
  await exec(sql`
    INSERT INTO resource_grants
      (subject_id, resource_type, resource_id, role, granted_by, created_at)
    SELECT
      pm.user_id, 'project', pm.project_id,
      CASE pm.role
        WHEN 'admin' THEN 'admin'
        WHEN 'owner' THEN 'owner'
        WHEN 'viewer' THEN 'viewer'
        ELSE 'contributor'
      END,
      pm.user_id, pm.joined_at
    FROM project_members pm
    WHERE NOT EXISTS (
      SELECT 1 FROM resource_grants rg
      WHERE rg.subject_id = pm.user_id
        AND rg.resource_type = 'project'
        AND rg.resource_id = pm.project_id
    )
  `);

  // thread_shares → thread grants
  await exec(sql`
    INSERT INTO resource_grants
      (subject_id, resource_type, resource_id, role, granted_by, created_at)
    SELECT
      ts.shared_with_user_id, 'thread', ts.thread_id,
      CASE ts.level WHEN 'steer' THEN 'contributor' ELSE 'viewer' END,
      ts.shared_by_user_id, ts.created_at
    FROM thread_shares ts
    WHERE NOT EXISTS (
      SELECT 1 FROM resource_grants rg
      WHERE rg.subject_id = ts.shared_with_user_id
        AND rg.resource_type = 'thread'
        AND rg.resource_id = ts.thread_id
    )
  `);

  // team_projects → projects.organization_id (denormalize the org→project edge;
  // design D2). A project maps to at most one org in practice.
  await exec(sql`
    UPDATE projects
    SET organization_id = (
      SELECT team_id FROM team_projects WHERE team_projects.project_id = projects.id LIMIT 1
    )
    WHERE organization_id IS NULL
      AND EXISTS (SELECT 1 FROM team_projects WHERE team_projects.project_id = projects.id)
  `);
}

/**
 * Build `message_search_index`, the FTS5 trigram index of
 * `message_search_text` (SQLite only), and the triggers that keep it in step,
 * cascaded deletes included.
 *
 * The index names a row by an integer, and the implicit rowid of a table with
 * a TEXT primary key may change on VACUUM, so the table is made again with an
 * integer key (`id`). Only the index uses it: neither schema declares it.
 * `detail=none` keeps no positions: a match only says that a row holds the
 * trigrams, and search compares the text itself.
 *
 * Runs before the server listens: about 1.5 s per 100,000 messages.
 */
export async function indexMessageSearchText({
  exec,
}: Pick<ReturnType<typeof createMigrationContext>, 'exec'>): Promise<void> {
  await exec(sql`
    CREATE TABLE message_search_text_keyed (
      id INTEGER PRIMARY KEY,
      message_id TEXT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
      text TEXT NOT NULL
    )
  `);
  await exec(sql`
    INSERT INTO message_search_text_keyed (message_id, text)
    SELECT message_id, text FROM message_search_text
  `);
  await exec(sql`DROP TABLE message_search_text`);
  await exec(sql`ALTER TABLE message_search_text_keyed RENAME TO message_search_text`);

  await exec(sql`
    CREATE VIRTUAL TABLE message_search_index USING fts5(
      text, content='message_search_text', content_rowid='id', tokenize='trigram', detail=none
    )
  `);
  await exec(sql`INSERT INTO message_search_index (message_search_index) VALUES ('rebuild')`);

  await exec(sql`
    CREATE TRIGGER message_search_index_insert AFTER INSERT ON message_search_text BEGIN
      INSERT INTO message_search_index (rowid, text) VALUES (new.id, new.text);
    END
  `);
  await exec(sql`
    CREATE TRIGGER message_search_index_delete AFTER DELETE ON message_search_text BEGIN
      INSERT INTO message_search_index (message_search_index, rowid, text)
      VALUES ('delete', old.id, old.text);
    END
  `);
  await exec(sql`
    CREATE TRIGGER message_search_index_update AFTER UPDATE ON message_search_text
    WHEN old.text <> new.text OR old.id <> new.id BEGIN
      INSERT INTO message_search_index (message_search_index, rowid, text)
      VALUES ('delete', old.id, old.text);
      INSERT INTO message_search_index (rowid, text) VALUES (new.id, new.text);
    END
  `);
}

type SettingsRow = typeof factorySettings.$inferSelect;

/** The settings the override checks read. */
type OverrideField = keyof Omit<SettingsRow, 'id' | 'overriddenFields'>;

const OVERRIDE_CHECKS: ReadonlyArray<readonly [string, (row: OverrideRow) => boolean]> = [
  ['label', (r) => r.label !== 'ready-for-agent'],
  ['flowName', (r) => r.flowName !== 'issue-to-merge'],
  ['maxConcurrent', (r) => r.maxConcurrent !== 2],
  ['autoMerge', (r) => r.autoMerge !== 'low_risk'],
  ['sensitivePaths', (r) => Boolean(r.sensitivePaths && r.sensitivePaths !== '[]')],
  ['sizeGateEnabled', (r) => r.sizeGateEnabled === 1],
  ['maxLowRiskLines', (r) => r.maxLowRiskLines !== null && r.maxLowRiskLines !== 400],
  ['sizeIgnoredPaths', (r) => Boolean(r.sizeIgnoredPaths && r.sizeIgnoredPaths !== '[]')],
  [
    'approvalAdjustMaxLines',
    (r) => r.approvalAdjustMaxLines !== null && r.approvalAdjustMaxLines !== 0,
  ],
  ['stageLimits', (r) => Boolean(r.stageLimits && r.stageLimits !== '{}')],
  ['stepOverrides', (r) => Boolean(r.stepOverrides && r.stepOverrides !== '{}')],
  ['stageAgents', (r) => Boolean(r.stageAgents && r.stageAgents !== '{}')],
  [
    'batch',
    (r) =>
      (r.batchSize !== null && r.batchSize !== 5) ||
      (r.batchWaitMs !== null && r.batchWaitMs !== 60_000),
  ],
  ['dependencies', (r) => r.dependencies !== null && r.dependencies !== 'stack'],
  ['tooBig', (r) => r.tooBig !== null && r.tooBig !== 'ask'],
  ['commitSpecPath', (r) => Boolean(r.commitSpecPath)],
  ['holdPathsAwaitingApproval', (r) => r.holdPathsAwaitingApproval === 1],
  ['baseBranch', (r) => Boolean(r.baseBranch)],
  ['laneLabelPrefix', (r) => r.laneLabelPrefix !== null && r.laneLabelPrefix !== 'lane:'],
  ['laneBranchPrefix', (r) => r.laneBranchPrefix !== null && r.laneBranchPrefix !== 'lane/'],
  ['laneFinishBranch', (r) => Boolean(r.laneFinishBranch)],
];

/** Every field the override checks read, so the backfill selects only those columns. */
const OVERRIDE_FIELDS: readonly OverrideField[] = [
  'label',
  'flowName',
  'maxConcurrent',
  'autoMerge',
  'sensitivePaths',
  'sizeGateEnabled',
  'maxLowRiskLines',
  'sizeIgnoredPaths',
  'approvalAdjustMaxLines',
  'stageLimits',
  'stepOverrides',
  'stageAgents',
  'batchSize',
  'batchWaitMs',
  'dependencies',
  'tooBig',
  'commitSpecPath',
  'holdPathsAwaitingApproval',
  'baseBranch',
  'laneLabelPrefix',
  'laneBranchPrefix',
  'laneFinishBranch',
];

type OverrideRow = Pick<SettingsRow, OverrideField>;

function overriddenFieldsOfRow(row: OverrideRow): string[] {
  return OVERRIDE_CHECKS.flatMap(([field, check]) => (check(row) ? [field] : []));
}

/**
 * Reads and writes through the migration context, inside the migration's own
 * transaction. Through the app's `db` it used another PostgreSQL connection,
 * which waited on the lock the migration's ALTER TABLE holds while the
 * migration waited on it: the server hung at boot until Railway killed it.
 */
async function backfillFactoryOverriddenFields(): Promise<void> {
  const columns = getTableColumns(factorySettings);
  const selected = OVERRIDE_FIELDS.map((field) => `${columns[field].name} AS "${field}"`).join(
    ', ',
  );
  const rows = await ctx().queryAll<OverrideRow & { id: string }>(
    sql.raw(`SELECT id, ${selected} FROM factory_settings WHERE overridden_fields IS NULL`),
  );
  for (const row of rows) {
    const overridden = JSON.stringify(overriddenFieldsOfRow(row));
    await ctx().exec(
      sql`UPDATE factory_settings SET overridden_fields = ${overridden} WHERE id = ${row.id}`,
    );
  }
}

export async function autoMigrate() {
  await runMigrations(db, migrations, log, 'central-db', dbDialect);
}
