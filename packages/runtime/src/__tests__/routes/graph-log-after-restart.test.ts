/**
 * The commit graph with merged branches hidden, opened after a restart of the
 * runner (#849): a real repository, and a GitHub that answers when the test
 * says so.
 */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { BranchPRInfo } from '@funny/core/git';
import { waitFor } from '@funny/test-kit';
import { Hono } from 'hono';
import { okAsync, ResultAsync } from 'neverthrow';

const lookupPRForBranch = vi.fn();
mock.module('../../services/pr-lookup-source.js', () => ({
  lookupPRForBranch,
  lookupPRsForBranches: vi.fn(),
  listRepoPRs: vi.fn(),
}));

let repo = '';
const actualRegistry = { ...(await import('../../services/service-registry.js')) };
mock.module('../../services/service-registry.js', () => ({
  ...actualRegistry,
  getServices: () => ({
    projects: {
      getProject: async () => ({ id: 'p1', userId: 'user-1', path: repo }),
      isProjectInOrg: async () => false,
      resolveProjectPath: () => okAsync(repo),
    },
  }),
}));
const actualGitService = { ...(await import('../../services/git-service.js')) };
mock.module('../../services/git-service.js', () => ({
  ...actualGitService,
  resolveIdentity: async () => undefined,
}));
mock.module('../../services/git-watcher-service.js', () => ({ watchHistory: async () => false }));

import { logRoutes } from '../../routes/git/log.js';
import {
  getPRInfoCached,
  resetPRInfoCacheForTests,
  setPRBatchWindowForTests,
} from '../../services/pr-info-cache.js';
import { openPRInfoStore, setPRInfoStore, type PRInfoStore } from '../../services/pr-info-store.js';
import { wsBroker } from '../../services/ws-broker.js';
import type { HonoEnv } from '../../types/hono-env.js';

const pr = (prState: BranchPRInfo['prState']): BranchPRInfo => ({
  prNumber: 7,
  prUrl: 'https://github.com/o/r/pull/7',
  prState,
});

let root = '';
let store: PRInfoStore;
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });

/** A branch with a commit of its own, not the one checked out. */
function addBranch(branch: string): void {
  git('checkout', '-q', '-b', branch, 'main');
  git('commit', '-q', '--allow-empty', '-m', branch);
  git('checkout', '-q', 'main');
}

function useStoreOnDisk(): void {
  resetPRInfoCacheForTests();
  setPRBatchWindowForTests(null);
  store = openPRInfoStore(join(root, 'pr-info.db'));
  setPRInfoStore(store);
}

async function answered(branch: string, answer: BranchPRInfo | null): Promise<void> {
  lookupPRForBranch.mockReturnValueOnce(okAsync(answer));
  await getPRInfoCached(repo, branch);
}

/** Every lookup from now on waits for the answer the test gives its branch. */
function holdLookups(): (branch: string, answer: BranchPRInfo | null) => void {
  const held = new Map<string, (answer: BranchPRInfo | null) => void>();
  lookupPRForBranch.mockImplementation((_path: string, branch: string) => {
    const { promise, resolve } = Promise.withResolvers<BranchPRInfo | null>();
    held.set(branch, resolve);
    return ResultAsync.fromSafePromise(promise);
  });
  return (branch, answer) => held.get(branch)!(answer);
}

async function openGraph(): Promise<{ branches: string[]; ms: number }> {
  const app = new Hono<HonoEnv>();
  app.use('*', async (c, next) => {
    c.set('userId', 'user-1');
    c.set('organizationId', null);
    return next();
  });
  app.route('/', logRoutes);
  const startedAt = performance.now();
  const res = await app.request('/project/p1/graph-log?hideMerged=true');
  const ms = performance.now() - startedAt;
  expect(res.status).toBe(200);
  const body: { entries: { refs: { name: string }[] }[] } = await res.json();
  return { branches: body.entries.flatMap((e) => e.refs.map((ref) => ref.name)).sort(), ms };
}

describe('the graph with merged branches hidden, after a restart', () => {
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'funny-graph-restart-')));
    repo = join(root, 'repo');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    git('config', 'user.name', 'T');
    git('config', 'user.email', 't@example.com');
    git('commit', '-q', '--allow-empty', '-m', 'init');
    for (const branch of ['done', 'open', 'none']) {
      addBranch(branch);
    }
    git('branch', 'done-copy', 'done');
    lookupPRForBranch.mockReset();
    useStoreOnDisk();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    store.close();
    resetPRInfoCacheForTests();
    rmSync(root, { recursive: true, force: true });
  });

  /** Every branch was answered days ago, by a runner that has restarted since. */
  async function restartedDaysLater(): Promise<void> {
    vi.setSystemTime(Date.now() - 3 * 24 * 60 * 60_000);
    await answered('done', pr('MERGED'));
    await answered('open', pr('OPEN'));
    await answered('none', null);
    await answered('done-copy', null);
    vi.setSystemTime();
    store.close();
    useStoreOnDisk();
  }

  test('hides them at once, without waiting for GitHub', async () => {
    await restartedDaysLater();
    holdLookups(); // and it never answers

    const { branches, ms } = await openGraph();

    expect(branches).toEqual(['main', 'none', 'open']);
    expect(ms).toBeLessThan(1_400); // the wait for a branch never answered is 1500
  });

  test.each([
    ['a merged branch was used again', 'done', pr('OPEN'), true],
    ['an open one was merged', 'open', pr('MERGED'), true],
    ['a copy of a merged one got its own pull request', 'done-copy', pr('OPEN'), true],
    ['it is still merged', 'done', pr('MERGED'), false],
  ])('asks again, and reloads when %s', async (_name, branch, next, reloads) => {
    await restartedDaysLater();
    const answer = holdLookups();
    const told = vi.spyOn(wsBroker, 'emitToUser').mockImplementation(() => {});
    await openGraph();

    answer(branch, next);
    // The lookup's answer is stored by then, so the reload (if any) was sent.
    await waitFor(() => expect(store.get(`${repo}::${branch}`)?.data).toEqual(next));
    await Bun.sleep(5);
    const events = told.mock.calls.filter(([, event]) => event.type === 'git:refs-updated');
    // The merged filter and the badges each give their own hint.
    expect(events.length > 0).toBe(reloads);
  });

  test('waits for a branch never answered, and not for the ones that were', async () => {
    await restartedDaysLater();
    addBranch('new');
    lookupPRForBranch.mockImplementation((_path: string, branch: string) =>
      ResultAsync.fromSafePromise(
        branch === 'new' ? Bun.sleep(30).then(() => pr('MERGED')) : new Promise<never>(() => {}),
      ),
    );

    const { branches, ms } = await openGraph();

    expect(branches).toEqual(['main', 'none', 'open']);
    expect(ms).toBeLessThan(1_400); // the limit of the wait is 1500
    const asked = lookupPRForBranch.mock.calls.map(([, branch]) => branch);
    expect(asked).toEqual(expect.arrayContaining(['done', 'done-copy', 'none', 'open']));
  });

  test('still waits a little for a branch never answered', async () => {
    await restartedDaysLater();
    addBranch('new');
    lookupPRForBranch.mockImplementation(() =>
      ResultAsync.fromSafePromise(Bun.sleep(30).then(() => pr('MERGED'))),
    );
    expect((await openGraph()).branches).not.toContain('new');
  });
});
