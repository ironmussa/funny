/**
 * Routing-policy caches across server instances (Phase 2 of
 * docs/plans/cloudflare-portability.md). Two module instances of
 * runner-scope share one database, as two server processes would: a change
 * made through one must apply to the other on its next read, not after the
 * 30 s cache TTL.
 */
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';

import { getTableName, sql } from 'drizzle-orm';
import type { SelectedFields } from 'drizzle-orm/sqlite-core';

import { RunnerGrpcSessionRegistry } from '../../services/grpc/session-registry.js';
import { resolveRunner, uncacheThread } from '../../services/runner-resolver.js';
import * as instanceA from '../../services/runner-scope.js';
import { createTestDb, seedProject, seedRunner, seedThread } from '../helpers/test-db.js';

type RunnerScope = typeof import('../../services/runner-scope.js');

let testDb: ReturnType<typeof createTestDb>;
let instanceB: RunnerScope;
let instanceCounter = 0;

async function freshInstance(): Promise<RunnerScope> {
  // A distinct query string is a separate module instance (separate caches)
  // over the same `db` module — what a second server process looks like.
  const specifier = `../../services/runner-scope.ts?instance=${++instanceCounter}`;
  const instance: RunnerScope = await import(specifier);
  return instance;
}

function runner(id: string, role: 'general' | 'dedicated') {
  seedRunner(testDb.db, {
    id,
    userId: 'alice',
    token: `tok-${id}`,
    hostname: id,
    httpUrl: null,
    role,
    status: 'online',
  });
}

