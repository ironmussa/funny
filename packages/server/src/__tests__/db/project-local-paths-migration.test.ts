/**
 * Migration 196_project_local_paths (security audit 2026-12-21,
 * `server/project-manager/local-path-membership-outlives-org-access`): the
 * memberships a local path created become plain paths, and give no access.
 */
import { describe, expect, test } from 'bun:test';

import { sql } from 'drizzle-orm';

import { moveInheritedLocalPaths } from '../../db/migrate.js';
import { createTestDb, seedProject } from '../helpers/test-db.js';

describe('196_project_local_paths migration', () => {
  test('moves only the memberships a path created', async () => {
    const { db } = createTestDb();
    seedProject(db, { id: 'p1', userId: 'owner' });
    const member = (userId: string, role: string, path: string | null) =>
      db.run(sql`
        INSERT INTO project_members (project_id, user_id, role, local_path, joined_at)
        VALUES ('p1', ${userId}, ${role}, ${path}, '2026-12-01')
      `);
    member('inherited', 'viewer', '/home/inherited/p1');
    member('invited-viewer', 'viewer', '/home/invited/p1');
    member('viewer-without-path', 'viewer', null);
    member('inherited-member', 'member', '/home/inherited-member/p1');
    member('member', 'member', '/home/member/p1');
    member('admin', 'admin', '/home/admin/p1');
    db.run(sql`
      INSERT INTO resource_grants
        (subject_id, resource_type, resource_id, role, granted_by, created_at)
      VALUES ('invited-viewer', 'project', 'p1', 'viewer', 'owner', '2026-12-01'),
        ('member', 'project', 'p1', 'contributor', 'owner', '2026-12-01')
    `);

    await moveInheritedLocalPaths(async (q) => db.run(q));

    expect(db.all(sql`SELECT project_id, user_id, local_path FROM project_local_paths`)).toEqual([
      { project_id: 'p1', user_id: 'inherited', local_path: '/home/inherited/p1' },
      {
        project_id: 'p1',
        user_id: 'inherited-member',
        local_path: '/home/inherited-member/p1',
      },
    ]);
    expect(
      db.all<{ user_id: string }>(sql`SELECT user_id FROM project_members ORDER BY user_id`),
    ).toEqual([
      { user_id: 'admin' },
      { user_id: 'invited-viewer' },
      { user_id: 'member' },
      { user_id: 'viewer-without-path' },
    ]);
  });
});
