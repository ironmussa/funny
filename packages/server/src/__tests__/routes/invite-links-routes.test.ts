/**
 * Integration tests for /api/invite-links routes (public + protected).
 */
import { afterAll, mock } from 'bun:test';

import * as realAuthModule from '../../lib/auth.js';
import { snapshotModule } from '../helpers/module-mocks.js';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

import {
  authMockState,
  createAuthApiMock,
  resetAuthMiddlewareCache,
  resetAuthMockUsers,
} from '../helpers/auth-mock.js';

// mock.module is process-global and never undone by mock.restore(); put the
// real module back once this file finishes so later files are unaffected.
const realAuth = snapshotModule(realAuthModule);
mock.module('../../lib/auth.js', () => ({
  auth: {
    api: createAuthApiMock(),
  },
}));
afterAll(() => {
  mock.module('../../lib/auth.js', () => realAuth);
});

import { describe, test, expect, beforeAll, beforeEach } from 'bun:test';

import { eq } from 'drizzle-orm';

import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedInviteLink as insertInviteLink, seedOrgMember } from '../helpers/test-db.js';

const VALID_PASSWORD = 'Password1234';
const orgId = 'org-acme';
const adminId = 'invite-admin';

/** A link made by the org's admin, whose authority it depends on. */
const seedInviteLink: typeof insertInviteLink = (db, overrides = {}) =>
  insertInviteLink(db, { createdBy: adminId, ...overrides });

