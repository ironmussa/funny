/**
 * The thread route cached after a creation or a fork belongs to the runner
 * policy it was certified under (issue #678). A change of that policy while the
 * runner is still answering must not leave the old runner cached for the thread.
 *
 * Runs the production wiring (resolver, runner-scope, registry, routing cache)
 * on a real database; only the runner's answer is a fake.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

import { eq, sql } from 'drizzle-orm';

import { setConnection } from '../../../db/index.js';
import type { ActorContext } from '../../../modules/threads/application/ports.js';
import {
  composeCreateThread,
  composeForkThread,
  type ThreadCreationEnv,
} from '../../../modules/threads/composition.js';
import { withForkInputs } from '../../../modules/threads/domain/fork-input.js';
import { authenticatedUserId, authorizedThreadId } from '../../../modules/threads/domain/ids.js';
import { threadOwnedBy } from '../../../modules/threads/domain/proofs/thread-owned-by.js';
import { RunnerGrpcSessionRegistry } from '../../../services/grpc/session-registry.js';
import { resolveRunner, uncacheThread } from '../../../services/runner-resolver.js';
import {
  grantProjectRunner,
  resetRunnerScopeCache,
  revokeProjectRunner,
  setProjectDedicatedRunner,
} from '../../../services/runner-scope.js';
import { createTestDb, seedProject, seedRunner, seedThread } from '../../helpers/test-db.js';

const alice: ActorContext = { userId: authenticatedUserId('alice') };

let testDb: ReturnType<typeof createTestDb>;
let presence: RunnerGrpcSessionRegistry;
/** Runners that were asked to create or fork the thread. */
let asked: string[];

function seedAliceRunner(id: string, role: 'general' | 'dedicated', online = true) {
  seedRunner(testDb.db, {
    id,
    userId: 'alice',
    token: `tok-${id}`,
    role,
    status: online ? 'online' : 'offline',
  });
  if (online) presence.activate(id, { invalidate: () => {} }, 'alice');
}

/** A runner that answers with the new thread once `inFlight` has run. */
function envWith(inFlight: () => Promise<void>): ThreadCreationEnv {
  return {
    runnerPresence: presence,
    runnerRequests: {
      isAvailable: async () => true,
      request: async (runnerId) => {
        asked.push(runnerId);
        await inFlight();
        return { status: 201, headers: {}, body: '{"id":"t-new"}' };
      },
    },
  };
}

async function createNewThread(inFlight: () => Promise<void>): Promise<boolean> {
  const result = await composeCreateThread(envWith(inFlight))({
    actor: alice,
    intent: 'normal',
    payload: { projectId: 'p1' },
  });
  return result.isOk();
}

async function forkNewThread(inFlight: () => Promise<void>): Promise<boolean> {
  const source = { id: authorizedThreadId('t-source'), projectId: 'p1', ownerId: 'alice' };
  const result = await withForkInputs(alice, source, (actor, namedSource) => {
    const ownership = threadOwnedBy(actor, namedSource);
    if (!ownership) throw new Error('Test fixture must own its source');
    return composeForkThread(envWith(inFlight))({
      actor,
      variant: 'fork',
      source: namedSource,
      ownership,
      body: '{}',
    });
  });
  return result.isOk();
}

async function routeOfNewThread(): Promise<string | undefined> {
  const route = await resolveRunner('/api/threads/t-new/messages', {}, 'alice', presence);
  return route?.runnerId;
}

/** Move the thread's row without a policy change: only a cached route still names the old runner. */
function moveThreadRow(runnerId: string) {
  const { threads } = testDb.schema;
  testDb.db.update(threads).set({ runnerId }).where(eq(threads.id, 't-new')).run();
}

beforeEach(() => {
  testDb = createTestDb();
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  resetRunnerScopeCache();
  uncacheThread('t-new');
  presence = new RunnerGrpcSessionRegistry({ heartbeatTimeoutMs: 10_000 });
  asked = [];
  seedProject(testDb.db, { id: 'p1', userId: 'alice', path: '/srv/p1' });
  seedThread(testDb.db, { id: 't-source', projectId: 'p1', userId: 'alice' });
});

afterEach(() => {
  presence.closeAll();
  uncacheThread('t-new');
  resetRunnerScopeCache();
  testDb.sqlite.close();
});

describe.each([
  ['creation', createNewThread],
  ['fork', forkNewThread],
] as const)('route cached after a thread %s', (_name, makeThread) => {
  test('a project re-pinned in flight routes the thread to its new runner', async () => {
    seedAliceRunner('r-old', 'dedicated');
    seedAliceRunner('r-new', 'dedicated');
    await setProjectDedicatedRunner('p1', 'alice', 'r-old');

    const made = await makeThread(async () => {
      await setProjectDedicatedRunner('p1', 'alice', 'r-new');
    });

    expect(made).toBe(true);
    expect(asked).toEqual(['r-old']);
    expect(await routeOfNewThread()).toBe('r-new');
  });

  test('a grant revoked in flight no longer serves the thread', async () => {
    seedAliceRunner('r-pinned', 'dedicated', false);
    seedAliceRunner('r-granted', 'dedicated');
    await setProjectDedicatedRunner('p1', 'alice', 'r-pinned');
    await grantProjectRunner('p1', 'alice', 'r-granted');

    const made = await makeThread(async () => {
      await revokeProjectRunner('p1', 'alice', 'r-granted');
    });

    expect(made).toBe(true);
    expect(asked).toEqual(['r-granted']);
    // The project's own runner is offline: no route, never the revoked runner.
    expect(await routeOfNewThread()).toBeUndefined();
  });

  test('a grant revoked in flight no longer serves the thread when the version bump fails', async () => {
    seedAliceRunner('r-pinned', 'dedicated', false);
    seedAliceRunner('r-granted', 'dedicated');
    await setProjectDedicatedRunner('p1', 'alice', 'r-pinned');
    await grantProjectRunner('p1', 'alice', 'r-granted');
    testDb.db.run(
      sql`CREATE TRIGGER fail_bump BEFORE UPDATE ON runner_policy_version
          BEGIN SELECT RAISE(ABORT, 'bump refused'); END`,
    );

    const made = await makeThread(async () => {
      await revokeProjectRunner('p1', 'alice', 'r-granted');
    });

    expect(made).toBe(true);
    expect(asked).toEqual(['r-granted']);
    expect(await routeOfNewThread()).toBeUndefined();
  });

  test('with the policy unchanged the route is served from the cache', async () => {
    seedAliceRunner('r-general', 'general');
    expect(await makeThread(async () => {})).toBe(true);
    seedAliceRunner('r-moved', 'general');
    moveThreadRow('r-moved');

    expect(await routeOfNewThread()).toBe('r-general');
  });

  test('without a readable policy version the route is not served from the cache', async () => {
    seedAliceRunner('r-general', 'general');
    testDb.db.run(sql`DELETE FROM runner_policy_version`);
    expect(await makeThread(async () => {})).toBe(true);
    seedAliceRunner('r-moved', 'general');
    moveThreadRow('r-moved');

    expect(await routeOfNewThread()).toBe('r-moved');
  });
});
