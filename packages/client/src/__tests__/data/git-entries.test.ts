import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { GitStatusInfo, Thread } from '@funny/shared';

import { readProjectGitStatus, readThreadGitStatus } from '@/data/git/read';
import {
  getGitData,
  nextGitSeq,
  writeProjectStatus,
  writePullRequest,
  writeStatuses,
} from '@/data/git/store';
import { seedProjectCurrentBranches } from '@/data/projects/testing';
import { buildThread, seedProjectThreads } from '@/data/threads/testing';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

/** The entries of `data/git`: one per checkout, one per branch comparison. */

function status(threadId: string, over: Partial<GitStatusInfo> = {}): GitStatusInfo {
  return {
    threadId,
    branchKey: `any:${threadId}`,
    state: 'clean',
    dirtyFileCount: 0,
    unpushedCommitCount: 0,
    unpulledCommitCount: 0,
    hasRemoteBranch: true,
    isMergedIntoBase: false,
    linesAdded: 0,
    linesDeleted: 0,
    ...over,
  };
}
const dirty = (threadId: string, linesAdded: number, over: Partial<GitStatusInfo> = {}) =>
  status(threadId, { state: 'dirty', dirtyFileCount: 1, linesAdded, ...over });

const thread = (id: string, over: Partial<Thread> = {}) => buildThread({ id, branch: id, ...over });
const show = (...threads: Thread[]) => seedProjectThreads({ p1: threads });

const project = (...statuses: GitStatusInfo[]) =>
  writeStatuses(statuses, { kind: 'project', seq: nextGitSeq(getGitData()) });
const folder = (...statuses: GitStatusInfo[]) =>
  writeStatuses(statuses, { kind: 'folder', seq: nextGitSeq(getGitData()) });

beforeEach(() => void installTestDataLayer('u1'));
afterEach(() => resetTestDataLayer());

describe('a thread on a branch that is not checked out', () => {
  beforeEach(() => {
    show(thread('a'), thread('b'));
    project(status('a', { linesAdded: 40 }), dirty('b', 7));
  });

  test("shows its branch's lines and none of the folder's changes", () => {
    expect(readThreadGitStatus('a')).toMatchObject({ state: 'clean', linesAdded: 40 });
    expect(readThreadGitStatus('b')).toMatchObject({ state: 'dirty', linesAdded: 7 });
  });

  test("its clean answer does not hide the folder's changes", () => {
    project(status('a', { linesAdded: 41 }));
    expect(readThreadGitStatus('a')?.linesAdded).toBe(41);
    expect(readThreadGitStatus('b')?.linesAdded).toBe(7);
  });

  test("an answer about the folder is never taken for its branch's", () => {
    const askAgain = folder(dirty('a', 9, { unpushedCommitCount: 5 }));
    expect(askAgain).toEqual(['a']);
    expect(readThreadGitStatus('a')).toMatchObject({ linesAdded: 40, unpushedCommitCount: 0 });
    expect(readThreadGitStatus('b')?.linesAdded).toBe(9);
  });

  test('shows the changes once its branch is the one checked out', () => {
    project(status('b', { linesAdded: 3 }), dirty('a', 8));
    expect(readThreadGitStatus('a')).toMatchObject({ state: 'dirty', linesAdded: 8 });
    expect(readThreadGitStatus('b')).toMatchObject({ state: 'clean', linesAdded: 3 });
  });
});

test('the branch listing tells which clean branch is checked out', () => {
  show(thread('a'), thread('b'));
  project(dirty('b', 7));
  // The listing was read after: `b` was committed, then `a` checked out.
  seedProjectCurrentBranches({ p1: 'a' });
  project(status('a'), status('b'));
  expect(getGitData().checkouts.read('p1:root')).toMatchObject({ branch: 'a', filesChanged: 0 });
});

