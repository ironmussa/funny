/**
 * Migration 079_project_runner_binding (project-runner-binding): runner roles,
 * the user's designated general runner, and per-project runner settings/grants.
 */
import { describe, test, expect } from 'bun:test';

import { sql } from 'drizzle-orm';

describe('079_project_runner_binding migration', () => {
  test('adds runner role, general runner and project runner tables', async () => {
    const { initDatabase } = await import('../../db/index.js');
    await initDatabase({ sqlitePath: ':memory:' });
    const { autoMigrate } = await import('../../db/migrate.js');
    await autoMigrate();
    const { db } = await import('../../db/index.js');

    const columns = (table: string) =>
      db.all<{ name: string }>(sql.raw(`PRAGMA table_info(${table})`)).map((c) => c.name);

    expect(columns('runners')).toContain('role');
    expect(columns('user_profiles')).toContain('general_runner_id');
    expect(columns('project_runner_settings')).toEqual(
      expect.arrayContaining(['project_id', 'dedicated_runner_id', 'github_token', 'updated_at']),
    );
    expect(columns('project_runner_grants')).toEqual(
      expect.arrayContaining(['project_id', 'runner_id', 'created_at']),
    );

    // Existing / new runners default to the general role.
    const now = new Date().toISOString();
    db.run(sql`
      INSERT INTO runners (id, name, hostname, token, registered_at, last_heartbeat_at)
      VALUES ('r1', 'r1', 'h1', 'tok', ${now}, ${now})
    `);
    const [row] = db.all<{ role: string }>(sql`SELECT role FROM runners WHERE id = 'r1'`);
    expect(row.role).toBe('general');

    // Migration is idempotent on re-run.
    await autoMigrate();
  });
});

describe('one_runner_per_project migration', () => {
  test('gives each project one runner, and leaves the choice to who has several', async () => {
    const { initDatabase } = await import('../../db/index.js');
    await initDatabase({ sqlitePath: ':memory:' });
    const { autoMigrate } = await import('../../db/migrate.js');
    await autoMigrate();
    const { db } = await import('../../db/index.js');

    const now = new Date().toISOString();
    const runner = (id: string, userId: string, role = 'general') =>
      db.run(sql`
        INSERT INTO runners (id, name, hostname, token, user_id, role, registered_at, last_heartbeat_at)
        VALUES (${id}, ${id}, ${id}, ${id}, ${userId}, ${role}, ${now}, ${now})
      `);
    const project = (id: string, userId: string) =>
      db.run(sql`
        INSERT INTO projects (id, name, path, user_id, created_at)
        VALUES (${id}, ${id}, ${`/${id}`}, ${userId}, ${now})
      `);
    const chosen = (userId: string, runnerId: string) =>
      db.run(sql`
        INSERT INTO user_profiles (id, user_id, general_runner_id, created_at, updated_at)
        VALUES (${`up-${userId}`}, ${userId}, ${runnerId}, ${now}, ${now})
      `);
    // One machine (and a sandbox), several with one chosen, several with none chosen.
    runner('one-r', 'one');
    runner('one-box', 'one', 'sandbox');
    project('one-p', 'one');
    runner('two-home', 'two');
    runner('two-dev', 'two');
    chosen('two', 'two-home');
    project('two-p', 'two');
    project('two-dev-p', 'two');
    db.run(sql`
      INSERT INTO project_runner_settings (project_id, dedicated_runner_id, updated_at)
      VALUES ('two-dev-p', 'two-dev', ${now})
    `);
    runner('many-a', 'many');
    runner('many-b', 'many');
    project('many-p', 'many');

    db.run(sql`DELETE FROM _migrations WHERE name LIKE '%_one_runner_per_project'`);
    await autoMigrate();

    const rows = db.all<{ id: string; runner: string | null }>(sql`
      SELECT project_id AS id, dedicated_runner_id AS runner FROM project_runner_settings
    `);
    expect(Object.fromEntries(rows.map((row) => [row.id, row.runner]))).toEqual({
      'one-p': 'one-r',
      'two-p': 'two-home',
      'two-dev-p': 'two-dev',
      'many-p': null,
    });
    const profiles = db.all<{ user: string; runner: string | null }>(sql`
      SELECT user_id AS user, general_runner_id AS runner FROM user_profiles
    `);
    expect(Object.fromEntries(profiles.map((row) => [row.user, row.runner]))).toEqual({
      one: 'one-r',
      two: 'two-home',
    });
  });
});
