import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';

import type { GitStatusInfo } from '@funny/shared';
import { act, renderHook, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { useBranchUncommittedStats } from '@/components/commit-graph/use-branch-uncommitted-stats';
import { createDataLayer } from '@/data/data-layer';
import { applyGitStatusEvent } from '@/data/git/actions';
import type { Checkout } from '@/data/git/checkouts';
import { useOpenThreadGitStatus } from '@/data/git/hooks';
import { resetGitStatusScopes } from '@/data/git/scopes';
import { seedGitStatus } from '@/data/git/testing';
import { replaceDataLayer } from '@/data/runtime';
import { buildThread, seedProjectThreads } from '@/data/threads/testing';
import { gitApi, type BranchUncommittedStatsDTO } from '@/lib/api/git';
import { notifyUncommittedStatsChanged } from '@/lib/git-history-invalidation';

/**
 * The graph's chips and the prompt's powerline show the same checkout, so they
 * must show the same numbers: they used to keep a copy each, asked for apart,
 * and one was updated without the other. A checkout has one source in the store
 * and is asked for one way only.
 */

const main = buildThread({ id: 't1', projectId: 'p1', mode: 'local', branch: 'main' });
const feat = buildThread({
  id: 't2',
  projectId: 'p1',
  mode: 'worktree',
  branch: 'feat',
  worktreePath: '/wt/feat',
});

const restore: Array<() => void> = [];

/** What the runner counts now in each checkout. */
let onDisk: Record<string, number>;
/** The threads whose status was asked for, one entry per request. */
let statusRequests: string[][];
/** The branches the graph asked for by itself, one entry per request. */
let graphRequests: string[][];

function status(threadId: string, lines: number): GitStatusInfo {
  return {
    threadId,
    branchKey: '',
    state: lines ? 'dirty' : 'clean',
    dirtyFileCount: lines ? 1 : 0,
    unpushedCommitCount: 0,
    unpulledCommitCount: 0,
    hasRemoteBranch: true,
    isMergedIntoBase: false,
    linesAdded: lines,
    linesDeleted: 0,
    uncommitted: { linesAdded: lines, linesDeleted: 0 },
  };
}

function answer(branches?: readonly string[]): BranchUncommittedStatsDTO[] {
  return Object.entries(onDisk)
    .filter(([branch, lines]) => lines > 0 && (!branches || branches.includes(branch)))
    .map(([branch, linesAdded]) => ({
      branch,
      worktreePath: branch === 'main' ? '/repo' : `/wt/${branch}`,
      isCurrent: branch === 'main',
      filesChanged: 1,
      linesAdded,
      linesDeleted: 0,
    }));
}

beforeEach(() => {
  replaceDataLayer(createDataLayer({ userId: null }));
  onDisk = { main: 5, feat: 7, loose: 3 };
  statusRequests = [];
  graphRequests = [];
  resetGitStatusScopes();
  seedProjectThreads({ p1: [main, feat] });
  seedGitStatus([
    [main, status('t1', 5)],
    [feat, status('t2', 7)],
  ]);
  const stats = spyOn(gitApi, 'getBranchUncommittedStats').mockImplementation(
    (_id, _signal, branches) => {
      graphRequests.push([...(branches ?? ['every checkout'])]);
      return okAsync({ stats: answer(branches) });
    },
  );
  const bulk = spyOn(gitApi, 'getGitStatuses').mockImplementation((_id, _signal, threadIds) => {
    statusRequests.push([...(threadIds ?? ['every thread'])]);
    return okAsync({ statuses: [status('t2', onDisk.feat)] });
  });
  restore.push(
    () => stats.mockRestore(),
    () => bulk.mockRestore(),
  );
});
afterEach(() => {
  for (const undo of restore.splice(0)) undo();
});

const summaries = ['main', 'feat', 'loose'].map((branch) => ({
  branch,
  localRef: `refs/heads/${branch}`,
  localHash: 'aaa',
  isCurrent: branch === 'main',
  ahead: 0,
  behind: 0,
  state: 'synced' as const,
  primaryAction: 'none' as const,
}));

const checkouts: Checkout[] = [
  { branch: 'main', path: '/repo', isMain: true },
  { branch: 'feat', path: '/wt/feat', isMain: false },
  { branch: 'loose', path: '/wt/loose', isMain: false },
];

/** The graph of `t1`, beside the powerlines of `t1` and `t2`. */
function open() {
  const { result } = renderHook(() => {
    const mainStatus = useOpenThreadGitStatus('t1');
    const featStatus = useOpenThreadGitStatus('t2');
    const graph = useBranchUncommittedStats({
      visible: true,
      hasGitContext: true,
      effectiveThreadId: 't1',
      projectModeId: null,
      checkouts,
      summaries,
    });
    return {
      powerline: { main: mainStatus?.linesAdded, feat: featStatus?.linesAdded },
      graph: Object.fromEntries([...graph].map(([branch, { linesAdded }]) => [branch, linesAdded])),
    };
  });
  return result;
}

test('each checkout is asked for one way only: by its thread, or by the graph when it has none', async () => {
  const shown = open();
  await waitFor(() => expect(shown.current.graph).toEqual({ main: 5, feat: 7, loose: 3 }));
  expect(graphRequests).toEqual([['loose']]);
  // The graph and both powerlines: one request.
  expect(statusRequests).toEqual([['t1', 't2']]);
});

test('a status event of any checkout reaches the graph and the powerline at once', async () => {
  const shown = open();
  await waitFor(() => expect(shown.current.graph.loose).toBe(3));

  act(() => applyGitStatusEvent([status('t1', 50), status('t2', 9)]));
  expect(shown.current.powerline).toEqual({ main: 50, feat: 9 });
  expect(shown.current.graph).toEqual({ main: 50, feat: 9, loose: 3 });

  act(() => applyGitStatusEvent([status('t2', 0)]));
  expect(shown.current.graph).not.toHaveProperty('feat');

  act(() => applyGitStatusEvent([status('t2', 4)]));
  expect(shown.current.graph.feat).toBe(4);
  expect(graphRequests).toEqual([['loose']]);
});

test('a notice asks only for the checkouts no thread works in', async () => {
  const shown = open();
  await waitFor(() => expect(shown.current.graph.loose).toBe(3));

  onDisk = { main: 5, feat: 7, loose: 30 };
  act(() => notifyUncommittedStatsChanged('t1', ['main', 'feat']));
  act(() => notifyUncommittedStatsChanged('t1', ['feat', 'loose']));
  await waitFor(() => expect(shown.current.graph.loose).toBe(30));
  expect(graphRequests).toEqual([['loose'], ['loose']]);
});

test("a local thread on another branch says nothing about the project folder's changes", async () => {
  act(() => {
    const old = { ...main, branch: 'old' };
    seedProjectThreads({ p1: [old] });
    seedGitStatus([[old, status('t1', 0)]]);
  });
  const shown = open();
  await waitFor(() => expect(shown.current.graph).toEqual({ main: 5, feat: 7, loose: 3 }));
  expect(graphRequests).toEqual([['main', 'feat', 'loose']]);
  expect(statusRequests).toEqual([]);
});

test("a sandbox thread's graph shows its own status and asks for nothing", () => {
  act(() => {
    const box = { ...main, runtime: 'sandbox' as const };
    seedProjectThreads({ p1: [box] });
    seedGitStatus([[box, status('t1', 8)]]);
  });
  const { result } = renderHook(() =>
    useBranchUncommittedStats({
      visible: true,
      hasGitContext: true,
      effectiveThreadId: 't1',
      projectModeId: null,
      checkouts: NONE,
      summaries,
    }),
  );
  expect(result.current.get('main')).toMatchObject({ linesAdded: 8, isCurrent: true });
  expect(graphRequests).toEqual([]);
});

const NONE: Checkout[] = [];