test('two threads with different bases keep their own comparison and share the changes', () => {
  show(
    thread('one', { branch: 'main', baseBranch: 'v1' }),
    thread('two', { branch: 'main', baseBranch: 'v2' }),
  );
  seedProjectCurrentBranches({ p1: 'main' });
  project(status('one', { unpushedCommitCount: 1 }), status('two', { unpushedCommitCount: 2 }));

  folder(dirty('one', 3, { unpushedCommitCount: 1 }));
  expect(readThreadGitStatus('one')).toMatchObject({ linesAdded: 3, unpushedCommitCount: 1 });
  expect(readThreadGitStatus('two')).toMatchObject({
    state: 'dirty',
    linesAdded: 3,
    unpushedCommitCount: 2,
  });
});

describe('a runner that tells uncommitted and committed lines apart', () => {
  const lines = (linesAdded: number) => ({ linesAdded, linesDeleted: 0 });

  test('a clean folder has no lines to show, and proves which branch is checked out', () => {
    show(thread('a'), thread('b'));
    seedProjectCurrentBranches({ p1: 'b' });
    project(
      status('a', { uncommitted: lines(0), againstBase: lines(40) }),
      status('b', { linesAdded: 7, againstBase: lines(7) }),
    );
    // What the branch committed is not a change of its folder.
    expect(readThreadGitStatus('a')).toMatchObject({ state: 'clean', linesAdded: 0 });
    expect(readThreadGitStatus('b')).toMatchObject({ state: 'clean', linesAdded: 7 });
    expect(getGitData().checkouts.read('p1:root')).toMatchObject({ branch: 'a', filesChanged: 0 });
  });

  test("a dirty folder's answer also tells the branch's committed lines", () => {
    show(thread('a'), thread('b'));
    project(dirty('a', 5, { uncommitted: lines(5), againstBase: lines(40) }));
    expect(readThreadGitStatus('a')).toMatchObject({ state: 'dirty', linesAdded: 5 });
    // Another branch is checked out: the thread shows its branch's lines at once.
    project(dirty('b', 2, { uncommitted: lines(2), againstBase: lines(9) }));
    expect(readThreadGitStatus('a')).toMatchObject({ state: 'pushed', linesAdded: 40 });
    expect(readThreadGitStatus('b')).toMatchObject({ state: 'dirty', linesAdded: 2 });
  });
});

test('a project and its local thread share one checkout', () => {
  show(thread('main'));
  project(dirty('main', 5));
  writeProjectStatus('p1', dirty('', 6), nextGitSeq(getGitData()));
  expect(readThreadGitStatus('main')?.linesAdded).toBe(6);
  expect(readProjectGitStatus('p1')?.linesAdded).toBe(6);

  folder(dirty('main', 9));
  expect(readProjectGitStatus('p1')?.linesAdded).toBe(9);
});

test('two threads in one worktree show the same changes', () => {
  const at = { mode: 'worktree', branch: 'feat', worktreePath: '/wt/feat' } as const;
  show(thread('one', at), thread('two', { ...at, worktreePath: '/wt/feat/' }));
  project(status('one'), status('two'));
  folder(dirty('one', 4));
  expect(readThreadGitStatus('two')?.linesAdded).toBe(4);
});

test('a detached HEAD: a thread that names no branch follows the folder, the others do not', () => {
  show(thread('loose', { branch: undefined }), thread('a'));
  project(status('a', { linesAdded: 2 }), status('loose', { hasRemoteBranch: false }));
  folder(dirty('loose', 6, { unpushedCommitCount: 1 }));
  expect(readThreadGitStatus('loose')).toMatchObject({ linesAdded: 6, unpushedCommitCount: 1 });
  expect(readThreadGitStatus('a')).toMatchObject({ state: 'clean', linesAdded: 2 });

  // The project's request does not compare a thread with no branch: its zeros mean nothing.
  project(status('loose'));
  expect(readThreadGitStatus('loose')?.unpushedCommitCount).toBe(1);
});

