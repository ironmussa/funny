/**
 * In-memory SQLite database for shared repository tests.
 * Mirrors the runtime test-db helper but lives within the shared package.
 */
import { Database } from 'bun:sqlite';

import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/bun-sqlite';

import { dbAll, dbGet, dbRun } from '../../db/connection.js';
import * as schema from '../../db/schema.sqlite.js';

export function createTestDb() {
  const sqlite = new Database(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');

  const testDb = drizzle(sqlite, { schema });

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
      worktree_cleanup TEXT,
      created_at TEXT NOT NULL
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
    CREATE TABLE IF NOT EXISTS threads (
      id TEXT PRIMARY KEY,
      project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL DEFAULT '',
      is_scratch INTEGER NOT NULL DEFAULT 0,
      read_only INTEGER NOT NULL DEFAULT 0,
      tool_policy TEXT,
      queue_paused INTEGER NOT NULL DEFAULT 0,
      stage_environment TEXT,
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
      model TEXT NOT NULL DEFAULT 'sonnet',
      initial_prompt TEXT,
      source TEXT NOT NULL DEFAULT 'web',
      external_request_id TEXT,
      parent_thread_id TEXT,
      design_id TEXT,
      agent_template_id TEXT,
      agent_template_copy TEXT,
      template_variables TEXT,
      file_checkpointing_enabled INTEGER NOT NULL DEFAULT 0,
      accepts_thread_messages INTEGER NOT NULL DEFAULT 0,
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
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    )
  `);

  testDb.run(sql`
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
    CREATE TABLE IF NOT EXISTS message_search_text (
      message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      text TEXT NOT NULL
    )
  `);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS tool_calls (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      input TEXT,
      output TEXT,
      author TEXT,
      parent_tool_call_id TEXT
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
    CREATE TABLE IF NOT EXISTS thread_comments (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'user',
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS thread_shares (
      thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      shared_with_user_id TEXT NOT NULL,
      shared_by_user_id TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'view',
      created_at TEXT NOT NULL,
      PRIMARY KEY (thread_id, shared_with_user_id)
    )
  `);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS team_projects (
      id TEXT PRIMARY KEY,
      team_id TEXT NOT NULL,
      project_id TEXT NOT NULL
    )
  `);

  testDb.run(sql`
    CREATE TABLE IF NOT EXISTS watchers (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      runner_id TEXT,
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
      runner_id TEXT,
      command TEXT NOT NULL,
      cwd TEXT,
      label TEXT,
      pid INTEGER,
      log_path TEXT NOT NULL,
      exit_path TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'command',
      status TEXT NOT NULL DEFAULT 'running',
      exit_code INTEGER,
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);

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

  return { db: testDb, sqlite, schema, dbAll, dbGet, dbRun };
}

export function seedProject(db: any, overrides: Partial<typeof schema.projects.$inferInsert> = {}) {
  const project = {
    id: overrides.id ?? 'p1',
    name: overrides.name ?? 'Test Project',
    path: overrides.path ?? '/tmp/test-repo',
    userId: overrides.userId ?? 'user-1',
    organizationId: overrides.organizationId ?? null,
    createdAt: overrides.createdAt ?? new Date().toISOString(),
  };
  db.insert(schema.projects).values(project).run();
  return project;
}

export function seedThread(db: any, overrides: Partial<typeof schema.threads.$inferInsert> = {}) {
  const thread = {
    id: 't1',
    projectId: 'p1',
    userId: 'user-1',
    title: 'Test Thread',
    mode: 'local',
    status: 'pending',
    stage: 'backlog',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
  db.insert(schema.threads).values(thread).run();
  return thread;
}

export function seedMessage(db: any, overrides: Partial<typeof schema.messages.$inferInsert> = {}) {
  const message = {
    id: overrides.id ?? 'm1',
    threadId: overrides.threadId ?? 't1',
    role: overrides.role ?? 'user',
    content: overrides.content ?? 'Hello world',
    timestamp: overrides.timestamp ?? new Date().toISOString(),
  };
  db.insert(schema.messages).values(message).run();
  return message;
}

export function seedToolCall(
  db: any,
  overrides: Partial<typeof schema.toolCalls.$inferInsert> = {},
) {
  const toolCall = {
    id: overrides.id ?? 'tc1',
    messageId: overrides.messageId ?? 'm1',
    name: overrides.name ?? 'Read',
    input: overrides.input ?? '{"file":"test.ts"}',
    output: overrides.output ?? null,
  };
  db.insert(schema.toolCalls).values(toolCall).run();
  return toolCall;
}
