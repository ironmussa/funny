import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';

import { internal } from '@funny/shared/errors';
import { act, renderHook, waitFor } from '@testing-library/react';
import { ResultAsync } from 'neverthrow';

import { useBranchUncommittedStats } from '@/components/commit-graph/use-branch-uncommitted-stats';
import { createDataLayer } from '@/data/data-layer';
import { replaceDataLayer } from '@/data/runtime';
import { gitApi, type BranchUncommittedStatsDTO } from '@/lib/api/git';
import { notifyUncommittedStatsChanged } from '@/lib/git-history-invalidation';
import type { GraphBranchSummary } from '@/lib/graph-refs';

/** The checkouts no thread works in, the only ones the graph asks for. */

type Answer = { stats: BranchUncommittedStatsDTO[] };

const restore: Array<() => void> = [];
/** The requests made, each answered when told to, in any order. */
let requests: {
  branches: readonly string[] | undefined;
  answer: (lines: Record<string, number>) => Promise<void>;
  fail: () => Promise<void>;
}[];

beforeEach(() => {
  replaceDataLayer(createDataLayer({ userId: null }));
  requests = [];
  const spy = spyOn(gitApi, 'projectBranchUncommittedStats').mockImplementation(
    (_id, _signal, branches) => {
      let resolve: (answer: Answer) => void = () => {};
      let reject: (error: Error) => void = () => {};
      const promise = new Promise<Answer>((onAnswer, onFail) => {
        resolve = onAnswer;
        reject = onFail;
      });
      const statsOf = (lines: Record<string, number>) =>
        Object.entries(lines).map(([branch, linesAdded]) => ({
          branch,
          worktreePath: `/wt/${branch}`,
          isCurrent: false,
          filesChanged: 1,
          linesAdded,
          linesDeleted: 0,
        }));
      requests.push({
        branches,
        answer: (lines) => act(async () => resolve({ stats: statsOf(lines) })),
        fail: () => act(async () => reject(new Error('offline'))),
      });
      return ResultAsync.fromPromise(promise, (error) => internal(String(error)));
    },
  );
  restore.push(() => spy.mockRestore());
});
afterEach(() => {
  for (const undo of restore.splice(0)) undo();
});

const summary = (branch: string, localHash: string): GraphBranchSummary => ({
  branch,
  localRef: `refs/heads/${branch}`,
  localHash,
  isCurrent: false,
  ahead: 0,
  behind: 0,
  state: 'synced',
  primaryAction: 'none',
});
const checkouts = ['a', 'b'].map((branch) => ({ branch, path: `/wt/${branch}`, isMain: false }));

function open(visible = true) {
  const { result, rerender } = renderHook((props) => useBranchUncommittedStats(props), {
    initialProps: {
      visible,
      hasGitContext: true,
      effectiveThreadId: undefined,
      projectModeId: 'p1',
      repositoryKey: 'project:p1',
      checkouts,
      summaries: [summary('a', '1'), summary('b', '1'), summary('not-checked-out', '1')],
    },
  });
  const props = {
    visible,
    hasGitContext: true,
    effectiveThreadId: undefined,
    projectModeId: 'p1',
    repositoryKey: 'project:p1',
    checkouts,
  };
  return {
    shown: () =>
      Object.fromEntries(
        [...result.current].map(([branch, { linesAdded }]) => [branch, linesAdded]),
      ),
    showTips: (...summaries: GraphBranchSummary[]) => rerender({ ...props, summaries }),
  };
}

test('asks for the checked-out branches, and again when one of them moves', async () => {
  const graph = open();
  expect(requests.map(({ branches }) => branches)).toEqual([['a', 'b']]);
  await requests[0].answer({ a: 2 });
  expect(graph.shown()).toEqual({ a: 2 });

  // Another page of the graph, or a branch checked out nowhere: nothing to ask.
  graph.showTips(summary('a', '1'), summary('b', '1'), summary('not-checked-out', '2'));
  expect(requests).toHaveLength(1);
  graph.showTips(summary('a', '1'), summary('b', '2'));
  await waitFor(() => expect(requests).toHaveLength(2));
  // The numbers stay shown while they are asked for.
  expect(graph.shown()).toEqual({ a: 2 });
});

test('asks nothing while hidden', () => {
  const graph = open(false);
  expect(requests).toEqual([]);
  expect(graph.shown()).toEqual({});
});

test('two graphs of one repository share the request and the numbers', async () => {
  const one = open();
  const two = open();
  expect(requests).toHaveLength(1);
  await requests[0].answer({ a: 2 });
  expect(one.shown()).toEqual({ a: 2 });
  expect(two.shown()).toEqual({ a: 2 });
});

test('a notice asks for the branches it names, when it is about this view', async () => {
  const graph = open();
  await requests[0].answer({ a: 2, b: 3 });
  act(() => notifyUncommittedStatsChanged('p2', ['a']));
  act(() => notifyUncommittedStatsChanged('p1', ['a']));
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(requests[1].branches).toEqual(['a']);
  // Not in the answer: its checkout is clean now.
  await requests[1].answer({});
  expect(graph.shown()).toEqual({ b: 3 });
});

test('the last request made for a branch wins, whatever order they are answered in', async () => {
  const graph = open();
  act(() => notifyUncommittedStatsChanged('p1', ['a']));
  await waitFor(() => expect(requests).toHaveLength(2));
  await requests[1].answer({ a: 9 });
  await requests[0].answer({ a: 2, b: 3 });
  expect(graph.shown()).toEqual({ a: 9, b: 3 });
});

test('a failed request keeps the numbers there were', async () => {
  const graph = open();
  await requests[0].answer({ a: 2 });
  act(() => notifyUncommittedStatsChanged('p1', ['a']));
  await waitFor(() => expect(requests).toHaveLength(2));
  await requests[1].fail();
  expect(graph.shown()).toEqual({ a: 2 });
});