describe('Invite Links Routes (Integration)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({ userId: adminId });
  });

  beforeEach(async () => {
    t.cleanup();
    authMockState.hasPermission = true;
    resetAuthMockUsers();
    await resetAuthMiddlewareCache();
    // Managing invite links requires an org admin/owner membership (M4).
    seedOrgMember(t.db, { organizationId: orgId, userId: adminId, role: 'admin' });
  });

  // `/accept` reads the caller from the `user` table, not from Better Auth.
  async function seedUser(id: string): Promise<void> {
    const schema = await import('../../db/schema.js');
    const now = new Date().toISOString();
    t.db
      .insert(schema.user)
      .values({
        id,
        name: id,
        email: `${id}@test.com`,
        emailVerified: false,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .run();
  }

  async function getUseCount(linkId: string): Promise<string | undefined> {
    const schema = await import('../../db/schema.js');
    const row = await t.db
      .select({ useCount: schema.inviteLinks.useCount })
      .from(schema.inviteLinks)
      .where(eq(schema.inviteLinks.id, linkId))
      .then((rows) => rows[0]);
    return row?.useCount;
  }

  describe('GET /api/invite-links/verify/:token (public)', () => {
    test('returns 404 for unknown token', async () => {
      const res = await t.requestAs(adminId).get('/api/invite-links/verify/unknown-token');
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'Invalid or expired invite link' });
    });

    test('returns 404 for revoked link', async () => {
      seedInviteLink(t.db, { token: 'revoked-token', revoked: '1' });

      const res = await t.requestAs(adminId).get('/api/invite-links/verify/revoked-token');
      expect(res.status).toBe(404);
    });

    test('returns 410 for expired link', async () => {
      seedInviteLink(t.db, {
        token: 'expired-token',
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });

      const res = await t.requestAs(adminId).get('/api/invite-links/verify/expired-token');
      expect(res.status).toBe(410);
      expect(await res.json()).toEqual({ error: 'This invite link has expired' });
    });

    test('returns 410 when max uses reached', async () => {
      seedInviteLink(t.db, {
        token: 'exhausted-token',
        maxUses: '1',
        useCount: '1',
      });

      const res = await t.requestAs(adminId).get('/api/invite-links/verify/exhausted-token');
      expect(res.status).toBe(410);
      expect(await res.json()).toEqual({
        error: 'This invite link has reached its maximum uses',
      });
    });

    test('returns org info for a valid token', async () => {
      seedInviteLink(t.db, {
        token: 'valid-token',
        organizationId: orgId,
        role: 'admin',
      });

      const res = await t.requestAs(adminId).get('/api/invite-links/verify/valid-token');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        valid: true,
        role: 'admin',
        organizationName: 'Acme Corp',
        organizationId: orgId,
      });
    });
  });

  describe('POST /api/invite-links/register (public)', () => {
    test('returns 400 when required fields are missing', async () => {
      const res = await t.requestAs(adminId).post('/api/invite-links/register', {
        username: 'newbie',
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        error: 'Token, username, and password are required',
      });
    });

    test('returns 400 for weak password', async () => {
      seedInviteLink(t.db, { token: 'register-token' });

      const res = await t.requestAs(adminId).post('/api/invite-links/register', {
        token: 'register-token',
        username: 'newbie',
        password: 'short',
      });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain('Password');
    });

    test('refuses a password that is not text as missing', async () => {
      seedInviteLink(t.db, { token: 'register-array' });

      // Ten letters and a digit: as text, "A,b,c,…,1" would pass every rule.
      const res = await t.requestAs(adminId).post('/api/invite-links/register', {
        token: 'register-array',
        username: 'newbie',
        password: ['A', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', '1'],
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'Password is required' });
    });

    test('registers a user and consumes an invite slot', async () => {
      const link = seedInviteLink(t.db, {
        token: 'register-ok',
        organizationId: orgId,
        maxUses: '2',
      });

      const res = await t.requestAs(adminId).post('/api/invite-links/register', {
        token: 'register-ok',
        username: 'newbie',
        password: VALID_PASSWORD,
        displayName: 'New User',
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.user).toEqual({
        id: 'user-newbie',
        username: 'newbie',
        displayName: 'New User',
      });
      expect(body.organizationId).toBe(orgId);
      expect(res.headers.get('set-cookie')).toContain('funny.session=');
      expect(await getUseCount(link.id)).toBe('1');
    });

    test('returns 410 when the link is exhausted', async () => {
      seedInviteLink(t.db, {
        token: 'one-shot',
        maxUses: '1',
        useCount: '1',
      });

      const res = await t.requestAs(adminId).post('/api/invite-links/register', {
        token: 'one-shot',
        username: 'late-user',
        password: VALID_PASSWORD,
      });
      expect(res.status).toBe(410);
    });

    test('returns 500 and releases the slot when user creation fails', async () => {
      authMockState.createUserShouldFail = true;
      const link = seedInviteLink(t.db, { token: 'create-fail' });

      const res = await t.requestAs(adminId).post('/api/invite-links/register', {
        token: 'create-fail',
        username: 'ghost',
        password: VALID_PASSWORD,
      });

      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'Failed to create account' });
      expect(await getUseCount(link.id)).toBe('0');
    });

    test('returns generic 400 when user creation throws', async () => {
      authMockState.createUserShouldThrow = true;
      const link = seedInviteLink(t.db, { token: 'duplicate-user' });

      const res = await t.requestAs(adminId).post('/api/invite-links/register', {
        token: 'duplicate-user',
        username: 'taken',
        password: VALID_PASSWORD,
      });

      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        error: 'Registration failed. The username may already be taken.',
      });
      expect(await getUseCount(link.id)).toBe('0');
    });
  });

  describe('POST /api/invite-links (protected)', () => {
    test('returns 400 without active organization', async () => {
      const res = await t.requestAs(adminId).post('/api/invite-links', { role: 'member' });
      expect(res.status).toBe(400);
    });

    test('creates an invite link for the active org', async () => {
      const res = await t
        .requestAs(adminId, 'admin', { orgId })
        .post('/api/invite-links', { role: 'admin', expiresInDays: 7, maxUses: 5 });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.role).toBe('admin');
      expect(body.maxUses).toBe(5);
      expect(body.useCount).toBe(0);
      expect(body.token).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(body.expiresAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    });
  });

  describe('invite-link management authorization (M4)', () => {
    const viewerId = 'invite-viewer';
    const memberId = 'invite-member';

    beforeEach(() => {
      seedOrgMember(t.db, { organizationId: orgId, userId: viewerId, role: 'viewer' });
      seedOrgMember(t.db, { organizationId: orgId, userId: memberId, role: 'member' });
    });

    test('an org viewer cannot create an invite link', async () => {
      const res = await t
        .requestAs(viewerId, 'user', { orgId })
        .post('/api/invite-links', { role: 'viewer' });
      expect(res.status).toBe(403);
    });

    test('a plain org member cannot create, list or revoke invite links', async () => {
      seedInviteLink(t.db, { id: 'existing', organizationId: orgId, token: 'tok' });
      const as = t.requestAs(memberId, 'user', { orgId });

      expect((await as.post('/api/invite-links', { role: 'member' })).status).toBe(403);
      expect((await as.get('/api/invite-links')).status).toBe(403);
      expect((await as.delete('/api/invite-links/existing')).status).toBe(403);

      const list = await t.requestAs(adminId, 'user', { orgId }).get('/api/invite-links');
      expect((await list.json()).map((l: { id: string }) => l.id)).toEqual(['existing']);
    });

    test('a non-member of the active org is refused', async () => {
      const res = await t
        .requestAs('stranger', 'user', { orgId })
        .post('/api/invite-links', { role: 'member' });
      expect(res.status).toBe(403);
    });

    test('an admin cannot mint a link above their own role', async () => {
      const res = await t
        .requestAs(adminId, 'user', { orgId })
        .post('/api/invite-links', { role: 'owner' });
      expect(res.status).toBe(403);
    });

    test('an unknown role string is rejected', async () => {
      const res = await t
        .requestAs(adminId, 'user', { orgId })
        .post('/api/invite-links', { role: 'superuser' });
      expect(res.status).toBe(400);
    });
  });

  describe('a link lasts as long as its creator could make it', () => {
    const cases: Array<[string, (schema: typeof import('../../db/schema.js')) => void]> = [
      ['left the organization', (s) => t.db.delete(s.member).run()],
      ['is no longer an admin', (s) => t.db.update(s.member).set({ role: 'member' }).run()],
      ['was banned', (s) => setBanned(s, true)],
    ];
    const setBanned = (s: typeof import('../../db/schema.js'), banned: boolean) =>
      t.db.update(s.user).set({ banned }).where(eq(s.user.id, adminId)).run();

    for (const [name, lose] of cases) {
      test(`refused everywhere once the creator ${name}`, async () => {
        const schema = await import('../../db/schema.js');
        await seedUser('joiner');
        seedInviteLink(t.db, { id: 'link', token: 'kept-token', organizationId: orgId });
        const as = t.requestAs('joiner');
        expect((await as.get('/api/invite-links/verify/kept-token')).status).toBe(200);

        lose(schema);
        try {
          expect((await as.get('/api/invite-links/verify/kept-token')).status).toBe(404);
          const accepted = await as.post('/api/invite-links/accept', { token: 'kept-token' });
          expect(accepted.status).toBe(404);
          const registered = await as.post('/api/invite-links/register', {
            token: 'kept-token',
            username: 'newcomer',
            password: VALID_PASSWORD,
          });
          expect(registered.status).toBe(404);
          expect(await getUseCount('link')).toBe('0');
        } finally {
          setBanned(schema, false);
        }
      });
    }

    test('an admin does not see the token of a link that grants more than their role', async () => {
      seedOrgMember(t.db, { organizationId: orgId, userId: 'org-owner', role: 'owner' });
      seedInviteLink(t.db, {
        id: 'owner-link',
        token: 'owner-token',
        organizationId: orgId,
        role: 'owner',
        createdBy: 'org-owner',
      });
      const tokens = async (userId: string) => {
        const res = await t.requestAs(userId, 'user', { orgId }).get('/api/invite-links');
        return (await res.json()).map((link: any) => link.token);
      };
      expect(await tokens(adminId)).toEqual([null]);
      expect(await tokens('org-owner')).toEqual(['owner-token']);
    });
  });

  describe('GET /api/invite-links (protected)', () => {
    test('returns 400 without active organization', async () => {
      const res = await t.requestAs(adminId).get('/api/invite-links');
      expect(res.status).toBe(400);
    });

    test('the database keeps no usable link token (audit N10)', async () => {
      const as = t.requestAs(adminId, 'admin', { orgId });
      const { token } = await (await as.post('/api/invite-links', {})).json();
      const [row] = t.db.select().from(t.schema.inviteLinks).all();
      expect(JSON.stringify(row)).not.toContain(token);
      expect((await as.get(`/api/invite-links/verify/${row.tokenHash}`)).status).toBe(404);
      expect((await as.get(`/api/invite-links/verify/${token}`)).status).toBe(200);
      // An admin can still copy the link from the list.
      const [listed] = await (await as.get('/api/invite-links')).json();
      expect(listed.token).toBe(token);
    });

    test('lists non-revoked links for the org', async () => {
      seedInviteLink(t.db, {
        id: 'link-1',
        organizationId: orgId,
        token: 'listed-token',
      });
      seedInviteLink(t.db, {
        id: 'link-2',
        organizationId: orgId,
        token: 'revoked-token',
        revoked: '1',
      });
      seedInviteLink(t.db, {
        id: 'link-3',
        organizationId: 'other-org',
        token: 'other-org-token',
      });

      const res = await t.requestAs(adminId, 'admin', { orgId }).get('/api/invite-links');
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body).toHaveLength(1);
      expect(body[0].id).toBe('link-1');
      expect(body[0].token).toBe('listed-token');
    });
  });

  describe('DELETE /api/invite-links/:id (protected)', () => {
    test('revokes a link so it no longer appears in the list', async () => {
      seedInviteLink(t.db, {
        id: 'to-revoke',
        organizationId: orgId,
        token: 'will-revoke',
      });

      const del = await t
        .requestAs(adminId, 'admin', { orgId })
        .delete('/api/invite-links/to-revoke');
      expect(del.status).toBe(200);
      expect(await del.json()).toEqual({ ok: true });

      const list = await t.requestAs(adminId, 'admin', { orgId }).get('/api/invite-links');
      expect(await list.json()).toEqual([]);
    });
  });

  describe('POST /api/invite-links/accept (protected)', () => {
    test('returns 400 when token is missing', async () => {
      const res = await t.requestAs('existing-user').post('/api/invite-links/accept', {});
      expect(res.status).toBe(400);
    });

    test('returns 404 when the user row does not exist', async () => {
      seedInviteLink(t.db, { token: 'accept-token', organizationId: orgId });

      const res = await t.requestAs('missing-user').post('/api/invite-links/accept', {
        token: 'accept-token',
      });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'User not found' });
    });

    test('accepts a valid invite for an existing user', async () => {
      await seedUser('existing-user');
      seedInviteLink(t.db, {
        token: 'accept-ok',
        organizationId: orgId,
        maxUses: '1',
      });

      const res = await t
        .requestAs('existing-user')
        .post('/api/invite-links/accept', { token: 'accept-ok' });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, organizationId: orgId });
    });

    test('returns alreadyMember when org join reports duplicate membership', async () => {
      await seedUser('member-user');
      authMockState.addMemberError = 'User is already a member';
      seedInviteLink(t.db, { token: 'already-member', organizationId: orgId });

      const res = await t
        .requestAs('member-user')
        .post('/api/invite-links/accept', { token: 'already-member' });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        ok: true,
        organizationId: orgId,
        alreadyMember: true,
      });
    });
  });
});
