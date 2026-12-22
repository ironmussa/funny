/**
 * Tests for runner invite token TTL + single-use semantics (Security H5).
 *
 * Uses the global DB singleton initialized in-memory via createTestApp, so
 * profile-service's `db` import resolves to the same SQLite instance the
 * tests seed against.
 */

import { describe, test, expect, beforeAll, beforeEach } from 'bun:test';

import { hashToken } from '../../lib/stored-token.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedUser } from '../helpers/test-db.js';

describe('runner invite token (H5)', () => {
  let t: TestApp;
  let ps: typeof import('../../services/profile-service.js');

  beforeAll(async () => {
    t = await createTestApp();
    ps = await import('../../services/profile-service.js');
  });

  beforeEach(() => {
    t.cleanup();
    for (const id of ['user-h5-a', 'user-h5-b', 'user-h5-c', 'user-h5-d']) seedUser(t.db, id);
  });

  test('a freshly issued token validates exactly once', async () => {
    const token = await ps.getOrCreateRunnerInviteToken('user-h5-a');
    expect(token).toMatch(/^utkn_/);

    // First validation succeeds.
    const first = await ps.validateRunnerInviteToken(token);
    expect(first).toBe('user-h5-a');

    // Second validation is rejected — single-use.
    const second = await ps.validateRunnerInviteToken(token);
    expect(second).toBeNull();
  });

  test('rotate invalidates the previous token immediately', async () => {
    const token1 = await ps.getOrCreateRunnerInviteToken('user-h5-b');
    const token2 = await ps.rotateRunnerInviteToken('user-h5-b');
    expect(token2).not.toBe(token1);

    // The old token is no longer accepted.
    expect(await ps.validateRunnerInviteToken(token1)).toBeNull();
    // The new token works.
    expect(await ps.validateRunnerInviteToken(token2)).toBe('user-h5-b');
  });

  test('the database keeps no usable token (audit N10)', async () => {
    const token = await ps.getOrCreateRunnerInviteToken('user-h5-a');
    expect(JSON.stringify(t.db.select().from(t.schema.userProfiles).all())).not.toContain(token);
    // The settings page shows the same token again, and rotating replaces it.
    expect(await ps.getOrCreateRunnerInviteToken('user-h5-a')).toBe(token);
    const rotated = await ps.rotateRunnerInviteToken('user-h5-a');
    expect(JSON.stringify(t.db.select().from(t.schema.userProfiles).all())).not.toContain(rotated);
    // What the database holds is not accepted as the token.
    expect(await ps.validateRunnerInviteToken(hashToken(rotated))).toBeNull();
    expect(await ps.validateRunnerInviteToken(rotated)).toBe('user-h5-a');
  });

  test('an expired token is rejected even if unused', async () => {
    // Seed a user_profiles row with an expired token.
    const schema = t.schema;
    const db = t.db;
    const past = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    await db.insert(schema.userProfiles).values({
      id: 'p-exp',
      userId: 'user-h5-c',
      runnerInviteTokenHash: hashToken('utkn_expired_xyz'),
      runnerInviteTokenExpiresAt: past,
      setupCompleted: 0,
      createdAt: past,
      updatedAt: past,
    });

    expect(await ps.validateRunnerInviteToken('utkn_expired_xyz')).toBeNull();
  });

  test('a token of a removed or banned account is rejected', async () => {
    const orphan = await ps.getOrCreateRunnerInviteToken('user-h5-removed');
    expect(await ps.validateRunnerInviteToken(orphan)).toBeNull();

    const token = await ps.getOrCreateRunnerInviteToken('user-h5-a');
    t.db.update(t.schema.user).set({ banned: true }).run();
    expect(await ps.validateRunnerInviteToken(token)).toBeNull();
    // Refused before it was consumed: lifting the ban makes it usable again.
    t.db.update(t.schema.user).set({ banned: false }).run();
    expect(await ps.validateRunnerInviteToken(token)).toBe('user-h5-a');
  });

  test('unknown token is rejected', async () => {
    expect(await ps.validateRunnerInviteToken('utkn_does_not_exist')).toBeNull();
  });

  test('getOrCreate rotates a consumed token transparently', async () => {
    const token1 = await ps.getOrCreateRunnerInviteToken('user-h5-d');
    expect(await ps.validateRunnerInviteToken(token1)).toBe('user-h5-d');

    // After consumption, getOrCreate should return a fresh token rather than
    // the spent one.
    const token2 = await ps.getOrCreateRunnerInviteToken('user-h5-d');
    expect(token2).not.toBe(token1);
    expect(await ps.validateRunnerInviteToken(token1)).toBeNull();
    expect(await ps.validateRunnerInviteToken(token2)).toBe('user-h5-d');
  });
});