beforeEach(async () => {
  testDb = createTestDb();
  const { setConnection } = await import('../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  instanceA.resetRunnerScopeCache();
  instanceB = await freshInstance();
  // These tests read on B right after a change on A; the version memo has
  // its own tests below.
  instanceA.setRunnerPolicyVersionSyncWindowMs(0);
  instanceB.setRunnerPolicyVersionSyncWindowMs(0);
  seedProject(testDb.db, { id: 'p1', userId: 'alice', path: '/srv/p1' });
  runner('r-pinned', 'dedicated');
  runner('r-other', 'dedicated');
  runner('r-general', 'general');
  expect((await instanceA.setProjectRunner('p1', 'alice', 'r-pinned')).ok).toBe(true);
});

afterEach(() => {
  setSystemTime();
  testDb.sqlite.close();
});

describe('runner policy version', () => {
  test('a project moved to another runner on one instance is refused to its old one by the other', async () => {
    expect((await instanceA.setProjectRunner('p1', 'alice', 'r-other')).ok).toBe(true);
    // Instance B caches "r-other may serve p1".
    expect(await instanceB.canRunnerAccessProject('r-other', 'p1')).toBe(true);

    expect((await instanceA.setProjectRunner('p1', 'alice', 'r-pinned')).ok).toBe(true);

    // No TTL wait: B sees the bumped version and drops its cached policy.
    expect(await instanceB.canRunnerAccessProject('r-other', 'p1')).toBe(false);
  });

  test('a new project runner on one instance re-routes the other', async () => {
    expect(await instanceB.runnerIdOfProject('p1', 'alice')).toBe('r-pinned');
    await instanceA.setProjectRunner('p1', 'alice', 'r-other');
    expect(await instanceB.runnerIdOfProject('p1', 'alice')).toBe('r-other');
  });

  test('a runner role change on one instance applies to the other', async () => {
    expect(await instanceB.canRunnerServeProjectless('r-general')).toBe(true);
    await instanceA.setRunnerRole('r-general', 'dedicated');
    expect(await instanceB.canRunnerServeProjectless('r-general')).toBe(false);
  });

  test('a deleted runner is no longer served from the other instance cache', async () => {
    expect(await instanceB.canRunnerServeProjectless('r-general')).toBe(true);
    const { removeRunner } = await import('../../services/runner-manager.js');
    await removeRunner('r-general');
    expect(await instanceB.canRunnerServeProjectless('r-general')).toBe(false);
  });

  test('without a readable version the caches are bypassed (fail closed to the DB)', async () => {
    expect((await instanceA.setProjectRunner('p1', 'alice', 'r-other')).ok).toBe(true);
    expect(await instanceB.canRunnerAccessProject('r-other', 'p1')).toBe(true);

    testDb.db.run(sql`DROP TABLE runner_policy_version`);
    // The change cannot bump the version; instance B must still not serve its
    // cached answer, because it cannot prove the cache is current.
    await instanceA.setProjectRunner('p1', 'alice', 'r-pinned');
    expect(await instanceB.canRunnerAccessProject('r-other', 'p1')).toBe(false);
  });

  test('without the version row the caches are bypassed too', async () => {
    expect((await instanceA.setProjectRunner('p1', 'alice', 'r-other')).ok).toBe(true);
    expect(await instanceB.canRunnerAccessProject('r-other', 'p1')).toBe(true);

    testDb.db.run(sql`DELETE FROM runner_policy_version`);
    await instanceA.setProjectRunner('p1', 'alice', 'r-pinned');
    expect(await instanceB.canRunnerAccessProject('r-other', 'p1')).toBe(false);
  });

  test('reads are served from the cache while the version is unchanged', async () => {
    expect(await instanceB.canRunnerServeProjectless('r-general')).toBe(true);
    // A write that bypasses runner-scope (no version bump) is not seen until
    // the version moves or the TTL expires — the cache is really used.
    testDb.db.run(sql`UPDATE runners SET role = 'dedicated' WHERE id = 'r-general'`);
    expect(await instanceB.canRunnerServeProjectless('r-general')).toBe(true);
    await instanceA.setRunnerRole('r-other', 'dedicated');
    expect(await instanceB.canRunnerServeProjectless('r-general')).toBe(false);
  });
});

describe('runner policy version memo (issue #217)', () => {
  const WINDOW_MS = 1_000;

  beforeEach(() => {
    setSystemTime(new Date('2026-01-01T00:00:00Z'));
    instanceA.setRunnerPolicyVersionSyncWindowMs(WINDOW_MS);
    instanceB.setRunnerPolicyVersionSyncWindowMs(WINDOW_MS);
  });

  function advance(ms: number) {
    setSystemTime(new Date(Date.now() + ms));
  }

  test('reads within the window reuse one version read', async () => {
    expect(await instanceB.syncRunnerPolicyVersion()).toBeGreaterThan(0);
    // The version moved in the DB without B being told: B keeps the version
    // it read until the window ends, so it does not query on every read.
    testDb.db.run(sql`UPDATE runner_policy_version SET version = version + 1 WHERE id = 1`);
    const memoised = await instanceB.syncRunnerPolicyVersion();
    advance(WINDOW_MS);
    expect(await instanceB.syncRunnerPolicyVersion()).toBe(memoised + 1);
  });

  test('concurrent reads share one version read', async () => {
    const reads = await Promise.all([
      instanceB.syncRunnerPolicyVersion(),
      instanceB.canRunnerAccessProject('r-pinned', 'p1'),
      instanceB.syncRunnerPolicyVersion(),
    ]);
    expect(reads[0]).toBe(reads[2] as number);
    expect(reads[1]).toBe(true);
  });

  test('a revocation on another instance applies once the window ends', async () => {
    expect((await instanceA.setProjectRunner('p1', 'alice', 'r-other')).ok).toBe(true);
    expect(await instanceB.canRunnerAccessProject('r-other', 'p1')).toBe(true);

    expect((await instanceA.setProjectRunner('p1', 'alice', 'r-pinned')).ok).toBe(true);

    advance(WINDOW_MS);
    expect(await instanceB.canRunnerAccessProject('r-other', 'p1')).toBe(false);
  });

  test('a change made on this instance applies at once, inside the window', async () => {
    expect((await instanceA.setProjectRunner('p1', 'alice', 'r-other')).ok).toBe(true);
    expect(await instanceA.canRunnerAccessProject('r-other', 'p1')).toBe(true);

    expect((await instanceA.setProjectRunner('p1', 'alice', 'r-pinned')).ok).toBe(true);
    expect(await instanceA.canRunnerAccessProject('r-other', 'p1')).toBe(false);
  });

  test('an unreadable version is not memoised', async () => {
    expect(await instanceB.canRunnerServeProjectless('r-general')).toBe(true);
    advance(WINDOW_MS);
    testDb.db.run(sql`DELETE FROM runner_policy_version`);
    expect(await instanceB.syncRunnerPolicyVersion()).toBe(-2);
    // The next read inside the window goes to the DB again.
    testDb.db.run(sql`INSERT INTO runner_policy_version (id, version) VALUES (1, 500)`);
    expect(await instanceB.syncRunnerPolicyVersion()).toBe(500);
  });
});

describe('a scope change whose version bump fails (issue #679)', () => {
  /** Only the bump fails: the version row stays readable. */
  function failVersionBumps() {
    testDb.db.run(
      sql`CREATE TRIGGER fail_bump BEFORE UPDATE ON runner_policy_version
          BEGIN SELECT RAISE(ABORT, 'bump refused'); END`,
    );
  }

  function allowVersionBumps() {
    testDb.db.run(sql`DROP TRIGGER fail_bump`);
  }

  /** Hold the next read of `tableName` after it took its rows from the DB, until `release()`. */
  function holdNextRead(tableName: string) {
    const rowsRead = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const select = testDb.db.select.bind(testDb.db);
    let held = false;
    const holdingSelect = (fields: SelectedFields) => {
      const builder = select(fields);
      const from = builder.from.bind(builder);
      Object.defineProperty(builder, 'from', {
        value: (table: Parameters<typeof from>[0]) => {
          const query = from(table);
          if (held || !('getSQL' in table) || getTableName(table as never) !== tableName) {
            return query;
          }
          held = true;
          const execute = query.execute.bind(query);
          Object.defineProperty(query, 'execute', {
            value: async () => {
              const rows = await execute();
              rowsRead.resolve();
              await released.promise;
              return rows;
            },
          });
          return query;
        },
      });
      return builder;
    };
    Object.defineProperty(testDb.db, 'select', { value: holdingSelect, configurable: true });
    return { rowsRead: rowsRead.promise, release: () => released.resolve() };
  }

  /** Start `read`, let `change` happen once it has the old rows of `tableName`, then finish it. */
  async function readAcross<T>(
    tableName: string,
    read: () => Promise<T>,
    change: () => Promise<unknown>,
  ): Promise<T> {
    const hold = holdNextRead(tableName);
    const inFlight = read();
    await hold.rowsRead;
    await change();
    hold.release();
    return inFlight;
  }

  test('a policy read in flight does not bring the old runner of the project back', async () => {
    expect((await instanceA.setProjectRunner('p1', 'alice', 'r-other')).ok).toBe(true);
    failVersionBumps();

    const before = await readAcross(
      'project_runner_settings',
      () => instanceA.canRunnerAccessProject('r-other', 'p1'),
      () => instanceA.setProjectRunner('p1', 'alice', 'r-pinned'),
    );

    // The held read did see the old runner, and stored it after the change.
    expect(before).toBe(true);
    expect(await instanceA.canRunnerAccessProject('r-other', 'p1')).toBe(false);
  });

  test('the same holds inside the version memo window', async () => {
    expect((await instanceA.setProjectRunner('p1', 'alice', 'r-other')).ok).toBe(true);
    instanceA.setRunnerPolicyVersionSyncWindowMs(60_000);
    failVersionBumps();

    await readAcross(
      'project_runner_settings',
      () => instanceA.canRunnerAccessProject('r-other', 'p1'),
      () => instanceA.setProjectRunner('p1', 'alice', 'r-pinned'),
    );

    expect(await instanceA.canRunnerAccessProject('r-other', 'p1')).toBe(false);
  });

  test('a runner read in flight does not bring its old role back', async () => {
    failVersionBumps();
    await readAcross(
      'runners',
      () => instanceA.canRunnerServeProjectless('r-general'),
      () => instanceA.setRunnerRole('r-general', 'dedicated'),
    );
    expect(await instanceA.canRunnerServeProjectless('r-general')).toBe(false);
  });

  test('a runner read in flight does not bring a deleted runner back', async () => {
    failVersionBumps();
    await readAcross(
      'runners',
      () => instanceA.registeredRunner('r-general'),
      async () => {
        testDb.db.run(sql`DELETE FROM runners WHERE id = 'r-general'`);
        await instanceA.runnersDeleted(['r-general']);
      },
    );
    expect(await instanceA.registeredRunner('r-general')).toBeNull();
  });

  test('a runner read in flight does not bring a suspended runner back', async () => {
    testDb.db.run(
      sql`INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
          VALUES ('alice', 'Alice', 'alice@example.test', 1, 0, 0)`,
    );
    failVersionBumps();
    await readAcross(
      'runners',
      () => instanceA.registeredRunner('r-general'),
      async () => {
        testDb.db.run(sql`UPDATE "user" SET banned = 1 WHERE id = 'alice'`);
        await instanceA.runnersSuspended(['r-general']);
      },
    );
    expect(await instanceA.registeredRunner('r-general')).toBeNull();
  });

  test('a sandbox lookup in flight does not hide the runner bound meanwhile', async () => {
    failVersionBumps();
    await readAcross(
      'runners',
      () => instanceA.sandboxRunnerIdForThread('t-sandbox'),
      () => instanceA.bindSandboxRunner('r-general', 't-sandbox'),
    );
    expect(await instanceA.sandboxRunnerIdForThread('t-sandbox')).toBe('r-general');
  });

  test('a sandbox lookup in flight does not bring a deleted sandbox runner back', async () => {
    await instanceA.bindSandboxRunner('r-general', 't-sandbox');
    failVersionBumps();
    await readAcross(
      'runners',
      () => instanceA.sandboxRunnerIdForThread('t-sandbox'),
      async () => {
        testDb.db.run(sql`DELETE FROM runners WHERE id = 'r-general'`);
        await instanceA.runnersDeleted(['r-general']);
      },
    );
    expect(await instanceA.sandboxRunnerIdForThread('t-sandbox')).toBeNull();
  });

  test('a thread route resolved across the change is not served from its cache', async () => {
    const presence = new RunnerGrpcSessionRegistry({ heartbeatTimeoutMs: 10_000 });
    presence.activate('r-other', { invalidate: () => {} }, 'alice');
    seedThread(testDb.db, { id: 't-route', projectId: 'p1', userId: 'alice' });
    uncacheThread('t-route');
    const resolve = () => resolveRunner('/api/threads/t-route/message', {}, 'alice', presence);
    try {
      expect((await instanceA.setProjectRunner('p1', 'alice', 'r-other')).ok).toBe(true);
      failVersionBumps();
      // Read first, so the held read is the last check of the runner's scope.
      await instanceA.sandboxRunnerIdForThread('t-route');

      const before = await readAcross('runners', resolve, () =>
        instanceA.setProjectRunner('p1', 'alice', 'r-pinned'),
      );

      expect(before).toEqual({ runnerId: 'r-other' });
      // The project's own runner is offline: no route, never its old one.
      expect(await resolve()).toBeNull();
    } finally {
      uncacheThread('t-route');
      presence.closeAll();
    }
  });

  test('reads that start after the change are cached again', async () => {
    failVersionBumps();
    await instanceA.setDefaultRunner('alice', 'r-other');
    expect(await instanceA.canRunnerServeProjectless('r-other')).toBe(true);
    // Written past runner-scope: seen only if the cache is not used.
    testDb.db.run(sql`UPDATE runners SET role = 'dedicated' WHERE id = 'r-other'`);
    expect(await instanceA.canRunnerServeProjectless('r-other')).toBe(true);
  });

  test('a later bump by another instance still drops the caches', async () => {
    expect((await instanceA.setProjectRunner('p1', 'alice', 'r-other')).ok).toBe(true);
    failVersionBumps();
    await instanceA.setRunnerRole('r-general', 'dedicated');
    expect(await instanceA.canRunnerAccessProject('r-other', 'p1')).toBe(true);
    allowVersionBumps();

    // One failed bump here, then one successful bump there: the DB version
    // lands on the number a local `knownVersion + 1` would have taken.
    expect((await instanceB.setProjectRunner('p1', 'alice', 'r-pinned')).ok).toBe(true);
    expect(await instanceA.canRunnerAccessProject('r-other', 'p1')).toBe(false);
  });
});
