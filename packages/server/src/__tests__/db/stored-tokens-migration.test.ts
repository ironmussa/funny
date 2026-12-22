/**
 * Migration 198_stored_tokens (security audit 2026-12-21, N10): the runner
 * bearers and invite tokens the database held in clear become a hash and an
 * encrypted copy, and the machines and links that hold them go on working.
 */
import { describe, expect, test } from 'bun:test';

import { createMigrationContext } from '@funny/shared/db/migrate';
import { sql } from 'drizzle-orm';

import { protectStoredTokens } from '../../db/migrate.js';
import { decrypt } from '../../lib/crypto.js';
import { hashToken, readStoredToken } from '../../lib/stored-token.js';
import { createTestDb } from '../helpers/test-db.js';

const NOW = '2026-12-22';

/** A database as the server left it before the migration. */
function databaseWithClearTokens() {
  const { db } = createTestDb();
  db.run(sql`
    INSERT INTO runners (id, name, hostname, token, registered_at, last_heartbeat_at)
    VALUES ('r1', 'r1', 'h1', 'runner_one', ${NOW}, ${NOW}),
      ('r2', 'r2', 'h2', 'runner_two', ${NOW}, ${NOW})
  `);
  db.run(sql`
    INSERT INTO invite_links (id, organization_id, token, created_by, created_at)
    VALUES ('l1', 'org', 'link-token', 'u1', ${NOW})
  `);
  db.run(sql`
    INSERT INTO user_profiles (id, user_id, runner_invite_token, created_at, updated_at)
    VALUES ('p1', 'u1', 'utkn_one', ${NOW}, ${NOW}), ('p2', 'u2', NULL, ${NOW}, ${NOW})
  `);
  const enrollment = (id: string, status: string, token: string | null) =>
    db.run(sql`
      INSERT INTO runner_enrollments
        (id, user_code, poll_token_hash, status, hostname, runner_token, created_at, expires_at)
      VALUES (${id}, ${id}, ${id}, ${status}, 'h', ${token}, ${NOW}, ${NOW})
    `);
  enrollment('approved', 'approved', 'runner_staged');
  enrollment('consumed', 'consumed', 'runner_collected');
  enrollment('pending', 'pending', null);
  return db;
}

type StoredRow = { id: string; tokenHash: string | null; tokenEnc: string | null };

describe('198_stored_tokens migration', () => {
  test('replaces every token in clear, once', async () => {
    const db = databaseWithClearTokens();
    const read = () => ({
      runners: db.all<StoredRow>(
        sql`SELECT id, token AS tokenHash, token_enc AS tokenEnc FROM runners ORDER BY id`,
      ),
      links: db.all<StoredRow>(
        sql`SELECT id, token AS tokenHash, token_enc AS tokenEnc FROM invite_links`,
      ),
      profiles: db.all<StoredRow>(sql`
        SELECT id, runner_invite_token AS tokenHash, runner_invite_token_enc AS tokenEnc
        FROM user_profiles ORDER BY id
      `),
      enrollments: db.all<{ id: string; token: string | null }>(
        sql`SELECT id, runner_token AS token FROM runner_enrollments ORDER BY id`,
      ),
    });

    await protectStoredTokens(createMigrationContext(db));
    const after = read();

    expect(after.runners.map((r) => r.tokenHash)).toEqual([
      hashToken('runner_one'),
      hashToken('runner_two'),
    ]);
    expect(after.runners.map(readStoredToken)).toEqual(['runner_one', 'runner_two']);
    expect(after.links.map(readStoredToken)).toEqual(['link-token']);
    expect(after.profiles.map(readStoredToken)).toEqual(['utkn_one', null]);
    expect(after.enrollments.map((e) => e.token && decrypt(e.token))).toEqual([
      'runner_staged',
      null,
      null,
    ]);
    for (const clear of ['runner_', 'link-token', 'utkn_']) {
      expect(JSON.stringify(after)).not.toContain(clear);
    }

    // A second run (the first was cut short) changes nothing.
    await protectStoredTokens(createMigrationContext(db));
    expect(read()).toEqual(after);
  });
});
