import { describe, test, expect, beforeAll, beforeEach } from 'bun:test';

/**
 * Regression tests for the project-collaborator model.
 *
 * These cover the three bugs that made "add a user to a project" non-functional:
 *   1. The project owner could never add the FIRST member (empty member list
 *      403'd everyone, including the owner) — POST /:id/members.
 *   2. A collaborator never saw the shared project in their list — GET /api/projects
 *      only returned owned projects.
 *   3. A collaborator was denied the project's sub-resources (commands/hooks/…)
 *      because access control ignored project_members — GET /:id/commands.
 *
 * Each test fails against the pre-fix code and passes with it. The member,
 * local-path, update and startup-command operations are served by the
 * `projects` tRPC procedures (their REST routes were removed); the listing is
 * still checked over REST, which keeps `GET /api/projects`.
 */
import { user } from '@funny/shared/db/schema-sqlite';
import { sql } from 'drizzle-orm';
import { z } from 'zod';

import { idRowsSchema, readJson } from '../helpers/builders-routes.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import {
  seedOrgMember,
  seedProject,
  seedProjectMember,
  seedTeamProject,
} from '../helpers/test-db.js';

const membersResultSchema = z.object({
  result: z.object({
    data: z.object({
      members: z.array(
        z.looseObject({
          userId: z.string(),
          user: z.looseObject({ username: z.string(), name: z.string() }).nullish(),
        }),
      ),
    }),
  }),
});

