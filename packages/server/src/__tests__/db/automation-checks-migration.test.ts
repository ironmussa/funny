/**
 * Migration 202612242114_automation_checks: a run may have no thread, and the runs that
 * exist keep theirs.
 */
import { describe, expect, test } from 'bun:test';

import { sql } from 'drizzle-orm';

describe('202612242114_automation_checks migration', () => {
  test('existing runs keep their thread, and a run without one is accepted', async () => {
    const { initDatabase } = await import('../../db/index.js');
    await initDatabase({ sqlitePath: ':memory:' });
    const { autoMigrate } = await import('../../db/migrate.js');
    await autoMigrate();
    const { db } = await import('../../db/index.js');
    const runs = () =>
      db.all<{ id: string; thread_id: string | null; summary: string | null }>(
        sql`SELECT id, thread_id, summary FROM automation_runs ORDER BY id`,
      );
    const addRun = (id: string, threadId: string | null) =>
      db.run(sql`
        INSERT INTO automation_runs (id, automation_id, thread_id, summary, started_at)
        VALUES (${id}, 'a1', ${threadId}, ${`summary of ${id}`}, '2026-01-01')
      `);

    // The table as it was before the migration.
    db.run(sql`DROP TABLE automation_findings`);
    db.run(sql`DROP TABLE automation_runs`);
    db.run(sql`
      CREATE TABLE automation_runs (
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
    db.run(sql`CREATE INDEX idx_automation_runs_thread ON automation_runs (thread_id)`);
    db.run(sql`PRAGMA foreign_keys = ON`);
    db.run(sql`
      INSERT INTO projects (id, name, path, user_id, created_at)
      VALUES ('p1', 'Project', '/p1', 'u1', '2026-01-01')
    `);
    db.run(sql`
      INSERT INTO threads (id, project_id, user_id, title, mode, created_at)
      VALUES ('t1', 'p1', 'u1', 'Title', 'local', '2026-01-01')
    `);
    db.run(sql`
      INSERT INTO automations (id, project_id, user_id, name, prompt, schedule, created_at, updated_at)
      VALUES ('a1', 'p1', 'u1', 'Nightly', 'look', '0 3 * * *', '2026-01-01', '2026-01-01')
    `);
    addRun('r1', 't1');
    expect(() => addRun('r0', null)).toThrow();

    const rerun = async () => {
      db.run(sql`DELETE FROM _migrations WHERE name = '202612242114_automation_checks'`);
      await autoMigrate();
    };
    await rerun();

    addRun('r2', null);
    expect(runs()).toEqual([
      { id: 'r1', thread_id: 't1', summary: 'summary of r1' },
      { id: 'r2', thread_id: null, summary: 'summary of r2' },
    ]);
    expect(() => addRun('r3', 'missing')).toThrow();

    // Idempotent, and deleting a thread still deletes only its runs.
    await rerun();
    db.run(sql`DELETE FROM threads WHERE id = 't1'`);
    expect(runs().map((run) => run.id)).toEqual(['r2']);
  });

  test('issues: an automation and a finding that exist open no issue', async () => {
    const { initDatabase, db } = await import('../../db/index.js');
    await initDatabase({ sqlitePath: ':memory:' });
    const { autoMigrate } = await import('../../db/migrate.js');
    await autoMigrate();
    for (const column of ['issues_config', 'permanent_issue', 'permanent_issue_asked_at']) {
      db.run(sql.raw(`ALTER TABLE automations DROP COLUMN ${column}`));
    }
    for (const column of ['issue_number', 'issue_url', 'issue_asked_at', 'dismissed_reason']) {
      db.run(sql.raw(`ALTER TABLE automation_findings DROP COLUMN ${column}`));
    }
    db.run(sql`
      INSERT INTO projects (id, name, path, user_id, created_at)
      VALUES ('p1', 'Project', '/p1', 'u1', '2026-01-01')
    `);
    db.run(sql`
      INSERT INTO automations (id, project_id, user_id, name, prompt, schedule, created_at, updated_at)
      VALUES ('a1', 'p1', 'u1', 'Nightly', 'look', '0 3 * * *', '2026-01-01', '2026-01-01')
    `);
    db.run(sql`
      INSERT INTO automation_findings (automation_id, key, content, first_seen_at, last_seen_at)
      VALUES ('a1', 'k', 'text', '2026-01-01', '2026-01-01')
    `);
    db.run(sql`DELETE FROM _migrations WHERE name = '202612242133_automation_issues'`);
    await autoMigrate();
    expect(db.all(sql`SELECT issues_config, permanent_issue FROM automations`)).toEqual([
      { issues_config: null, permanent_issue: null },
    ]);
    expect(
      db.all(sql`SELECT content, issue_number, dismissed_reason FROM automation_findings`),
    ).toEqual([{ content: 'text', issue_number: null, dismissed_reason: null }]);
  });

  test('repository: an automation and a run that exist stay as they were', async () => {
    const { initDatabase, db } = await import('../../db/index.js');
    await initDatabase({ sqlitePath: ':memory:' });
    const { autoMigrate } = await import('../../db/migrate.js');
    await autoMigrate();
    db.run(sql`DROP INDEX automations_repo_automation`);
    for (const column of [
      'repo_automation_id',
      'approved_check',
      'skill_config',
      'definition_version',
      'definition_commit',
      'pending_definition_id',
      'pending_pull_request',
    ]) {
      db.run(sql.raw(`ALTER TABLE automations DROP COLUMN ${column}`));
    }
    db.run(sql`DROP TABLE repo_automations`);
    db.run(sql`DROP TABLE repo_automation_syncs`);
    db.run(sql`
      INSERT INTO projects (id, name, path, user_id, created_at)
      VALUES ('p1', 'Project', '/p1', 'u1', '2026-01-01')
    `);
    for (const id of ['a1', 'a2']) {
      db.run(sql`
        INSERT INTO automations (id, project_id, user_id, name, prompt, schedule, created_at, updated_at)
        VALUES (${id}, 'p1', 'u1', 'Nightly', 'look', '0 3 * * *', '2026-01-01', '2026-01-01')
      `);
    }
    const rerun = async () => {
      db.run(sql`DELETE FROM _migrations WHERE name = '202612242330_repo_automations'`);
      await autoMigrate();
    };
    await rerun();
    await rerun();
    expect(db.all(sql`SELECT id, source, repo_automation_id FROM automations`)).toEqual([
      { id: 'a1', source: 'ui', repo_automation_id: null },
      { id: 'a2', source: 'ui', repo_automation_id: null },
    ]);
    // One automation per definition.
    db.run(sql`UPDATE automations SET repo_automation_id = 'd' WHERE id = 'a1'`);
    expect(() =>
      db.run(sql`UPDATE automations SET repo_automation_id = 'd' WHERE id = 'a2'`),
    ).toThrow();
  });

  test('workspace: what exists runs in a worktree, and its runs left nothing to remove', async () => {
    const { initDatabase, db } = await import('../../db/index.js');
    await initDatabase({ sqlitePath: ':memory:' });
    const { autoMigrate } = await import('../../db/migrate.js');
    await autoMigrate();
    db.run(sql`ALTER TABLE automations DROP COLUMN runs_in`);
    db.run(sql`ALTER TABLE automation_runs DROP COLUMN workspace_cleared_at`);
    db.run(sql`
      INSERT INTO projects (id, name, path, user_id, created_at)
      VALUES ('p1', 'Project', '/p1', 'u1', '2026-01-01')
    `);
    db.run(sql`
      INSERT INTO automations (id, project_id, user_id, name, prompt, schedule, created_at, updated_at)
      VALUES ('a1', 'p1', 'u1', 'Nightly', 'look', '0 3 * * *', '2026-01-01', '2026-01-01')
    `);
    db.run(sql`
      INSERT INTO automation_runs (id, automation_id, started_at) VALUES ('r1', 'a1', '2026-01-01')
    `);
    db.run(sql`DELETE FROM _migrations WHERE name = '202612260517_automation_workspace'`);
    await autoMigrate();
    expect(db.all(sql`SELECT runs_in FROM automations`)).toEqual([{ runs_in: 'worktree' }]);
    expect(db.all(sql`SELECT workspace_cleared_at FROM automation_runs`)).toEqual([
      { workspace_cleared_at: '2026-01-01' },
    ]);
  });
});
