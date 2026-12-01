/**
 * In-memory SQLite database for server package tests.
 *
 * `createTestDb()` hands out a fresh copy of a database built by the server's
 * real migrations (`autoMigrate` in `db/migrate.ts`), so tests run against the
 * tables the server has. The migrated database is built once per change of the
 * migration sources, by `test-db-template.ts` in a subprocess, and kept as a
 * snapshot in `<tmpdir>/funny-server-test-db/`; each call clones it in memory.
 * Deleting that directory makes the next call rebuild it.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/bun-sqlite';

import type { AppDatabase } from '../../db/index.js';
import * as schema from '../../db/schema.js';

/** Where the migrated snapshots live; one file per key. */
export const TEST_DB_TEMPLATE_DIR = join(tmpdir(), 'funny-server-test-db');

const GENERATOR = join(import.meta.dir, 'test-db-template.ts');

/** The files whose content decides the migrated schema. */
const MIGRATION_SOURCES = [
  join(import.meta.dir, '../../db/migrate.ts'),
  join(import.meta.dir, '../../../../shared/src/db/migrate.ts'),
  GENERATOR,
];

function templatePath(): string {
  const hash = createHash('sha256').update(Bun.version);
  for (const file of MIGRATION_SOURCES) hash.update(readFileSync(file));
  return join(TEST_DB_TEMPLATE_DIR, `${hash.digest('hex').slice(0, 32)}.sqlite`);
}

