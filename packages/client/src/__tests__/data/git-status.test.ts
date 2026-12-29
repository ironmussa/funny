import { describe, test, expect, vi, beforeEach, afterEach, mock } from 'bun:test';

import type { GitStatusInfo, Thread } from '@funny/shared';
import type { DomainError } from '@funny/shared/errors';
import { rootCheckoutKey } from '@funny/shared/git-checkout';
import { mocked, waitFor } from '@funny/test-kit';
import { okAsync, errAsync, ResultAsync } from 'neverthrow';

import {
  flushMicrotasks,
  installTestDataLayer,
  resetTestDataLayer,
} from '../helpers/data-layer-harness';

mock.module('@/lib/api/git', () => ({
  gitApi: {
    getGitStatuses: vi.fn(),
    getGitStatus: vi.fn(),
    projectGitStatus: vi.fn(),
  },
}));

import {
  applyGitStatusEvent,
  applyPRMetadata,
  ensureStatusForThreads,
  fetchForProject,
  fetchForThread,
  fetchProjectStatus,
  forgetMissingWorktree,
  markGitStatusStale,
  refetchThreadStatuses,
  refreshScopedProjects,
} from '@/data/git/actions';
import { readProjectGitStatus, readThreadGitStatus } from '@/data/git/read';
import { clearGitStatusScope, resetGitStatusScopes, setGitStatusScope } from '@/data/git/scopes';
import { getGitData } from '@/data/git/store';
import { seedGitStatus, withNamedLines } from '@/data/git/testing';
import { buildThread, seedProjectThreads } from '@/data/threads/testing';
import { gitApi } from '@/lib/api/git';

const mockApi = mocked(gitApi);

function makeStatus(threadId: string, overrides: Partial<GitStatusInfo> = {}): GitStatusInfo {
  return withNamedLines({
    threadId,
    branchKey: '',
    state: 'dirty',
    dirtyFileCount: 3,
    unpushedCommitCount: 1,
    unpulledCommitCount: 0,
    hasRemoteBranch: true,
    isMergedIntoBase: false,
    linesAdded: 10,
    linesDeleted: 2,
    ...overrides,
  });
}
const clean = { state: 'pushed', dirtyFileCount: 0, unpushedCommitCount: 0 } as const;

const local = (id: string, branch: string | undefined, over: Partial<Thread> = {}) =>
  buildThread({ id, branch, ...over });
const worktree = (id: string, over: Partial<Thread> = {}) =>
  buildThread({ id, mode: 'worktree', branch: `b-${id}`, worktreePath: `/wt/${id}`, ...over });
/** A thread only a request of its own can answer. */
const sandbox = (id: string) =>
  buildThread({ id, branch: 'main', runtime: 'sandbox', sessionId: 's' });

/** An answer that arrives when `trigger` is called. */
function deferredOk<T>(): { trigger: (value: T) => void; result: ResultAsync<T, never> } {
  let trigger!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (trigger = resolve));
  return { trigger, result: ResultAsync.fromSafePromise(promise) };
}

afterEach(() => resetTestDataLayer());

