import { afterEach, beforeEach, describe, expect, mock, setSystemTime, test, vi } from 'bun:test';

import type { DomainError } from '@funny/shared/errors';
import { err, ok, okAsync, ResultAsync, type Result } from 'neverthrow';

import type { GraphWalk } from '@/data/git/history';

import { deferred, installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

type Diff = Result<{ diff: string }, DomainError>;

const gitApi = {
  getFileDiff: vi.fn(),
  projectFileDiff: vi.fn(),
  getDiffSummary: vi.fn(),
  projectDiffSummary: vi.fn(),
  getGitGraphLog: vi.fn(),
  projectGitGraphLog: vi.fn(),
  getCommitFiles: vi.fn(),
};
mock.module('@/lib/api/git', () => ({ gitApi }));

const { checkoutMayHaveChanged } = await import('@/data/git/ask');
const { askDiffSummary, askFileDiff, recentDiffSummary } = await import('@/data/git/diffs');
const { askCommitFiles, askGraphLog, historyMayHaveChanged } = await import('@/data/git/history');
const { applyGitStatusEvent } = await import('@/data/git/actions');
const { useReviewPaneStore } = await import('@/stores/review-pane-store');
const { buildThread, seedProjectThreads } = await import('@/data/threads/testing');

const thread = (id: string) => ({ threadId: id, projectModeId: null });
const FILE = { path: 'a.ts', staged: false };

/** Requests that answer when the test says so, with the signal of each. */
function slowDiffs() {
  const requests: { answer: (diff: string) => void; signal: AbortSignal }[] = [];
  gitApi.getFileDiff.mockImplementation((_id, _path, _staged, signal: AbortSignal) => {
    const { promise, resolve } = deferred<Diff>();
    requests.push({ answer: (diff) => resolve(ok({ diff })), signal });
    return new ResultAsync(promise);
  });
  return requests;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.clearAllMocks();
  installTestDataLayer('u1');
  seedProjectThreads({
    p1: [
      buildThread({ id: 'a', projectId: 'p1', mode: 'local', branch: 'main' }),
      buildThread({ id: 'b', projectId: 'p1', mode: 'local', branch: 'main' }),
      buildThread({
        id: 'w',
        projectId: 'p1',
        mode: 'worktree',
        branch: 'x',
        worktreePath: '/w/x',
      }),
    ],
  });
  gitApi.getFileDiff.mockImplementation(() => okAsync({ diff: 'one' }));
  gitApi.projectFileDiff.mockImplementation(() => okAsync({ diff: 'one' }));
  gitApi.getDiffSummary.mockImplementation(() =>
    okAsync({ files: [], total: 0, truncated: false }),
  );
});

afterEach(() => {
  setSystemTime();
  resetTestDataLayer();
});