function buildTemplate(path: string): void {
  // The snapshot is SQLite whatever database the test process is pointed at.
  const { DATABASE_URL: _ignored, ...env } = process.env;
  const result = Bun.spawnSync([process.execPath, GENERATOR, path], {
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (result.exitCode !== 0 || !existsSync(path)) {
    throw new Error(
      `could not build the migrated test database at ${path} (exit ${result.exitCode}):\n` +
        `${result.stderr.toString()}${result.stdout.toString()}`,
    );
  }
}

let template: Uint8Array | null = null;

/** The migrated database's bytes, built on a miss and read once per test file. */
function migratedTemplate(): Uint8Array {
  if (template) return template;
  const path = templatePath();
  if (!existsSync(path)) buildTemplate(path);
  template = readFileSync(path);
  return template;
}

/**
 * A fresh in-memory database with the schema the server's migrations build,
 * foreign keys on. Every call returns an independent database.
 */
export function createTestDb() {
  if (process.env.FUNNY_TEST_DB === 'handwritten') return createHandWrittenTestDb();
  const sqlite = Database.deserialize(migratedTemplate());
  // `PRAGMA foreign_keys` belongs to the connection, not the file: set it again.
  sqlite.exec('PRAGMA foreign_keys = ON');
  return { db: drizzle(sqlite, { schema }), sqlite, schema };
}

/**
 * The hand-written schema `createTestDb()` used before it cloned the migrated
 * one, kept only to time both (`FUNNY_TEST_DB=handwritten`). Removed in the
 * second step of openspec change `server-test-db-migrated`.
 */
function createHandWrittenTestDb() {
  const sqlite = new Database(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');

  const testDb = drizzle(sqlite, { schema });

  // ── Shared tables ──────────────────────────────────────────

  testDb.run(sql`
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
      origin TEXT NOT NULL DEFAULT 'user',
      effects TEXT,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      updated_at TEXT NOT NULL
    )
  `);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      path TEXT NOT NULL,
      color TEXT,
      follow_up_mode TEXT NOT NULL DEFAULT 'interrupt',
      fast_mode INTEGER NOT NULL DEFAULT 0,
      redirect_checks INTEGER NOT NULL DEFAULT 1,
      default_provider TEXT,
      default_model TEXT,
      default_effort TEXT,
      default_mode TEXT,
      default_permission_mode TEXT,
      default_branch TEXT,
      urls TEXT,
      system_prompt TEXT,
      launcher_url TEXT,
      user_id TEXT NOT NULL DEFAULT '',
      organization_id TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      memory_enabled INTEGER NOT NULL DEFAULT 0,
      default_agent_template_id TEXT,
      closed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )
  `);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS threads (
      id TEXT PRIMARY KEY,
      project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL DEFAULT '',
      created_by TEXT,
      title TEXT NOT NULL,
      mode TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'claude',
      permission_mode TEXT NOT NULL DEFAULT 'autoEdit',
      status TEXT NOT NULL DEFAULT 'pending',
      branch TEXT,
      base_branch TEXT,
      worktree_path TEXT,
      session_id TEXT,
      cost REAL NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,
      pinned INTEGER NOT NULL DEFAULT 0,
      stage TEXT NOT NULL DEFAULT 'backlog',
      model TEXT NOT NULL DEFAULT 'opus',
      initial_prompt TEXT,
      source TEXT NOT NULL DEFAULT 'web',
      external_request_id TEXT,
      parent_thread_id TEXT,
      design_id TEXT,
      agent_template_id TEXT,
      template_variables TEXT,
      runtime TEXT NOT NULL DEFAULT 'local',
      container_url TEXT,
      container_name TEXT,
      init_tools TEXT,
      init_cwd TEXT,
      init_slash_commands TEXT,
      runner_id TEXT,
      merged_at TEXT,
      context_recovery_reason TEXT,
      agent_profile_id TEXT,
      agent_profile_name TEXT,
      agent_profile_provider TEXT,
      file_checkpointing_enabled INTEGER NOT NULL DEFAULT 0,
      is_scratch INTEGER NOT NULL DEFAULT 0,
      read_only INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT '',
      completed_at TEXT
    )
  `);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS thread_sessions (
      thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL,
      PRIMARY KEY (thread_id, session_id)
    )
  `);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      images TEXT,
      model TEXT,
      permission_mode TEXT,
      effort TEXT,
      author TEXT,
      timestamp TEXT NOT NULL
    )
  `);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS tool_calls (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      input TEXT,
      output TEXT,
      author TEXT
    )
  `);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS pipelines (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      review_model TEXT NOT NULL DEFAULT 'opus',
      fix_model TEXT NOT NULL DEFAULT 'opus',
      max_iterations INTEGER NOT NULL DEFAULT 10,
      precommit_fix_enabled INTEGER NOT NULL DEFAULT 0,
      precommit_fix_model TEXT NOT NULL DEFAULT 'opus',
      precommit_fix_max_iterations INTEGER NOT NULL DEFAULT 3,
      reviewer_prompt TEXT,
      corrector_prompt TEXT,
      precommit_fixer_prompt TEXT,
      commit_message_prompt TEXT,
      test_enabled INTEGER NOT NULL DEFAULT 0,
      test_command TEXT,
      test_fix_enabled INTEGER NOT NULL DEFAULT 0,
      test_fix_model TEXT NOT NULL DEFAULT 'opus',
      test_fix_max_iterations INTEGER NOT NULL DEFAULT 3,
      test_fixer_prompt TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);

  testDb.run(sql`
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
      reviewer_thread_id TEXT,
      fixer_thread_id TEXT,
      precommit_iteration INTEGER,
      hook_name TEXT,
      hook_error TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT
    )
  `);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS thread_events (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS stage_history (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      from_stage TEXT,
      to_stage TEXT NOT NULL,
      changed_at TEXT NOT NULL
    )
  `);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS user_profiles (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE,
      git_name TEXT,
      git_email TEXT,
      provider_keys TEXT,
      active_builtin_providers TEXT,
      runner_invite_token TEXT,
      runner_invite_token_expires_at TEXT,
      runner_invite_token_used_at TEXT,
      general_runner_id TEXT,
      setup_completed INTEGER NOT NULL DEFAULT 0,
      default_editor TEXT,
      use_internal_editor INTEGER,
      terminal_shell TEXT,
      tool_permissions TEXT,
      theme TEXT,
      utility_model TEXT,
      thread_recap_enabled INTEGER NOT NULL DEFAULT 1,
      thread_recap_min_absence_minutes INTEGER NOT NULL DEFAULT 5,
      desktop_tools_enabled INTEGER NOT NULL DEFAULT 0,
      desktop_frames_enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS team_projects (
      team_id TEXT NOT NULL,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (team_id, project_id)
    )
  `);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS instance_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);

  testDb.run(sql`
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

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS project_agent_profile_bindings (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      profile_id TEXT NOT NULL REFERENCES agent_execution_profiles(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, user_id)
    )
  `);

  // ── Server-only tables ─────────────────────────────────────

  testDb.run(sql`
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
      public_media_url TEXT,
      role TEXT NOT NULL DEFAULT 'general',
      thread_id TEXT,
      active_thread_ids TEXT NOT NULL DEFAULT '[]',
      registered_at TEXT NOT NULL,
      last_heartbeat_at TEXT NOT NULL
    )
  `);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS thread_sandboxes (
      thread_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      sandbox_id TEXT,
      runner_id TEXT,
      size_id TEXT NOT NULL,
      repo_url TEXT,
      llm_token_hash TEXT,
      runner_link TEXT,
      state TEXT NOT NULL,
      error TEXT,
      generation INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);

  testDb.run(sql`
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

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS project_sandbox_settings (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      size_id TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'local',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, user_id)
    )
  `);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS factory_settings (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      label TEXT NOT NULL DEFAULT 'ready-for-agent',
      flow_name TEXT NOT NULL DEFAULT 'issue-to-merge',
      max_concurrent INTEGER NOT NULL DEFAULT 2,
      blocked_reason TEXT,
      mode TEXT NOT NULL DEFAULT 'manual',
      auto_merge TEXT NOT NULL DEFAULT 'low_risk',
      sensitive_paths TEXT,
      max_low_risk_lines INTEGER,
      approval_adjust_max_lines INTEGER,
      hold_paths_awaiting_approval INTEGER,
      size_gate_enabled INTEGER,
      base_branch TEXT,
      lane_label_prefix TEXT,
      lane_branch_prefix TEXT,
      lane_finish_branch TEXT,
      size_ignored_paths TEXT,
      stage_limits TEXT,
      batch_size INTEGER,
      batch_wait_ms INTEGER,
      dependencies TEXT,
      too_big TEXT,
      spec_stage INTEGER,
      commit_spec_path TEXT,
      step_overrides TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  testDb.run(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS factory_settings_project_user ON factory_settings (project_id, user_id)`,
  );
  testDb.run(sql`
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
  testDb.run(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS project_secrets_scope_name ON project_secrets (project_id, scope, user_id, name)`,
  );
  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS factory_runs (
      id TEXT PRIMARY KEY,
      factory_id TEXT NOT NULL REFERENCES factory_settings(id) ON DELETE CASCADE,
      issue_number INTEGER NOT NULL,
      pr_url TEXT,
      state TEXT NOT NULL DEFAULT 'queued',
      current_step TEXT,
      thread_ids TEXT,
      launch_started_at TEXT,
      started_at TEXT NOT NULL,
      completed_at TEXT,
      source TEXT NOT NULL DEFAULT 'label',
      flow_name TEXT,
      queue_order INTEGER,
      wait_reason TEXT,
      admitted_at TEXT,
      flow_steps TEXT,
      failure_reason TEXT,
      metrics TEXT,
      regression_proof TEXT,
      review_verdicts TEXT,
      risk TEXT,
      triage TEXT,
      flow_source TEXT,
      flow_commit TEXT,
      step_options TEXT,
      regenerate_node TEXT,
      integration_pending_at TEXT,
      stacked_on TEXT,
      merge_approval TEXT,
      risk_waiver TEXT,
      role_threads TEXT,
      spec TEXT,
      hold TEXT,
      issue_title TEXT,
      trigger_id TEXT,
      trigger_name TEXT,
      inputs TEXT,
      base_branch TEXT,
      lane TEXT,
      merge_sha TEXT,
      requested_route TEXT
    )
  `);
  testDb.run(sql`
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
      sync_turn_at TEXT,
      sync_attempts INTEGER NOT NULL DEFAULT 0,
      sync_started_at TEXT,
      sync_error TEXT,
      last_synced_base_sha TEXT,
      last_synced_at TEXT,
      finish_pr_number INTEGER,
      finish_state TEXT NOT NULL DEFAULT 'idle',
      finish_into TEXT,
      finish_from TEXT,
      finish_thread_id TEXT,
      finish_turn_at TEXT,
      finish_attempts INTEGER NOT NULL DEFAULT 0,
      finish_started_at TEXT,
      finish_error TEXT,
      base_branch TEXT,
      finish_branch TEXT,
      conflicts TEXT,
      conflicts_checked_at TEXT,
      conflicts_note TEXT
    )
  `);
  testDb.run(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS factory_lanes_factory_name ON factory_lanes (factory_id, name)`,
  );
  testDb.run(sql`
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
  testDb.run(sql`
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
  testDb.run(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS factory_incidents_one_open
    ON factory_incidents (repo, base_branch)
    WHERE state <> 'closed'
  `);
  testDb.run(sql`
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
  testDb.run(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS factory_approval_requests_one_pending
    ON factory_approval_requests (run_id)
    WHERE state = 'pending'
  `);
  testDb.run(sql`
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
  testDb.run(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS factory_batches_one_active
    ON factory_batches (repo, base_branch)
    WHERE ended_at IS NULL
  `);
  testDb.run(sql`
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
  testDb.run(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS factory_flow_setups_one_open
    ON factory_flow_setups (project_id, user_id, flow_name)
    WHERE state NOT IN ('committed', 'discarded', 'failed')
  `);
  testDb.run(sql`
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
  testDb.run(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS factory_runs_one_active_per_issue
    ON factory_runs (factory_id, issue_number)
    WHERE issue_number > 0 AND state NOT IN ('merged', 'no_change', 'failed', 'stopped')
  `);
  testDb.run(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS factory_runs_one_active_per_trigger
    ON factory_runs (factory_id, trigger_id)
    WHERE trigger_id IS NOT NULL
      AND state IN ('requested', 'queued', 'triaging', 'working', 'pr_open', 'waiting_ci', 'fixing', 'reviewing', 'merging')
  `);
  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS workflow_node_executions (
      run_id TEXT NOT NULL REFERENCES factory_runs(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      visit TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      status TEXT NOT NULL,
      output TEXT,
      error TEXT,
      data TEXT,
      started_at INTEGER NOT NULL,
      finished_at INTEGER,
      PRIMARY KEY (run_id, node_id, visit, attempt)
    )
  `);
  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS workflow_concurrency_leases (
      group_key TEXT NOT NULL,
      holder TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      acquired_at INTEGER NOT NULL,
      PRIMARY KEY (group_key, holder)
    )
  `);
  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS workflow_concurrency_waiters (
      group_key TEXT NOT NULL,
      holder TEXT NOT NULL,
      slot_limit INTEGER NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0,
      requested_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      batch_max INTEGER,
      batch_wait_ms INTEGER,
      input TEXT,
      leader TEXT,
      outcome TEXT,
      PRIMARY KEY (group_key, holder)
    )
  `);

  testDb.run(sql`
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

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS runner_project_assignments (
      runner_id TEXT NOT NULL REFERENCES runners(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      local_path TEXT NOT NULL,
      assigned_at TEXT NOT NULL,
      PRIMARY KEY (runner_id, project_id)
    )
  `);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS project_runner_settings (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      dedicated_runner_id TEXT,
      github_token TEXT,
      updated_at TEXT NOT NULL
    )
  `);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS project_runner_grants (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      runner_id TEXT NOT NULL REFERENCES runners(id) ON DELETE CASCADE,
      granted_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (project_id, runner_id)
    )
  `);

  // Routing-policy version (runner-scope.ts); seeded like migration 092.
  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS runner_policy_version (
      id INTEGER PRIMARY KEY,
      version INTEGER NOT NULL
    )
  `);
  testDb.run(sql`INSERT INTO runner_policy_version (id, version) VALUES (1, 0)`);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS project_members (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member',
      local_path TEXT,
      joined_at TEXT NOT NULL,
      PRIMARY KEY (project_id, user_id)
    )
  `);

  testDb.run(sql`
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

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS project_member_config (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      local_path TEXT,
      joined_at TEXT NOT NULL,
      PRIMARY KEY (project_id, user_id)
    )
  `);

  testDb.run(sql`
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

  testDb.run(sql`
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

  testDb.run(sql`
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

  return { db: testDb, sqlite, schema };
}

/**
 * Install a fresh in-memory SQLite database as the server's `db`, as
 * `initDatabase({ sqlitePath: ':memory:' })` does, and return its raw
 * `bun:sqlite` handle for PRAGMA and plain SQL. Run `autoMigrate()` after it.
 */
export async function installMemoryDatabase(): Promise<Database> {
  const { createSqliteDatabase } = await import('@funny/shared/db/connection');
  const { setConnection } = await import('../../db/index.js');
  const connection = createSqliteDatabase({ mode: 'sqlite', path: ':memory:' });
  setConnection(connection);
  if (!connection.sqlite) throw new Error('the SQLite connection has no raw driver');
  return connection.sqlite;
}

// ── Seed helpers ────────────────────────────────────────────

/**
 * The database a seed writes to. Every database the tests hold has this type:
 * the `createTestDb()` handle, `createTestApp().db` and the server's `db`
 * singleton (a proxy that forwards to the installed Drizzle instance), so
 * tests pass whichever one they have, without a wrapper or a cast.
 */
type SeedDb = AppDatabase;

export function seedProject(
  db: SeedDb,
  overrides: Partial<typeof schema.projects.$inferInsert> = {},
) {
  const project = {
    id: overrides.id ?? 'test-project-1',
    name: overrides.name ?? 'Test Project',
    path: overrides.path ?? '/tmp/test-repo',
    userId: overrides.userId ?? 'user-1',
    organizationId: overrides.organizationId ?? null,
    urls: overrides.urls ?? null,
    sortOrder: overrides.sortOrder ?? 0,
    createdAt: overrides.createdAt ?? new Date().toISOString(),
  };
  db.insert(schema.projects).values(project).run();
  return project;
}

export function seedThread(
  db: SeedDb,
  overrides: Partial<typeof schema.threads.$inferInsert> = {},
) {
  const thread = {
    id: overrides.id ?? 'test-thread-1',
    projectId: overrides.projectId ?? 'test-project-1',
    userId: overrides.userId ?? 'user-1',
    title: overrides.title ?? 'Test Thread',
    mode: overrides.mode ?? 'local',
    status: overrides.status ?? 'pending',
    createdAt: overrides.createdAt ?? new Date().toISOString(),
    updatedAt: overrides.updatedAt ?? new Date().toISOString(),
    ...overrides,
  };
  db.insert(schema.threads).values(thread).run();
  return thread;
}

export function seedPipeline(
  db: SeedDb,
  overrides: Partial<typeof schema.pipelines.$inferInsert> = {},
) {
  const now = new Date().toISOString();
  const pipeline = {
    id: overrides.id ?? 'test-pipeline-1',
    projectId: overrides.projectId ?? 'test-project-1',
    userId: overrides.userId ?? 'user-1',
    name: overrides.name ?? 'Test Pipeline',
    enabled: overrides.enabled ?? 1,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    ...overrides,
  };
  db.insert(schema.pipelines).values(pipeline).run();
  return pipeline;
}

export function seedRunner(
  db: SeedDb,
  overrides: Partial<typeof schema.runners.$inferInsert> = {},
) {
  const now = new Date().toISOString();
  const runner = {
    id: overrides.id ?? 'test-runner-1',
    name: overrides.name ?? 'Test Runner',
    hostname: overrides.hostname ?? 'localhost',
    userId: overrides.userId ?? null,
    token: overrides.token ?? 'test-token-1',
    status: overrides.status ?? 'online',
    httpUrl: overrides.httpUrl ?? 'http://localhost:3002',
    registeredAt: overrides.registeredAt ?? now,
    lastHeartbeatAt: overrides.lastHeartbeatAt ?? now,
    ...overrides,
  };
  db.insert(schema.runners).values(runner).run();
  return runner;
}

export function seedRunnerProjectAssignment(
  db: SeedDb,
  overrides: {
    runnerId?: string;
    projectId?: string;
    localPath?: string;
  } = {},
) {
  const assignment = {
    runnerId: overrides.runnerId ?? 'test-runner-1',
    projectId: overrides.projectId ?? 'test-project-1',
    localPath: overrides.localPath ?? '/tmp/test-repo',
    assignedAt: new Date().toISOString(),
  };
  db.insert(schema.runnerProjectAssignments).values(assignment).run();
  return assignment;
}

export function seedTeamProject(
  db: SeedDb,
  overrides: { teamId?: string; projectId?: string } = {},
) {
  const tp = {
    teamId: overrides.teamId ?? 'org-1',
    projectId: overrides.projectId ?? 'test-project-1',
    createdAt: new Date().toISOString(),
  };
  db.insert(schema.teamProjects).values(tp).run();
  return tp;
}

export function seedMessage(
  db: SeedDb,
  overrides: Partial<typeof schema.messages.$inferInsert> = {},
) {
  const message = {
    id: overrides.id ?? 'test-msg-1',
    threadId: overrides.threadId ?? 'test-thread-1',
    role: overrides.role ?? 'user',
    content: overrides.content ?? 'Hello world',
    author: overrides.author ?? null,
    timestamp: overrides.timestamp ?? new Date().toISOString(),
  };
  db.insert(schema.messages).values(message).run();
  return message;
}

export function seedThreadEvent(
  db: SeedDb,
  overrides: {
    id?: string;
    threadId?: string;
    eventType?: string;
    data?: string;
    createdAt?: string;
  } = {},
) {
  const event = {
    id: overrides.id ?? crypto.randomUUID(),
    threadId: overrides.threadId ?? 'test-thread-1',
    eventType: overrides.eventType ?? 'status_change',
    data: overrides.data ?? '{}',
    createdAt: overrides.createdAt ?? new Date().toISOString(),
  };
  db.insert(schema.threadEvents).values(event).run();
  return event;
}

export function seedProjectMember(
  db: SeedDb,
  overrides: {
    projectId?: string;
    userId?: string;
    role?: string;
    localPath?: string | null;
  } = {},
) {
  const member = {
    projectId: overrides.projectId ?? 'test-project-1',
    userId: overrides.userId ?? 'user-1',
    role: overrides.role ?? 'member',
    localPath: overrides.localPath ?? null,
    joinedAt: new Date().toISOString(),
  };
  db.insert(schema.projectMembers).values(member).run();
  return member;
}

/**
 * Seed a Better Auth org membership (`member` row), creating the user and org
 * rows its foreign keys need when missing.
 */
export function seedOrgMember(
  db: SeedDb,
  overrides: { organizationId?: string; userId?: string; role?: string } = {},
) {
  const organizationId = overrides.organizationId ?? 'org-1';
  const userId = overrides.userId ?? 'user-1';
  const now = new Date().toISOString();
  db.insert(schema.organization)
    .values({ id: organizationId, name: organizationId, createdAt: now })
    .onConflictDoNothing()
    .run();
  db.insert(schema.user)
    .values({
      id: userId,
      name: userId,
      email: `${userId}@local.host`,
      emailVerified: false,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .run();
  const row = {
    id: `m-${organizationId}-${userId}`,
    organizationId,
    userId,
    role: overrides.role ?? 'member',
    createdAt: now,
  };
  db.insert(schema.member).values(row).run();
  return row;
}

export function seedResourceGrant(
  db: SeedDb,
  overrides: {
    subjectId?: string;
    resourceType?: string;
    resourceId?: string;
    role?: string;
    grantedBy?: string;
  } = {},
) {
  const grant = {
    subjectId: overrides.subjectId ?? 'user-1',
    resourceType: overrides.resourceType ?? 'thread',
    resourceId: overrides.resourceId ?? 'test-thread-1',
    role: overrides.role ?? 'viewer',
    grantedBy: overrides.grantedBy ?? 'owner-1',
    createdAt: new Date().toISOString(),
  };
  db.insert(schema.resourceGrants).values(grant).run();
  return grant;
}

export function seedMessageQueue(
  db: SeedDb,
  overrides: {
    id?: string;
    threadId?: string;
    content?: string;
    sortOrder?: number;
  } = {},
) {
  const entry = {
    id: overrides.id ?? crypto.randomUUID(),
    threadId: overrides.threadId ?? 'test-thread-1',
    content: overrides.content ?? 'Queued message',
    sortOrder: overrides.sortOrder ?? 0,
    createdAt: new Date().toISOString(),
  };
  db.insert(schema.messageQueue).values(entry).run();
  return entry;
}

export function seedStageHistory(
  db: SeedDb,
  overrides: {
    id?: string;
    threadId?: string;
    fromStage?: string | null;
    toStage?: string;
    changedAt?: string;
  } = {},
) {
  const row = {
    id: overrides.id ?? crypto.randomUUID(),
    threadId: overrides.threadId ?? 'test-thread-1',
    fromStage: overrides.fromStage ?? 'backlog',
    toStage: overrides.toStage ?? 'planning',
    changedAt: overrides.changedAt ?? new Date().toISOString(),
  };
  db.insert(schema.stageHistory).values(row).run();
  return row;
}

export function seedInviteLink(
  db: SeedDb,
  overrides: Partial<typeof schema.inviteLinks.$inferInsert> = {},
) {
  const link = {
    id: overrides.id ?? crypto.randomUUID(),
    organizationId: overrides.organizationId ?? 'org-acme',
    token: overrides.token ?? `token-${crypto.randomUUID()}`,
    role: overrides.role ?? 'member',
    createdBy: overrides.createdBy ?? 'admin-1',
    expiresAt: overrides.expiresAt ?? null,
    maxUses: overrides.maxUses ?? null,
    useCount: overrides.useCount ?? '0',
    revoked: overrides.revoked ?? '0',
    createdAt: overrides.createdAt ?? new Date().toISOString(),
    ...overrides,
  };
  db.insert(schema.inviteLinks).values(link).run();
  return link;
}

export function seedAutomation(
  db: SeedDb,
  overrides: Partial<typeof schema.automations.$inferInsert> = {},
) {
  const now = new Date().toISOString();
  const automation = {
    id: overrides.id ?? 'auto-1',
    projectId: overrides.projectId ?? 'test-project-1',
    userId: overrides.userId ?? 'user-1',
    name: overrides.name ?? 'Nightly Review',
    prompt: overrides.prompt ?? 'Review open PRs',
    schedule: overrides.schedule ?? '0 9 * * *',
    enabled: overrides.enabled ?? 1,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    ...overrides,
  };
  db.insert(schema.automations).values(automation).run();
  return automation;
}

export function seedAutomationRun(
  db: SeedDb,
  overrides: Partial<typeof schema.automationRuns.$inferInsert> = {},
) {
  const now = new Date().toISOString();
  const run = {
    id: overrides.id ?? 'run-1',
    automationId: overrides.automationId ?? 'auto-1',
    threadId: overrides.threadId ?? 'test-thread-1',
    status: overrides.status ?? 'completed',
    triageStatus: overrides.triageStatus ?? 'pending',
    startedAt: overrides.startedAt ?? now,
    completedAt: overrides.completedAt ?? now,
    ...overrides,
  };
  db.insert(schema.automationRuns).values(run).run();
  return run;
}

export function seedPipelineRun(
  db: SeedDb,
  overrides: Partial<typeof schema.pipelineRuns.$inferInsert> = {},
) {
  const now = new Date().toISOString();
  const run = {
    id: overrides.id ?? 'pipeline-run-1',
    pipelineId: overrides.pipelineId ?? 'test-pipeline-1',
    threadId: overrides.threadId ?? 'test-thread-1',
    status: overrides.status ?? 'running',
    createdAt: overrides.createdAt ?? now,
    ...overrides,
  };
  db.insert(schema.pipelineRuns).values(run).run();
  return run;
}

export function seedToolCall(
  db: SeedDb,
  overrides: {
    id?: string;
    messageId?: string;
    name?: string;
    input?: string;
    output?: string | null;
  } = {},
) {
  const row = {
    id: overrides.id ?? 'tc-1',
    messageId: overrides.messageId ?? 'test-msg-1',
    name: overrides.name ?? 'Write',
    input: overrides.input ?? JSON.stringify({ file_path: 'src/index.ts' }),
    output: overrides.output !== undefined ? overrides.output : null,
  };
  db.insert(schema.toolCalls).values(row).run();
  return row;
}

export function seedRunnerTask(
  db: SeedDb,
  overrides: {
    id?: string;
    runnerId?: string;
    threadId?: string;
    type?: string;
    status?: string;
    payload?: string;
  } = {},
) {
  const row = {
    id: overrides.id ?? 'task-1',
    runnerId: overrides.runnerId ?? 'test-runner-1',
    threadId: overrides.threadId ?? 'test-thread-1',
    type: overrides.type ?? 'start_agent',
    payload: overrides.payload ?? JSON.stringify({ threadId: 'test-thread-1' }),
    status: overrides.status ?? 'pending',
    createdAt: new Date().toISOString(),
  };
  db.insert(schema.runnerTasks).values(row).run();
  return row;
}
