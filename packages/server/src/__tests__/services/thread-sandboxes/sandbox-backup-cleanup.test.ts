import { describe, expect, test } from 'bun:test';

import {
  createGithubCopyDeleter,
  createSandboxBackupCleanup,
  type DeletedThreadCopy,
} from '../../../services/thread-sandboxes/sandbox-backup-cleanup.js';

const DAY = 24 * 60 * 60_000;
const copy: DeletedThreadCopy = { threadId: 't1', userId: 'alice', repo: 'acme/app' };

describe('sandbox backup cleanup', () => {
  test('asks for threads deleted 30 days ago or more, at most once a day', async () => {
    let now = Date.parse('2026-12-31T00:00:00.000Z');
    const windows: string[][] = [];
    const deleted: string[] = [];
    const cleanup = createSandboxBackupCleanup({
      now: () => now,
      deletedBetween: async (from, to) => {
        windows.push([from, to]);
        return [copy, { ...copy, threadId: 't2' }];
      },
      deleteCopy: async ({ threadId }) => {
        deleted.push(threadId);
        return threadId === 't1' ? 'GitHub answered 500' : null;
      },
    });
    await cleanup.pass();
    now += DAY / 2;
    await cleanup.pass();
    expect(windows).toEqual([['2026-11-24T00:00:00.000Z', '2026-12-01T00:00:00.000Z']]);
    // One that fails does not hold the others; the next day's pass asks again.
    expect(deleted).toEqual(['t1', 't2']);
    now += DAY / 2;
    await cleanup.pass();
    expect(windows).toHaveLength(2);
  });

  const deleterAnswering = (status: number) => {
    const calls: Array<{ url: string; method?: string }> = [];
    const fetchFake = Object.assign(
      async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), method: init?.method });
        return new Response(status === 204 ? null : '{}', { status });
      },
      { preconnect: () => {} },
    );
    const remove = createGithubCopyDeleter({
      fetch: fetchFake,
      token: async () => ({ token: 'ghs_app' }),
    });
    return { calls, remove };
  };

  test("deletes exactly the thread's hidden ref", async () => {
    const { calls, remove } = deleterAnswering(204);
    expect(await remove(copy)).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe('DELETE');
    expect(calls[0]!.url).toEndWith('/repos/acme/app/git/refs/funny/backup/t1');
  });

  test('a copy already gone is done; any other refusal is reported', async () => {
    expect(await deleterAnswering(422).remove(copy)).toBeNull();
    expect(await deleterAnswering(403).remove(copy)).toBe('GitHub answered 403');
    const noAccess = createGithubCopyDeleter({ token: async () => ({ refused: 'no access' }) });
    expect(await noAccess(copy)).toBe('no access');
  });
});