describe('git status data', () => {
  beforeEach(() => {
    installTestDataLayer('u1');
    resetGitStatusScopes();
    // A view that shows every thread of both projects, as Kanban registers.
    setGitStatusScope('all-threads', { p1: 'all', p2: 'all' });
    vi.clearAllMocks();
    mockApi.getGitStatuses.mockReset().mockReturnValue(okAsync({ statuses: [] }));
    mockApi.getGitStatus.mockReset();
  });

  describe('fetchForProject', () => {
    test('writes what the answer says of each thread', async () => {
      seedProjectThreads({ p1: [local('t1', 'main'), local('t2', 'feature')] });
      const s1 = makeStatus('t1');
      const s2 = makeStatus('t2', clean);
      mockApi.getGitStatuses.mockReturnValueOnce(okAsync({ statuses: [s1, s2] }));

      expect(readThreadGitStatus('t1')).toBeUndefined();
      await fetchForProject('p1');

      const { branchKey: _1, uncommitted: _u, ...shown1 } = s1;
      const { branchKey: _2, againstBase: _a, ...shown2 } = s2;
      expect(readThreadGitStatus('t1')).toMatchObject(shown1);
      expect(readThreadGitStatus('t2')).toMatchObject(shown2);
    });

    test('a failure keeps the state there was, and is reused like a result', async () => {
      const t1 = local('t1', 'main');
      seedProjectThreads({ p1: [t1] });
      seedGitStatus([[t1, makeStatus('t1')]]);
      const error: DomainError = { type: 'INTERNAL', message: 'Server error' };
      mockApi.getGitStatuses.mockReturnValue(errAsync(error));

      await fetchForProject('p1');
      await fetchForProject('p1');

      expect(readThreadGitStatus('t1')?.linesAdded).toBe(10);
      expect(mockApi.getGitStatuses).toHaveBeenCalledTimes(1);
    });

    test('concurrent calls share one request', async () => {
      const answer = deferredOk<{ statuses: GitStatusInfo[] }>();
      mockApi.getGitStatuses.mockReturnValue(answer.result);
      const calls = [fetchForProject('p1'), fetchForProject('p1')];
      answer.trigger({ statuses: [] });
      await Promise.all(calls);
      expect(mockApi.getGitStatuses).toHaveBeenCalledTimes(1);
    });
  });

  // One question, one request (openspec `git-repository-per-checkout`, D4).
  describe('who answers for a thread', () => {
    const asked = () => mockApi.getGitStatuses.mock.calls.map(([, , ids]) => ids ?? 'all');

    beforeEach(() => {
      seedProjectThreads({
        p1: [local('t1', 'main'), worktree('t2'), worktree('t3')],
      });
    });

    test("the open thread goes in its project's request, whoever asks first", async () => {
      await Promise.all([fetchForThread('t1'), fetchForProject('p1')]);
      await Promise.all([fetchForProject('p1'), fetchForThread('t2')]);
      expect(asked()).toEqual(['all']);
      expect(mockApi.getGitStatus).not.toHaveBeenCalled();
    });

    test('one in flight answers it too', async () => {
      const answer = deferredOk<{ statuses: GitStatusInfo[] }>();
      mockApi.getGitStatuses.mockReturnValue(answer.result);
      const list = fetchForProject('p1');
      await flushMicrotasks(10);
      const open = fetchForThread('t1');
      await flushMicrotasks(10);
      answer.trigger({ statuses: [makeStatus('t1')] });
      await Promise.all([list, open]);
      expect(asked()).toEqual(['all']);
      expect(readThreadGitStatus('t1')?.linesAdded).toBe(10);
    });

    test('threads the project request did not name are asked for together', async () => {
      resetGitStatusScopes();
      setGitStatusScope('sidebar', { p1: ['t1'] });
      await fetchForProject('p1');
      await Promise.all(['t1', 't2', 't3', 't2'].map((id) => fetchForThread(id)));
      expect(asked()).toEqual([['t1'], ['t2', 't3']]);
    });

    test('after an action an older answer will not do, in flight or fresh', async () => {
      const old = deferredOk<{ statuses: GitStatusInfo[] }>();
      mockApi.getGitStatuses.mockReturnValueOnce(old.result);
      const list = fetchForProject('p1');
      await flushMicrotasks(10);
      await fetchForThread('t1', true);
      old.trigger({ statuses: [] });
      await list;
      await fetchForThread('t1', true);
      expect(asked()).toEqual(['all', ['t1'], ['t1']]);
    });

    test("after an action the project's own forced request answers for it", async () => {
      await fetchForProject('p1');
      await Promise.all([fetchForThread('t1', true), fetchForProject('p1', true)]);
      expect(asked()).toEqual(['all', 'all']);
    });

    // Regression: one commit made the graph ask for its thread and the notice's
    // handler for every thread on the branch, that one included.
    test('two reactions to one change make one request', async () => {
      await Promise.all([fetchForThread('t1', true), refetchThreadStatuses('p1', ['t1', 't2'])]);
      expect(asked()).toEqual([['t1', 't2']]);
    });

    test('a thread that names no branch is looked at in its folder', async () => {
      seedProjectThreads({ p1: [local('t1', undefined)] });
      mockApi.getGitStatus.mockReturnValue(okAsync(makeStatus('t1')));
      await fetchForThread('t1');
      expect(mockApi.getGitStatus).toHaveBeenCalledTimes(1);
      expect(asked()).toEqual([]);
      expect(readThreadGitStatus('t1')?.linesAdded).toBe(10);
    });
  });

  describe('a thread with a request of its own', () => {
    beforeEach(() => seedProjectThreads({ p1: [sandbox('box'), worktree('t1')] }));

    test('writes its answer; a failure writes nothing', async () => {
      const error: DomainError = { type: 'NOT_FOUND', message: 'Thread not found' };
      mockApi.getGitStatus.mockReturnValueOnce(errAsync(error));
      await fetchForThread('box');
      expect(readThreadGitStatus('box')).toBeUndefined();

      mockApi.getGitStatus.mockReturnValueOnce(okAsync(makeStatus('box')));
      await fetchForThread('box', true);
      expect(readThreadGitStatus('box')).toMatchObject({ linesAdded: 10, state: 'dirty' });
    });

    test('concurrent calls share one request; a failed one is asked again once forced', async () => {
      const error: DomainError = { type: 'CONFLICT', message: 'busy' };
      mockApi.getGitStatus.mockReturnValue(errAsync(error));
      await Promise.all([fetchForThread('box'), fetchForThread('box')]);
      expect(mockApi.getGitStatus).toHaveBeenCalledTimes(1);
      await fetchForThread('box', true);
      expect(mockApi.getGitStatus).toHaveBeenCalledTimes(2);
    });

    test('a refused removed worktree is not asked again until its checkout changes', async () => {
      const gone = { type: 'CONFLICT', message: 'worktree gone', code: 'worktree-missing' };
      mockApi.getGitStatus.mockReturnValue(errAsync(gone as DomainError));
      const archived = (worktreePath: string) =>
        seedProjectThreads({ p1: [worktree('t1', { worktreePath, archived: true })] });
      archived('/wt/old');

      await fetchForThread('t1', true);
      // The thread shows a missing worktree instead of the numbers it had.
      expect(readThreadGitStatus('t1')).toMatchObject({ worktreeMissing: true, linesAdded: 0 });
      await fetchForThread('t1', true); // forced, as git events and the review pane ask
      expect(mockApi.getGitStatus).toHaveBeenCalledTimes(1);

      // Another checkout for the thread: its status is asked again.
      archived('/wt/new');
      await fetchForThread('t1', true);
      expect(mockApi.getGitStatus).toHaveBeenCalledTimes(2);

      // Restored at the same path: forgetting the memo asks again.
      forgetMissingWorktree('t1');
      await fetchForThread('t1', true);
      expect(mockApi.getGitStatus).toHaveBeenCalledTimes(3);
    });
  });

  test("a worktree the project's answer says is gone is not asked for again", async () => {
    seedProjectThreads({ p1: [worktree('t1')] });
    const gone = makeStatus('t1', { ...clean, worktreeMissing: true });
    mockApi.getGitStatuses.mockReturnValue(okAsync({ statuses: [gone] }));
    await fetchForThread('t1', true);
    expect(readThreadGitStatus('t1')?.worktreeMissing).toBe(true);
    await fetchForThread('t1', true);
    expect(mockApi.getGitStatuses).toHaveBeenCalledTimes(1);
  });

  test('threads with no Git to ask about are never asked for', async () => {
    seedProjectThreads({
      p1: [
        worktree('removed', { worktreePath: undefined, status: 'completed' }),
        // A sandbox whose setup failed has no runner.
        buildThread({ id: 'box1', runtime: 'sandbox', status: 'failed', sessionId: undefined }),
      ],
      '': [buildThread({ id: 'scratch1', isScratch: true, projectId: '' })],
    });
    for (const id of ['removed', 'box1', 'scratch1']) await fetchForThread(id, true);
    expect(mockApi.getGitStatus).not.toHaveBeenCalled();
    expect(mockApi.getGitStatuses).not.toHaveBeenCalled();
  });

  describe('git:status event', () => {
    const t1 = local('t1', 'main');
    const t2 = worktree('t2');

    beforeEach(() => {
      seedProjectThreads({ p1: [t1, t2, local('t3', 'main')] });
      seedGitStatus([[t1, makeStatus('t1', { dirtyFileCount: 5 })]]);
    });

    test('changes the threads it names and leaves the others', () => {
      applyGitStatusEvent([makeStatus('t2', clean)]);
      expect(readThreadGitStatus('t1')?.dirtyFileCount).toBe(5);
      expect(readThreadGitStatus('t2')).toMatchObject(clean);

      applyGitStatusEvent([makeStatus('t1', clean)]);
      expect(readThreadGitStatus('t1')).toMatchObject(clean);
    });

    test('threads that share a folder show the same', () => {
      applyGitStatusEvent([makeStatus('t1', { dirtyFileCount: 7 })]);
      expect(readThreadGitStatus('t3')).toMatchObject({ dirtyFileCount: 7, linesAdded: 10 });
    });

    test('an event that says the same writes nothing', () => {
      const read = () => getGitData().checkouts.getSynced(rootCheckoutKey('p1'));
      const before = read();
      applyGitStatusEvent([makeStatus('t1', { dirtyFileCount: 5 })]);
      expect(read()).toBe(before);
    });

    // Regression (#849): the badge went out while the runner asked GitHub again.
    test('a status that does not know the pull request keeps the one shown', () => {
      const pr = {
        prNumber: 9,
        prUrl: 'https://github.com/acme/repo/pull/9',
        prState: 'OPEN',
      } as const;
      applyGitStatusEvent([makeStatus('t1', pr)]);
      applyGitStatusEvent([makeStatus('t1', { dirtyFileCount: 7, prUnknown: true })]);
      expect(readThreadGitStatus('t1')).toMatchObject({ ...pr, dirtyFileCount: 7 });

      applyGitStatusEvent([makeStatus('t1', { dirtyFileCount: 7 })]);
      expect(readThreadGitStatus('t1')?.prNumber).toBeUndefined();
    });

    test('a late pull request changes nothing else', () => {
      const late = makeStatus('t1', { ...clean, prNumber: 9, prState: 'OPEN' });
      applyGitStatusEvent([late], { prOnly: true });
      expect(readThreadGitStatus('t1')).toMatchObject({ prNumber: 9, dirtyFileCount: 5 });
    });
  });

  describe('applyPRMetadata', () => {
    const pr = {
      prNumber: 51,
      prUrl: 'https://github.com/acme/repo/pull/51',
      prState: 'OPEN',
    } as const;

    test('adds the pull request without changing the counts', () => {
      const thread = local('t1', 'feature/pr');
      seedProjectThreads({ p1: [thread] });
      seedGitStatus([[thread, makeStatus('t1')]]);
      const before = readThreadGitStatus('t1');
      applyPRMetadata('t1', pr);
      expect(readThreadGitStatus('t1')).toEqual({ ...before!, ...pr });
    });

    test('does nothing for a thread with no status yet', () => {
      seedProjectThreads({ p1: [local('t1', 'main')] });
      applyPRMetadata('t1', pr);
      expect(readThreadGitStatus('t1')).toBeUndefined();
    });
  });

  // Regression: the pull badge came back and stuck. A bulk request made BEFORE a
  // pull answered `behind: 5` after the one made because of it had said 0.
  describe('a late answer', () => {
    beforeEach(() => seedProjectThreads({ p1: [local('t1', 'main')] }));
    const behind = (unpulledCommitCount: number) => makeStatus('t1', { unpulledCommitCount });
    const shown = () => readThreadGitStatus('t1')?.unpulledCommitCount;

    test.each(['request', 'event'])('does not replace a newer %s', async (newer) => {
      const late = deferredOk<{ statuses: GitStatusInfo[] }>();
      mockApi.getGitStatuses
        .mockReturnValueOnce(late.result)
        .mockReturnValueOnce(okAsync({ statuses: [behind(0)] }));
      const list = fetchForProject('p1');
      await flushMicrotasks(10);

      if (newer === 'request') await fetchForThread('t1', true);
      else applyGitStatusEvent([behind(0)]);
      expect(shown()).toBe(0);

      late.trigger({ statuses: [behind(5)] });
      await list;
      expect(shown()).toBe(0);
    });

    test('a later request still replaces it', async () => {
      mockApi.getGitStatuses
        .mockReturnValueOnce(okAsync({ statuses: [behind(0)] }))
        .mockReturnValueOnce(okAsync({ statuses: [behind(4)] }));
      await fetchForThread('t1', true);
      expect(shown()).toBe(0);
      await fetchForThread('t1', true);
      expect(shown()).toBe(4);
    });
  });

  describe("the project's folder", () => {
    const { threadId: _t, ...answer } = makeStatus('');

    test("stores the project's own status", async () => {
      mockApi.projectGitStatus.mockReturnValueOnce(okAsync(answer));
      await fetchProjectStatus('p1');
      expect(readProjectGitStatus('p1')).toMatchObject({ dirtyFileCount: 3, linesAdded: 10 });
    });

    // The project and a local thread on its branch are one folder: whichever
    // learned of its changes last, both show them.
    test('has one state with the local thread that works in it', async () => {
      const t1 = local('t1', 'main');
      seedProjectThreads({ p1: [t1] });
      seedGitStatus([[t1, makeStatus('t1')]], { projects: { p1: makeStatus('') } });

      applyGitStatusEvent([makeStatus('t1', { dirtyFileCount: 1, linesAdded: 77 })]);
      expect(readProjectGitStatus('p1')).toMatchObject({ dirtyFileCount: 1, linesAdded: 77 });

      const edited = makeStatus('', { dirtyFileCount: 4, linesAdded: 88 });
      mockApi.projectGitStatus.mockReturnValueOnce(okAsync(edited));
      await fetchProjectStatus('p1', true);
      expect(readThreadGitStatus('t1')).toMatchObject({ dirtyFileCount: 4, linesAdded: 88 });
    });
  });

  describe('ensureStatusForThreads', () => {
    test('never covers a sandbox or a scratch thread', () => {
      ensureStatusForThreads([
        { id: 'box1', projectId: 'p1', mode: 'local', runtime: 'sandbox' },
        buildThread({ id: 'scratch1', projectId: '', isScratch: true }),
      ]);
      expect(mockApi.getGitStatuses).not.toHaveBeenCalled();
    });

    test('makes one request per project with an unknown thread, never one per thread', async () => {
      const known = local('t1', 'main');
      seedGitStatus([[known, makeStatus('t1')]]);
      ensureStatusForThreads([known]);
      expect(mockApi.getGitStatuses).not.toHaveBeenCalled();

      ensureStatusForThreads([
        known,
        worktree('a1'),
        worktree('a2'),
        worktree('b1', { projectId: 'p2' }),
      ]);
      await waitFor(() => expect(mockApi.getGitStatuses).toHaveBeenCalledTimes(2));
      expect(mockApi.getGitStatuses.mock.calls.map(([id]) => id)).toEqual(['p1', 'p2']);
      expect(mockApi.getGitStatus).not.toHaveBeenCalled();
    });
  });

  describe('thread scope', () => {
    beforeEach(() => {
      resetGitStatusScopes();
      mockApi.getGitStatuses.mockReturnValue(okAsync({ statuses: [] }));
    });

    test('requests only the union of registered visible threads', async () => {
      setGitStatusScope('sidebar', { p1: ['t2', 't1'] });
      setGitStatusScope('activity', { p1: ['t3'], p2: ['x1'] });

      await fetchForProject('p1');

      expect(mockApi.getGitStatuses).toHaveBeenCalledWith('p1', expect.any(AbortSignal), [
        't1',
        't2',
        't3',
      ]);
    });

    test('the periodic refresh asks every project a view shows, and no other', async () => {
      setGitStatusScope('sidebar', { p1: ['t1'] });
      setGitStatusScope('kanban', { p2: 'all' });

      refreshScopedProjects();

      await waitFor(() => expect(mockApi.getGitStatuses).toHaveBeenCalledTimes(2));
      expect(mockApi.getGitStatuses).toHaveBeenCalledWith('p1', expect.any(AbortSignal), ['t1']);
      expect(mockApi.getGitStatuses).toHaveBeenCalledWith('p2', expect.any(AbortSignal));
    });

    test("an 'all' registration requests the whole project", async () => {
      setGitStatusScope('sidebar', { p1: ['t1'] });
      setGitStatusScope('kanban', { p1: 'all' });

      await fetchForProject('p1');

      expect(mockApi.getGitStatuses).toHaveBeenCalledWith('p1', expect.any(AbortSignal));
    });

    // Regression: a project no view showed was asked whole, so each connect
    // made the runner compute every thread of every loaded project.
    test('a project no mounted view shows is not requested', async () => {
      setGitStatusScope('sidebar', { p1: ['t1'] });
      clearGitStatusScope('sidebar');

      await fetchForProject('p1');
      await fetchForProject('p2', true);
      ensureStatusForThreads([{ id: 't1', projectId: 'p1', mode: 'local', branch: 'main' }]);

      expect(mockApi.getGitStatuses).not.toHaveBeenCalled();
    });

    // Regression: each card of a board registers its own thread; the request
    // the first one started was built from its thread alone, and the others
    // joined it, so their badges stayed empty.
    test('views that register in the same tick share one request covering all of them', async () => {
      setGitStatusScope('card-1', { p1: ['t1'] });
      const first = fetchForProject('p1');
      setGitStatusScope('card-2', { p1: ['t2'] });
      const second = fetchForProject('p1');
      await Promise.all([first, second]);

      expect(mockApi.getGitStatuses).toHaveBeenCalledTimes(1);
      expect(mockApi.getGitStatuses).toHaveBeenCalledWith('p1', expect.any(AbortSignal), [
        't1',
        't2',
      ]);

      // Both are covered: asking again within the freshness period reuses it.
      await fetchForProject('p1');
      expect(mockApi.getGitStatuses).toHaveBeenCalledTimes(1);
    });

    // Regression: the list arrived just after the open thread was asked for, and
    // every status was asked for again.
    test('threads that appear are asked for alone; hiding some asks for nothing', async () => {
      const asked = () => mockApi.getGitStatuses.mock.calls.map(([, , ids]) => ids ?? 'all');
      setGitStatusScope('sidebar', { p1: ['t1', 't2'] });
      await fetchForProject('p1');
      setGitStatusScope('sidebar', { p1: ['t1'] });
      await fetchForProject('p1');
      expect(asked()).toEqual([['t1', 't2']]);

      setGitStatusScope('sidebar', { p1: ['t1', 't3'] });
      await fetchForProject('p1');
      await fetchForProject('p1');
      expect(asked()).toEqual([['t1', 't2'], ['t3']]);

      // The whole project is more than the threads held here.
      setGitStatusScope('kanban', { p1: 'all' });
      await fetchForProject('p1');
      expect(asked()).toEqual([['t1', 't2'], ['t3'], 'all']);
    });

    test('threads that appear while a request is on its way are asked for alone', async () => {
      const answer = deferredOk<{ statuses: GitStatusInfo[] }>();
      mockApi.getGitStatuses.mockReturnValueOnce(answer.result);
      setGitStatusScope('sidebar', { p1: ['t1'] });
      const first = fetchForProject('p1');
      await flushMicrotasks(10);
      setGitStatusScope('sidebar', { p1: ['t1', 't2'] });
      await fetchForProject('p1');
      expect(mockApi.getGitStatuses.mock.calls.map(([, , ids]) => ids)).toEqual([['t1'], ['t2']]);
      answer.trigger({ statuses: [] });
      await first;
    });

    test("the open thread's first question covers what else is shown", async () => {
      seedProjectThreads({ p1: [local('t1', 'main')] });
      setGitStatusScope('sidebar', { p1: ['t1', 't2'] });
      await fetchForThread('t1');
      // The socket connects: nothing is asked again.
      refreshScopedProjects();
      await flushMicrotasks(10);
      expect(mockApi.getGitStatuses.mock.calls.map(([, , ids]) => ids)).toEqual([['t1', 't2']]);
    });
  });

  test('a thread with no row here is not asked for: no view could show it', async () => {
    await fetchForThread('unknown', true);
    expect(mockApi.getGitStatus).not.toHaveBeenCalled();
  });

  test('a project marked stale is asked again within the freshness period', async () => {
    await fetchForProject('p1');
    await fetchForProject('p1');
    expect(mockApi.getGitStatuses).toHaveBeenCalledTimes(1);

    markGitStatusStale(['p1']);
    await fetchForProject('p1');
    expect(mockApi.getGitStatuses).toHaveBeenCalledTimes(2);
  });

  describe('forced requests', () => {
    test('a forced fetch aborts the request in flight and asks again', async () => {
      let firstSignal: AbortSignal | undefined;
      mockApi.getGitStatuses
        .mockImplementationOnce((_pid: string, signal?: AbortSignal) => {
          firstSignal = signal;
          return ResultAsync.fromSafePromise(new Promise<{ statuses: GitStatusInfo[] }>(() => {}));
        })
        .mockReturnValueOnce(okAsync({ statuses: [] }));

      void fetchForProject('p1');
      await waitFor(() => expect(firstSignal).toBeDefined());
      await fetchForProject('p1', true);

      expect(firstSignal?.aborted).toBe(true);
      expect(mockApi.getGitStatuses).toHaveBeenCalledTimes(2);
    });
  });
});