test('a missing worktree shows no counts, until it is back', () => {
  show(thread('a', { mode: 'worktree', worktreePath: '/wt/a' }));
  project(dirty('a', 5));
  project(status('a', { worktreeMissing: true }));
  expect(readThreadGitStatus('a')).toMatchObject({ worktreeMissing: true, linesAdded: 0 });
  project(dirty('a', 5));
  expect(readThreadGitStatus('a')).toMatchObject({ linesAdded: 5 });
  expect(readThreadGitStatus('a')?.worktreeMissing).toBeUndefined();
});

test("a worktree not created yet shows nothing, and never the project folder's changes", () => {
  show(thread('new', { mode: 'worktree', branch: 'main', status: 'setting_up' }), thread('main'));
  project(dirty('new', 5), dirty('main', 5));
  expect(readThreadGitStatus('new')).toBeUndefined();
});

test('a removed worktree keeps its pull request, without uncommitted changes', () => {
  show(thread('old', { mode: 'worktree' }));
  // Its branch is checked out in the project's folder now.
  project(dirty('old', 5, { prNumber: 3, prState: 'MERGED' }));
  expect(readThreadGitStatus('old')).toMatchObject({ prNumber: 3, linesAdded: 0 });
});

test("a merged thread does not take the project folder's changes", () => {
  show(thread('done', { branch: undefined, baseBranch: 'main' }), thread('main'));
  project(status('done', { state: 'merged', branchKey: 'tid:done' }), dirty('main', 5));
  expect(readThreadGitStatus('done')).toMatchObject({ state: 'merged', linesAdded: 0 });
});

test("a sandbox's and another user's checkout stay apart from the viewer's own", () => {
  show(
    thread('box', { branch: 'main', runtime: 'sandbox' }),
    thread('theirs', { branch: 'main', userId: 'u2' }),
    thread('mine', { branch: 'main' }),
  );
  project(dirty('mine', 1));
  folder(dirty('box', 2), dirty('theirs', 3));
  const lines = ['mine', 'box', 'theirs'].map((id) => readThreadGitStatus(id)?.linesAdded);
  expect(lines).toEqual([1, 2, 3]);
});

// Regression: the server did not tell the runner which threads run in a sandbox,
// so the project's answer gave them the state of the viewer's own folder.
test("the project's answer says nothing about a sandbox", () => {
  show(thread('box', { branch: 'main', runtime: 'sandbox' }), thread('mine', { branch: 'main' }));
  project(dirty('mine', 1), dirty('box', 1));
  expect(readThreadGitStatus('box')).toBeUndefined();
  folder(dirty('box', 2));
  project(dirty('mine', 1), dirty('box', 1));
  expect(readThreadGitStatus('box')).toMatchObject({ linesAdded: 2 });
});

test('a late answer does not replace a newer one, in either entry', () => {
  show(thread('main'));
  const data = getGitData();
  const late = nextGitSeq(data);
  folder(status('main', { unpulledCommitCount: 0 }));
  writeStatuses([dirty('main', 5, { unpulledCommitCount: 2 })], { kind: 'project', seq: late });
  expect(readThreadGitStatus('main')).toMatchObject({ state: 'clean', unpulledCommitCount: 0 });
});

test('an answer that says the same keeps the rows, so nothing renders', () => {
  show(thread('main'));
  project(dirty('main', 5));
  const { checkouts, comparisons } = getGitData();
  const checkout = checkouts.getSynced('p1:root')!;
  const comparison = comparisons.getSynced('p1:main..')!;
  project(dirty('main', 5));
  expect(checkouts.getSynced('p1:root')).toBe(checkout);
  expect(comparisons.getSynced('p1:main..')).toBe(comparison);
});

test('a pull request is added to the comparison, and only to a known one', () => {
  show(thread('main'));
  const pr = { prNumber: 51, prUrl: 'https://example.test/51', prState: 'OPEN' } as const;
  expect(writePullRequest('main', pr)).toBe(false);
  project(dirty('main', 5));
  expect(writePullRequest('main', pr)).toBe(true);
  expect(readThreadGitStatus('main')).toMatchObject({ linesAdded: 5, ...pr });
});