describe('project collaborators', () => {
  let t: TestApp;

  /** Status of a tRPC query made as `userId`. */
  const trpcStatus = async (userId: string, path: string, input: unknown) => {
    const qs = `?input=${encodeURIComponent(JSON.stringify(input))}`;
    const res = await t.app.request(`/api/trpc/${path}${qs}`, {
      headers: { 'X-Test-User-Id': userId },
    });
    return res.status;
  };

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(() => {
    t.cleanup();
    seedProject(t.db, { id: 'p1', userId: 'owner', path: '/tmp/p1' });
  });

  const headersFor = (userId: string) => ({
    'X-Test-User-Id': userId,
    'Content-Type': 'application/json',
  });

  /** A `projects.<procedure>` query; resolves to the response (status + JSON body). */
  const query = async (userId: string, procedure: string, input: unknown) => {
    const qs = `?input=${encodeURIComponent(JSON.stringify(input))}`;
    return t.app.request(`/api/trpc/projects.${procedure}${qs}`, { headers: headersFor(userId) });
  };

  /** A `projects.<procedure>` mutation. */
  const mutate = async (userId: string, procedure: string, input: unknown) =>
    t.app.request(`/api/trpc/projects.${procedure}`, {
      method: 'POST',
      headers: headersFor(userId),
      body: JSON.stringify(input),
    });

  const addMember = (as: string, body: { userId: string; role?: string }) =>
    mutate(as, 'addMember', { projectId: 'p1', ...body });
  const listCommands = (as: string) => query(as, 'commands', { projectId: 'p1' });
  const createCommand = (as: string) =>
    mutate(as, 'createCommand', { projectId: 'p1', label: 'dev', command: 'bun dev' });
  const setLocalPath = (as: string, localPath: string) =>
    mutate(as, 'setLocalPath', { projectId: 'p1', localPath });

  describe('Bug 1 — owner can add the first member', () => {
    test('owner (no member row) adds the first collaborator → 200', async () => {
      const res = await addMember('owner', { userId: 'alice' });
      expect(res.status).toBe(200);

      const pm = await import('../../services/project-manager.js');
      expect(await pm.isProjectMember('p1', 'alice')).toBe(true);
    });

    test('a user without access cannot add members, and cannot tell the project exists → 404', async () => {
      const res = await addMember('stranger', { userId: 'alice' });
      expect(res.status).toBe(404);
    });

    test('a plain member cannot add members → 403', async () => {
      seedProjectMember(t.db, { projectId: 'p1', userId: 'bob', role: 'member' });
      const res = await addMember('bob', { userId: 'alice' });
      expect(res.status).toBe(403);
    });

    test('an existing admin member (not owner) can add members → 200', async () => {
      seedProjectMember(t.db, { projectId: 'p1', userId: 'admin-user', role: 'admin' });
      const res = await addMember('admin-user', { userId: 'alice' });
      expect(res.status).toBe(200);
    });
  });

  describe('role assignment (unified-rbac-grants)', () => {
    test('owner adds a collaborator with an explicit valid role → 200', async () => {
      const res = await addMember('owner', { userId: 'alice', role: 'viewer' });
      expect(res.status).toBe(200);
      const pm = await import('../../services/project-manager.js');
      const members = await pm.listMembers('p1');
      expect(members.find((m) => m.userId === 'alice')?.role).toBe('viewer');
    });

    test('an invalid role is rejected → 400, no member written', async () => {
      const res = await addMember('owner', { userId: 'alice', role: 'superuser' });
      expect(res.status).toBe(400);
      expect((await res.json()).error.message).toBe('Invalid role: superuser');
      const pm = await import('../../services/project-manager.js');
      expect(await pm.isProjectMember('p1', 'alice')).toBe(false);
    });

    test('re-adding upserts the role (admin → viewer)', async () => {
      await addMember('owner', { userId: 'alice', role: 'admin' });
      await addMember('owner', { userId: 'alice', role: 'viewer' });
      const pm = await import('../../services/project-manager.js');
      const members = await pm.listMembers('p1');
      expect(members.filter((m) => m.userId === 'alice')).toHaveLength(1);
      expect(members.find((m) => m.userId === 'alice')?.role).toBe('viewer');
    });
  });

  describe('Bug 2 — collaborator sees the shared project', () => {
    test('a member sees the project they were added to, flagged needsSetup', async () => {
      seedProjectMember(t.db, { projectId: 'p1', userId: 'alice', role: 'member' });

      const res = await t.requestAs('alice').get('/api/projects');
      expect(res.status).toBe(200);
      const projects = await readJson(res, idRowsSchema);

      const p1 = projects.find((p) => p.id === 'p1');
      expect(p1).toBeDefined();
      expect(p1?.isTeamProject).toBe(true);
      expect(p1?.needsSetup).toBe(true); // no local path configured yet
    });

    test('member with a configured local path is not flagged needsSetup', async () => {
      seedProjectMember(t.db, {
        projectId: 'p1',
        userId: 'alice',
        role: 'member',
        localPath: '/home/alice/p1',
      });

      const res = await t.requestAs('alice').get('/api/projects');
      const projects = await readJson(res, idRowsSchema);
      const p1 = projects.find((p) => p.id === 'p1');
      expect(p1?.needsSetup).toBe(false);
      expect(p1?.localPath).toBe('/home/alice/p1');
    });

    test('a stranger does not see the project', async () => {
      const res = await t.requestAs('stranger').get('/api/projects');
      const projects = await readJson(res, idRowsSchema);
      expect(projects.find((p) => p.id === 'p1')).toBeUndefined();
    });

    test('the owner is not double-listed via their seeded member row', async () => {
      seedProjectMember(t.db, { projectId: 'p1', userId: 'owner', role: 'admin' });
      const res = await t.requestAs('owner').get('/api/projects');
      const projects = await readJson(res, idRowsSchema);
      expect(projects.filter((p) => p.id === 'p1')).toHaveLength(1);
    });
  });

  describe('Bug 3 — collaborator can access sub-resources', () => {
    test('a member can list project commands → 200', async () => {
      seedProjectMember(t.db, { projectId: 'p1', userId: 'alice', role: 'member' });
      const res = await listCommands('alice');
      expect(res.status).toBe(200);
    });

    test('a stranger is denied project commands → 404', async () => {
      const res = await listCommands('stranger');
      expect(res.status).toBe(404);
    });
  });

  describe('2b — only the project owner may edit startup commands', () => {
    test('a plain member can READ commands but cannot create one → 403', async () => {
      seedProjectMember(t.db, { projectId: 'p1', userId: 'alice', role: 'member' });

      const read = await listCommands('alice');
      expect(read.status).toBe(200);

      const write = await createCommand('alice');
      expect(write.status).toBe(403);
    });

    test('the owner can create a command → 200', async () => {
      const res = await createCommand('owner');
      expect(res.status).toBe(200);
    });

    // Issue #203: the command runs as whoever starts it (usually the owner).
    test('an admin member cannot create a command → 403', async () => {
      seedProjectMember(t.db, { projectId: 'p1', userId: 'admin-user', role: 'admin' });
      const res = await createCommand('admin-user');
      expect(res.status).toBe(403);
    });
  });

  describe('2b — GET /api/projects exposes the caller role', () => {
    test('owner sees role "owner"; member sees their member role', async () => {
      seedProjectMember(t.db, { projectId: 'p1', userId: 'alice', role: 'member' });
      seedProjectMember(t.db, { projectId: 'p1', userId: 'bob', role: 'admin' });

      const asOwner = await (await t.requestAs('owner').get('/api/projects')).json();
      expect(asOwner.find((p: any) => p.id === 'p1')?.role).toBe('owner');

      const asAlice = await (await t.requestAs('alice').get('/api/projects')).json();
      expect(asAlice.find((p: any) => p.id === 'p1')?.role).toBe('member');

      const asBob = await (await t.requestAs('bob').get('/api/projects')).json();
      expect(asBob.find((p: any) => p.id === 'p1')?.role).toBe('admin');
    });
  });

  describe('2b — member sets their local path (team mode, no server fs check)', () => {
    test('a member can save a local path that does not exist on the server → 200', async () => {
      seedProjectMember(t.db, { projectId: 'p1', userId: 'alice', role: 'member' });

      // The path lives on the member's runner, not this server — the route must
      // not fs-check it (that always failed in team mode).
      const res = await setLocalPath('alice', '/home/alice/work/backend-v2');
      expect(res.status).toBe(200);

      const pm = await import('../../services/project-manager.js');
      expect(await pm.getMemberLocalPath('p1', 'alice')).toBe('/home/alice/work/backend-v2');
    });

    test('rejects a non-absolute path → 400', async () => {
      seedProjectMember(t.db, { projectId: 'p1', userId: 'alice', role: 'member' });
      const res = await setLocalPath('alice', 'relative/path');
      expect(res.status).toBe(400);
    });
  });

  describe('local path cannot be used to join a project', () => {
    // Regression: setMemberLocalPath lazily inserts a `project_members` row, and
    // the route had no access check — so any user could make themselves a
    // collaborator of any project by posting a local path for it.
    test('a user without access gets 404 and no member row is created', async () => {
      const res = await setLocalPath('stranger', '/home/stranger/p1');
      expect(res.status).toBe(404);

      const pm = await import('../../services/project-manager.js');
      expect(await pm.isProjectMember('p1', 'stranger')).toBe(false);
    });
  });

  describe('projects shared with an org', () => {
    beforeEach(() => {
      seedTeamProject(t.db, { teamId: 'org-1', projectId: 'p1' });
      seedOrgMember(t.db, { organizationId: 'org-1', userId: 'carla', role: 'admin' });
    });

    test('an org member can read the project’s commands and designs', async () => {
      expect((await listCommands('carla')).status).toBe(200);
      expect(await trpcStatus('carla', 'designs.list', { projectId: 'p1' })).toBe(200);
    });

    test('an org member can read their agent-profile binding for the project', async () => {
      expect(await trpcStatus('carla', 'settings.getProjectBinding', { projectId: 'p1' })).toBe(
        200,
      );
    });

    test('an org member cannot change the project or its commands → 403', async () => {
      const update = await mutate('carla', 'update', { projectId: 'p1', data: { name: 'x' } });
      expect(update.status).toBe(403);
      const res = await createCommand('carla');
      expect(res.status).toBe(403);
    });

    test('setting a local path keeps the org member at viewer — no escalation (C3)', async () => {
      seedOrgMember(t.db, { organizationId: 'org-1', userId: 'olga', role: 'member' });

      const res = await setLocalPath('olga', '/home/olga/p1');
      expect(res.status).toBe(200);

      const { authorizer } = await import('../../lib/server-authorizer.js');
      expect(await authorizer.effectiveRole('olga', 'project', 'p1')).toBe('viewer');
      // The access is the organization's: leaving it ends it, path or not.
      const { projectRole } = await import('../../lib/server-authorizer.js');
      expect(await projectRole('olga', 'p1')).toBe('viewer');
      t.db.run(sql`DELETE FROM member WHERE user_id = 'olga'`);
      expect(await projectRole('olga', 'p1')).toBeNull();
      seedOrgMember(t.db, { organizationId: 'org-1', userId: 'olga', role: 'member' });
      // Still cannot do anything that needs more than read access.
      const cmd = await createCommand('olga');
      expect(cmd.status).toBe(403);
    });

    test('a member of another org gets 404', async () => {
      seedOrgMember(t.db, { organizationId: 'org-2', userId: 'daniel' });
      expect((await listCommands('daniel')).status).toBe(404);
    });
  });

  describe('owner seeding on project creation', () => {
    test('createProject seeds the owner as an admin member', async () => {
      const projectRepo = await import('../../services/project-repository.js');
      const pm = await import('../../services/project-manager.js');

      // skipFsCheck=true bypasses the git-repo filesystem validation.
      const result = await projectRepo.createProject(
        'Seeded',
        '/tmp/seeded',
        'owner-2',
        null,
        true,
      );
      expect(result.isOk()).toBe(true);
      const projectId = result._unsafeUnwrap().id;

      const members = await pm.listMembers(projectId);
      const owner = members.find((m) => m.userId === 'owner-2');
      expect(owner?.role).toBe('admin');
    });
  });

  describe('projects.members — enriched with user display fields', () => {
    test('members carry their user name/username for the Collaborators UI', async () => {
      const now = new Date().toISOString();
      t.db
        .insert(user)
        .values([
          {
            id: 'u-carol',
            name: 'Carol Danvers',
            email: 'carol@local.host',
            username: 'carol',
            emailVerified: false,
            createdAt: now,
            updatedAt: now,
          },
        ])
        .run();
      seedProjectMember(t.db, { projectId: 'p1', userId: 'u-carol', role: 'member' });

      const res = await query('owner', 'members', { projectId: 'p1' });
      expect(res.status).toBe(200);
      const { members } = (await readJson(res, membersResultSchema)).result.data;
      const carol = members.find((m) => m.userId === 'u-carol');
      expect(carol?.user?.username).toBe('carol');
      expect(carol?.user?.name).toBe('Carol Danvers');
    });
  });

  describe('GET /api/users/search', () => {
    const insertUsers = (rows: Array<{ id: string; name: string; username: string }>) => {
      const now = new Date().toISOString();
      t.db
        .insert(user)
        .values(
          rows.map((r) => ({
            ...r,
            email: `${r.username}@local.host`,
            emailVerified: false,
            createdAt: now,
            updatedAt: now,
          })),
        )
        .onConflictDoNothing()
        .run();
    };

    beforeEach(() => {
      t.db.run(sql`DELETE FROM "user"`);
      insertUsers([
        { id: 'u-alice', name: 'Alice Wonderland', username: 'alice' },
        { id: 'u-bob', name: 'Bob Builder', username: 'bob' },
        { id: 'u-under', name: 'Under Score', username: 'un_der' },
      ]);
    });

    test('finds org co-members by username, name, or email', async () => {
      seedOrgMember(t.db, { organizationId: 'org-s', userId: 'owner' });
      seedOrgMember(t.db, { organizationId: 'org-s', userId: 'u-alice' });

      const byUsername = await t.requestAs('owner').get('/api/users/search?q=ali');
      const rows = await readJson(byUsername, idRowsSchema);
      expect(rows.map((r) => r.id)).toContain('u-alice');
      expect(rows.map((r) => r.id)).not.toContain('u-bob');

      // Must never leak sensitive fields.
      expect(rows[0]).not.toHaveProperty('role');
      expect(rows[0]).not.toHaveProperty('banned');
    });

    test('never returns users the caller shares no org or project with', async () => {
      // Regression: any user could enumerate every account (and its email).
      const res = await t.requestAs('owner').get('/api/users/search?q=local.host');
      expect(await res.json()).toEqual([]);
    });

    test('finds co-members of a shared project', async () => {
      seedProjectMember(t.db, { projectId: 'p1', userId: 'u-bob', role: 'member' });
      seedProjectMember(t.db, { projectId: 'p1', userId: 'u-alice', role: 'member' });

      const asOwner = await t.requestAs('owner').get('/api/users/search?q=bob');
      expect((await readJson(asOwner, idRowsSchema)).map((r) => r.id)).toEqual(['u-bob']);
      const asMember = await t.requestAs('u-bob').get('/api/users/search?q=alice');
      expect((await readJson(asMember, idRowsSchema)).map((r) => r.id)).toEqual(['u-alice']);
    });

    test('global admins can search every user', async () => {
      const res = await t.requestAs('root', 'admin').get('/api/users/search?q=bob');
      expect((await readJson(res, idRowsSchema)).map((r) => r.id)).toEqual(['u-bob']);
    });

    test('LIKE wildcards in the query are matched literally', async () => {
      const percent = await t.requestAs('root', 'admin').get('/api/users/search?q=%25%25');
      expect(await percent.json()).toEqual([]);
      const anyChar = await t.requestAs('root', 'admin').get('/api/users/search?q=__');
      expect(await anyChar.json()).toEqual([]);
      const underscore = await t.requestAs('root', 'admin').get('/api/users/search?q=n_d');
      expect((await readJson(underscore, idRowsSchema)).map((r) => r.id)).toEqual(['u-under']);
    });

    test('empty and 1-char queries return an empty list', async () => {
      const empty = await t.requestAs('root', 'admin').get('/api/users/search?q=');
      expect(await empty.json()).toEqual([]);
      const one = await t.requestAs('root', 'admin').get('/api/users/search?q=a');
      expect(await one.json()).toEqual([]);
    });
  });
});
