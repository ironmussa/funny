/**
 * The History graph of one repository read from two checkouts: the same commits
 * must be drawn the same way, whichever branch is checked out.
 */
import { describe, expect, test } from 'bun:test';

import { renderHook } from '@testing-library/react';

import type { GraphEntry } from '@/components/commit-graph/graph-entry';
import { useGraphView } from '@/components/commit-graph/use-graph-view';
import type { GraphRefDTO } from '@/lib/api/git';

/** hash, parents, local branches at it; newest first. `fix` was rebased onto master. */
const HISTORY: [string, string[], string[]][] = [
  ['m2', ['m1'], ['master', 'find-problems']],
  ['x1', ['m1'], ['other']],
  ['m1', ['base'], []],
  ['f2', ['f1'], ['fix']],
  ['f1', ['base'], []],
  ['base', [], []],
];

/** The log as git answers it in the checkout of `head`: that branch comes first. */
function logFrom(head: string): GraphEntry[] {
  return HISTORY.map(([hash, parentHashes, branches], i) => {
    const isHead = branches.includes(head);
    const ordered = isHead ? [head, ...branches.filter((b) => b !== head)] : branches;
    return {
      hash,
      shortHash: hash,
      author: 'a',
      authorEmail: 'a@x',
      authoredAt: 0,
      committer: 'a',
      committerEmail: 'a@x',
      committedAt: `2026-01-01T00:00:0${9 - i}.000Z`,
      message: hash,
      body: '',
      parentHashes,
      refs: ordered.map((name): GraphRefDTO => ({ name, kind: 'local' })),
      headBranch: isHead ? head : null,
    };
  });
}

const NONE = new Set<string>();

function viewFrom(
  head: string,
  over: { dirty?: boolean; defaultBranch?: string | null; focusTip?: string } = {},
) {
  const entries = logFrom(head);
  const { result } = renderHook(() =>
    useGraphView({
      entries,
      searchQuery: '',
      syncFilter: 'all',
      authors: [],
      unpushed: NONE,
      unpulled: NONE,
      rebaseEvents: [],
      focusTip: over.focusTip ?? null,
      defaultBranch: over.defaultBranch === undefined ? 'master' : over.defaultBranch,
      dirty: over.dirty ?? false,
    }),
  );
  return result.current;
}

/** What the view draws, without the raw entries (they do say which branch is checked out). */
function drawn(view: ReturnType<typeof viewFrom>) {
  const { displayEntries, ...rest } = view;
  return { ...rest, hashes: displayEntries.map((entry) => entry.hash) };
}

describe('the graph from two checkouts', () => {
  test.each([['fix'], ['find-problems'], ['other']])('master and %s draw the same', (head) => {
    const fromMaster = viewFrom('master');
    expect(drawn(viewFrom(head))).toEqual(drawn(fromMaster));
    expect(fromMaster.layout.rows[0].commitLane).toBe(0);
  });

  test('also while the default branch is not known yet', () => {
    const options = { defaultBranch: null };
    expect(drawn(viewFrom('find-problems', options))).toEqual(drawn(viewFrom('master', options)));
  });

  test('a focused branch takes the first lane from both', () => {
    const options = { focusTip: 'f2' };
    const view = viewFrom('fix', options);
    expect(view.layout.rows[3].commitLane).toBe(0);
    expect(drawn(view)).toEqual(drawn(viewFrom('master', options)));
  });

  test('uncommitted changes add their line to HEAD and move no commit', () => {
    const clean = viewFrom('master');
    const dirty = viewFrom('fix', { dirty: true });
    expect(dirty.layout).toEqual(clean.layout);
    expect(dirty.wipRail).toMatchObject({ headIndex: 3 });
    expect(dirty.wipRail?.into.toLane).toBe(dirty.layout.rows[3].commitLane);
    expect(viewFrom('master', { dirty: true }).wipRail).toMatchObject({ lane: 0, headIndex: 0 });
  });
});
