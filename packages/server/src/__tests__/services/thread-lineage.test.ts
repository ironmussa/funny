/**
 * The line of threads a thread's text came from. The tools that act as the
 * owner are refused when it is unknown, so every way to lose it must read so.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { seedProject, seedThread } from '../helpers/test-db.js';
import { useTestDb } from './github-app/helpers.js';

const { lineHasSteerShare, threadLineage } = await import('../../services/thread-lineage.js');

let testDb: Awaited<ReturnType<typeof useTestDb>>;

beforeEach(async () => {
  testDb = await useTestDb();
  seedProject(testDb.db, { id: 'p1', userId: 'u1' });
});

const thread = (id: string, source: string, parentThreadId?: string, userId = 'u1') =>
  seedThread(testDb.db, { id, projectId: 'p1', userId, source, parentThreadId });

/** `t0` started by hand, and `length` threads after it, each started by the one before. */
function line(length: number) {
  thread('t0', 'web');
  for (let i = 1; i <= length; i++) thread(`t${i}`, 'agent-spawn', `t${i - 1}`);
}

describe('where the text of a thread came from', () => {
  test('a spawned thread and a fork inherit; a thread started by hand does not', async () => {
    thread('root', 'web');
    thread('fork', 'fork', 'root');
    thread('child', 'agent-spawn', 'fork');
    expect(await threadLineage('child')).toEqual({
      ancestorIds: ['fork', 'root'],
      sources: ['fork', 'web'],
      complete: true,
    });
    thread('by-hand', 'web', 'child');
    expect(await threadLineage('by-hand')).toEqual({
      ancestorIds: [],
      sources: [],
      complete: true,
    });
  });

  test("a parent that is gone, unnamed or another user's leaves it unknown", async () => {
    thread('orphan', 'agent-spawn', 'deleted');
    thread('unnamed', 'fork');
    thread('foreign', 'web', undefined, 'u2');
    thread('of-another', 'agent-spawn', 'foreign');
    for (const id of ['orphan', 'unnamed', 'of-another', 'no-such-thread']) {
      expect((await threadLineage(id)).complete).toBe(false);
    }
  });

  test('threads that name each other, and a line too long to follow, end as unknown', async () => {
    thread('a', 'agent-spawn', 'b');
    thread('b', 'agent-spawn', 'a');
    expect((await threadLineage('a')).complete).toBe(false);

    line(51);
    expect((await threadLineage('t49')).complete).toBe(true);
    expect((await threadLineage('t51')).complete).toBe(false);
  });

  test('steer given on any thread of the line counts, and view does not', async () => {
    line(2);
    const share = (threadId: string, level: 'view' | 'steer') =>
      testDb.db.insert(testDb.schema.threadShares).values({
        threadId,
        sharedByUserId: 'u1',
        sharedWithUserId: `reader-of-${level}`,
        level,
        createdAt: new Date().toISOString(),
      });
    await share('t0', 'view');
    expect(await lineHasSteerShare('t2')).toBe(false);
    await share('t0', 'steer');
    expect(await lineHasSteerShare('t2')).toBe(true);
    // A share of a later thread gives nothing on the ones before it.
    await share('t2', 'steer');
    thread('other', 'web');
    expect(await lineHasSteerShare('other')).toBe(false);
  });
});