describe('asking Git', () => {
  test('two views of one folder share a file diff, in flight and after', async () => {
    const requests = slowDiffs();
    const card = askFileDiff(thread('a'), FILE);
    const changes = askFileDiff({ threadId: undefined, projectModeId: 'p1' }, FILE);
    await settle();
    requests[0].answer('one');
    expect(await card).toEqual(ok({ diff: 'one' }));
    expect(await changes).toEqual(ok({ diff: 'one' }));
    expect(await askFileDiff(thread('b'), FILE)).toEqual(ok({ diff: 'one' }));
    expect(gitApi.getFileDiff).toHaveBeenCalledTimes(1);
    expect(gitApi.projectFileDiff).not.toHaveBeenCalled();
  });

  test('another folder, side or context is another question', async () => {
    await askFileDiff(thread('a'), FILE);
    await askFileDiff(thread('w'), FILE);
    await askFileDiff(thread('a'), { ...FILE, staged: true });
    await askFileDiff(thread('a'), { ...FILE, context: 'full' });
    expect(gitApi.getFileDiff).toHaveBeenCalledTimes(4);
  });

  test('an answer asked for before a change is not given after it', async () => {
    const requests = slowDiffs();
    const before = askFileDiff(thread('a'), FILE);
    await settle();
    useReviewPaneStore.getState().notifyDirty('b');
    const after = askFileDiff(thread('a'), FILE);
    await settle();
    expect(requests).toHaveLength(2);
    expect(requests[0].signal.aborted).toBe(true);
    requests[0].answer('old');
    requests[1].answer('new');
    expect(await after).toEqual(ok({ diff: 'new' }));
    // The view that asked before the change gets the newer answer too.
    expect(await before).toEqual(ok({ diff: 'new' }));
  });

  test('a change in one folder leaves the answers of another', async () => {
    await askFileDiff(thread('w'), FILE);
    checkoutMayHaveChanged(thread('a'));
    await askFileDiff(thread('w'), FILE);
    expect(gitApi.getFileDiff).toHaveBeenCalledTimes(1);
  });

  test('a view that leaves does not end the request another one waits for', async () => {
    const requests = slowDiffs();
    const leaving = new AbortController();
    const left = askFileDiff(thread('a'), FILE, leaving.signal);
    const stays = askFileDiff(thread('b'), FILE);
    await settle();
    leaving.abort();
    expect((await left).isErr()).toBe(true);
    expect(requests[0].signal.aborted).toBe(false);
    requests[0].answer('one');
    expect(await stays).toEqual(ok({ diff: 'one' }));
  });

  test('the request ends when nobody waits for it, and the next view asks anew', async () => {
    const requests = slowDiffs();
    const leaving = new AbortController();
    const left = askFileDiff(thread('a'), FILE, leaving.signal);
    await settle();
    leaving.abort();
    await left;
    expect(requests[0].signal.aborted).toBe(true);
    const next = askFileDiff(thread('a'), FILE);
    await settle();
    requests[1].answer('two');
    expect(await next).toEqual(ok({ diff: 'two' }));
  });

  test('a failure is told and not kept', async () => {
    const failure: DomainError = { type: 'INTERNAL', message: 'runner offline' };
    gitApi.getFileDiff.mockImplementationOnce(() => new ResultAsync(Promise.resolve(err(failure))));
    expect(await askFileDiff(thread('a'), FILE)).toEqual(err(failure));
    expect(await askFileDiff(thread('a'), FILE)).toEqual(ok({ diff: 'one' }));
  });

  test('an answer is asked for again after a few seconds', async () => {
    setSystemTime(new Date(1_000_000));
    await askFileDiff(thread('a'), FILE);
    setSystemTime(new Date(1_006_000));
    await askFileDiff(thread('a'), FILE);
    expect(gitApi.getFileDiff).toHaveBeenCalledTimes(2);
  });

  test('a summary is reused for a while, until the status finds other files', async () => {
    setSystemTime(new Date(1_000_000));
    await askDiffSummary(thread('a'));
    setSystemTime(new Date(1_014_000));
    expect(recentDiffSummary(thread('b'), 15_000)).toBeDefined();
    setSystemTime(new Date(1_016_000));
    expect(recentDiffSummary(thread('b'), 15_000)).toBeUndefined();

    await askDiffSummary(thread('a'));
    applyGitStatusEvent([
      {
        threadId: 'b',
        branchKey: '',
        state: 'dirty',
        dirtyFileCount: 1,
        unpushedCommitCount: 0,
        unpulledCommitCount: 0,
        hasRemoteBranch: false,
        isMergedIntoBase: false,
        linesAdded: 1,
        linesDeleted: 0,
      },
    ]);
    expect(recentDiffSummary(thread('a'), 15_000)).toBeUndefined();
  });
});

describe('history', () => {
  const WALK: GraphWalk = {
    branchScope: 'unmerged',
    focus: null,
    refFilter: { side: 'both', remotes: [] },
  };
  const PAGE = { limit: 80, skip: 0 };

  test('a page is shared in flight, and read again the next time', async () => {
    const page = { entries: [], hasMore: false, unpushedHashes: [] };
    gitApi.getGitGraphLog.mockImplementation(() => okAsync(page));
    await Promise.all([
      askGraphLog(thread('a'), WALK, PAGE),
      askGraphLog({ threadId: undefined, projectModeId: 'p1' }, WALK, PAGE),
    ]);
    expect(gitApi.getGitGraphLog).toHaveBeenCalledTimes(1);
    expect(gitApi.projectGitGraphLog).not.toHaveBeenCalled();
    await askGraphLog(thread('a'), WALK, PAGE);
    expect(gitApi.getGitGraphLog).toHaveBeenCalledTimes(2);
  });

  test('a page asked for before a ref moved does not answer who asks after', async () => {
    const answers: ((hash: string) => void)[] = [];
    gitApi.getGitGraphLog.mockImplementation(() => {
      const { promise, resolve } = deferred<Result<{ unpushedHashes: string[] }, DomainError>>();
      answers.push((hash) => resolve(ok({ unpushedHashes: [hash] })));
      return new ResultAsync(promise);
    });
    const before = askGraphLog(thread('a'), WALK, PAGE);
    await settle();
    historyMayHaveChanged(thread('a'));
    const after = askGraphLog(thread('a'), WALK, PAGE);
    await settle();
    answers[1]('new');
    answers[0]('old');
    expect((await after)._unsafeUnwrap().unpushedHashes).toEqual(['new']);
    expect((await before)._unsafeUnwrap().unpushedHashes).toEqual(['new']);
  });

  test('a commit is asked for once, whichever checkout of the repository shows it', async () => {
    gitApi.getCommitFiles.mockImplementation(() => okAsync({ files: [] }));
    await askCommitFiles(thread('a'), 'abc');
    checkoutMayHaveChanged(thread('a'));
    await askCommitFiles(thread('w'), 'abc');
    await askCommitFiles(thread('a'), 'def');
    expect(gitApi.getCommitFiles).toHaveBeenCalledTimes(2);
  });
});
