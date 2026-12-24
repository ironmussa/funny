import { describe, expect, it } from 'bun:test';

import type { GraphRefDTO } from '@/lib/api/git';
import {
  commitSyncActions,
  type GraphBranchSummary,
  pinDefaultBranchFirst,
  foldGraphRefs,
  graphBranchTipHashByLabel,
  graphNodeForkedFromRefLabels,
  graphNodeParentLabels,
  graphNodeParentRefLabels,
  graphNodeRefLabel,
  graphTrunkHash,
  isStashRef,
  summarizeGraphBranches,
  threadBaseBranchesAt,
} from '@/lib/graph-refs';

const local = (name: string): GraphRefDTO => ({ name, kind: 'local' });
const remote = (name: string): GraphRefDTO => ({ name, kind: 'remote' });
const tag = (name: string): GraphRefDTO => ({ name, kind: 'tag' });
const pr = {
  number: 42,
  url: 'https://github.com/acme/repo/pull/42',
  state: 'OPEN',
} satisfies NonNullable<GraphRefDTO['pullRequest']>;

describe('foldGraphRefs', () => {
  it('collapses a local branch and its in-sync remote into one local entry', () => {
    const folded = foldGraphRefs([local('feat/x'), remote('origin/feat/x')], 'feat/x');
    expect(folded).toHaveLength(1);
    expect(folded[0]).toEqual({
      kind: 'local',
      name: 'feat/x',
      isCurrent: true,
      syncedRemote: 'origin/feat/x',
    });
  });

  it('handles branch names that themselves contain a slash', () => {
    // `feat/cortes-editor` (slashed local) must still pair with `origin/feat/cortes-editor`,
    // not be mistaken for a remote because it contains `/`.
    const folded = foldGraphRefs(
      [local('feat/cortes-editor'), remote('origin/feat/cortes-editor')],
      null,
    );
    expect(folded).toEqual([
      {
        kind: 'local',
        name: 'feat/cortes-editor',
        isCurrent: false,
        syncedRemote: 'origin/feat/cortes-editor',
      },
    ]);
  });

  it('preserves PR metadata when a local and remote ref fold together', () => {
    const folded = foldGraphRefs(
      [
        local('feat/x'),
        {
          ...remote('origin/feat/x'),
          pullRequest: pr,
        },
      ],
      'feat/x',
    );
    expect(folded).toEqual([
      {
        kind: 'local',
        name: 'feat/x',
        isCurrent: true,
        syncedRemote: 'origin/feat/x',
        pullRequest: pr,
      },
    ]);
  });

  it('keeps a lone remote (local is ahead, so no pair on this commit) as a remote entry', () => {
    const folded = foldGraphRefs([remote('origin/main')], null);
    expect(folded).toEqual([{ kind: 'remote', name: 'origin/main', isCurrent: false }]);
  });

  it('keeps a lone local branch (no remote on this commit) without a synced marker', () => {
    const folded = foldGraphRefs([local('main')], 'main');
    expect(folded).toEqual([
      { kind: 'local', name: 'main', isCurrent: true, syncedRemote: undefined },
    ]);
  });

  it('passes tags through, after the branches, minus folded remotes', () => {
    const folded = foldGraphRefs(
      [local('main'), tag('v1.0'), remote('origin/main'), remote('upstream/feature')],
      'main',
    );
    expect(folded).toEqual([
      { kind: 'local', name: 'main', isCurrent: true, syncedRemote: 'origin/main' },
      { kind: 'remote', name: 'upstream/feature', isCurrent: false },
      { kind: 'tag', name: 'v1.0', isCurrent: false },
    ]);
  });

  it('marks the detached-HEAD literal as a non-current local chip', () => {
    expect(foldGraphRefs([local('HEAD')], null)).toEqual([
      { kind: 'local', name: 'HEAD', isCurrent: false, syncedRemote: undefined },
    ]);
  });

  it('folds the legacy bare-string wire shape (older runner) by name heuristic', () => {
    // A lagging runner may still send `refs: string[]` with no `kind`. Folding
    // must still work: `origin/master` pairs with `master` (its branch portion
    // is a sibling ref), and `v1.0` is recognized as a tag.
    const folded = foldGraphRefs(['master', 'origin/master', 'v1.0'], 'master');
    expect(folded).toEqual([
      { kind: 'local', name: 'master', isCurrent: true, syncedRemote: 'origin/master' },
      { kind: 'tag', name: 'v1.0', isCurrent: false },
    ]);
  });

  it('drops empty/whitespace ref names so they never render a blank chip', () => {
    expect(foldGraphRefs(['', '  ', local(''), local('main')], 'main')).toEqual([
      { kind: 'local', name: 'main', isCurrent: true, syncedRemote: undefined },
    ]);
  });

  it('keeps a slashed local branch (no sibling) as local on the legacy path', () => {
    // `feat/x` has a `/` but no sibling `x` ref, so it must NOT be mistaken for a
    // remote — it stays a plain local chip.
    expect(foldGraphRefs(['feat/x'], 'feat/x')).toEqual([
      { kind: 'local', name: 'feat/x', isCurrent: true, syncedRemote: undefined },
    ]);
  });
});

describe('graphNodeRefLabel', () => {
  it('prefers the visible local branch label for a synced branch', () => {
    expect(
      graphNodeRefLabel([
        { kind: 'local', name: 'main', isCurrent: true, syncedRemote: 'origin/main' },
      ]),
    ).toBe('main');
  });

  it('uses remote refs directly and falls back to local branch refs', () => {
    expect(graphNodeRefLabel([{ kind: 'remote', name: 'origin/feature', isCurrent: false }])).toBe(
      'origin/feature',
    );
    expect(graphNodeRefLabel([{ kind: 'local', name: 'feature', isCurrent: false }])).toBe(
      'feature',
    );
  });

  it('does not show detached HEAD as an origin branch', () => {
    expect(graphNodeRefLabel([{ kind: 'local', name: 'HEAD', isCurrent: false }])).toBeNull();
  });
});

describe('graphNodeForkedFromRefLabels', () => {
  it('labels a branch tip with the branch it forked from', () => {
    const labels = graphNodeForkedFromRefLabels([
      {
        hash: 'feature-tip',
        refs: [local('feat/cortes-editor')],
        headBranch: 'feat/cortes-editor',
        parentHashes: ['feature-parent'],
      },
      {
        hash: 'feature-parent',
        refs: [],
        headBranch: 'feat/cortes-editor',
        parentHashes: ['master-tip'],
      },
      {
        hash: 'master-tip',
        refs: [local('master'), remote('origin/master')],
        headBranch: 'feat/cortes-editor',
        parentHashes: ['older'],
      },
      {
        hash: 'older',
        refs: [],
        headBranch: 'feat/cortes-editor',
        parentHashes: [],
      },
    ]);

    expect(labels.get('feature-tip')).toBe('master');
  });

  it('does not treat the same branch on an ancestor as the fork origin', () => {
    const labels = graphNodeForkedFromRefLabels([
      {
        hash: 'feature-tip',
        refs: [local('feature')],
        headBranch: 'feature',
        parentHashes: ['feature-ancestor'],
      },
      {
        hash: 'feature-ancestor',
        refs: [remote('origin/feature')],
        headBranch: 'feature',
        parentHashes: ['master-tip'],
      },
      {
        hash: 'master-tip',
        refs: [local('master')],
        headBranch: 'feature',
        parentHashes: [],
      },
    ]);

    expect(labels.get('feature-tip')).toBe('master');
  });

  it('answers through merges, nearest labelled ancestor first', () => {
    // merge → [left, right]; right's parent is labelled one step sooner than left's.
    const labels = graphNodeForkedFromRefLabels([
      { hash: 'merge', refs: [], headBranch: null, parentHashes: ['left', 'right'] },
      { hash: 'left', refs: [], headBranch: null, parentHashes: ['left-2'] },
      { hash: 'right', refs: [local('fix/b')], headBranch: null, parentHashes: ['base'] },
      { hash: 'left-2', refs: [], headBranch: null, parentHashes: ['base'] },
      { hash: 'base', refs: [local('main')], headBranch: null, parentHashes: [] },
    ]);

    expect(labels.get('merge')).toBe('fix/b');
    expect(labels.get('left')).toBe('main');
    expect(labels.get('right')).toBe('main');
    expect(labels.has('base')).toBe(false);
  });

  it('stays linear on a long history with no branch below it', () => {
    // History pages in 80 commits at a time and this runs on every page. It used
    // to search every commit's whole ancestry: quadratic, about 800 ms for 2,500
    // commits of this repository. 20,000 unlabelled commits would take minutes.
    const count = 20_000;
    const entries = Array.from({ length: count }, (_, index) => ({
      hash: `c${index}`,
      refs: index === 0 ? [local('main')] : [],
      headBranch: null,
      parentHashes: index + 1 < count ? [`c${index + 1}`] : [],
    }));

    const started = performance.now();
    const labels = graphNodeForkedFromRefLabels(entries);

    // A linear pass takes about a second cold on a busy machine (0.6 s warm);
    // the quadratic one took minutes, so this bound still tells them apart.
    expect(performance.now() - started).toBeLessThan(5000);
    expect(labels.size).toBe(0);
  });
});

describe('graphNodeParentLabels', () => {
  it('uses the direct parent hash and ref label when the parent is loaded', () => {
    const labels = graphNodeParentLabels([
      {
        hash: 'feature-tip',
        shortHash: 'feat123',
        refs: [local('feat/cortes-editor')],
        headBranch: 'feat/cortes-editor',
        parentHashes: ['master-tip'],
      },
      {
        hash: 'master-tip',
        shortHash: 'mast123',
        refs: [local('master'), remote('origin/master')],
        headBranch: 'feat/cortes-editor',
        parentHashes: [],
      },
    ]);

    expect(labels.get('feature-tip')).toEqual({ commit: 'mast123', branchLabels: ['master'] });
  });

  it('uses branch context when the direct parent has no ref of its own', () => {
    const labels = graphNodeParentLabels([
      {
        hash: 'master-tip',
        shortHash: 'mast123',
        refs: [local('master')],
        headBranch: 'master',
        parentHashes: ['middle'],
      },
      {
        hash: 'feature-tip',
        shortHash: 'feat123',
        refs: [local('feature')],
        headBranch: 'feature',
        parentHashes: ['middle'],
      },
      {
        hash: 'middle',
        shortHash: 'mid1234',
        refs: [],
        headBranch: 'feature',
        parentHashes: ['older'],
      },
      {
        hash: 'older',
        shortHash: 'old1234',
        refs: [],
        headBranch: 'feature',
        parentHashes: [],
      },
    ]);

    expect(labels.get('feature-tip')).toEqual({
      commit: 'mid1234',
      branchLabels: ['master', 'feature'],
    });
  });

  it('falls back to the parent hash when the parent is outside the loaded window', () => {
    const labels = graphNodeParentLabels([
      {
        hash: 'feature-tip',
        shortHash: 'feat123',
        refs: [local('feat/cortes-editor')],
        headBranch: 'feat/cortes-editor',
        parentHashes: ['abcdef1234567890'],
      },
    ]);

    expect(labels.get('feature-tip')).toEqual({ commit: 'abcdef1', branchLabels: [] });
  });
});

describe('graphNodeParentRefLabels', () => {
  it('labels a rebased copy node with the source commit branch', () => {
    const labels = graphNodeParentRefLabels(
      [
        {
          sourceHash: 'old-commit',
          sourceShortHash: 'old1234',
          targetHash: 'new-commit',
          event: { branch: 'video-integration', onto: 'main' },
        },
      ],
      [
        {
          hash: 'old-commit',
          refs: [remote('origin/video-integration')],
          headBranch: null,
        },
        {
          hash: 'new-commit',
          refs: [local('feature-copy')],
          headBranch: null,
        },
      ],
    );

    expect(labels.get('new-commit')).toBe('origin/video-integration');
  });

  it('falls back to the rebase branch when the source commit has no refs', () => {
    const labels = graphNodeParentRefLabels(
      [
        {
          sourceHash: 'old-commit',
          sourceShortHash: 'old1234',
          targetHash: 'new-commit',
          event: { branch: 'video-integration', onto: 'main' },
        },
      ],
      [
        { hash: 'old-commit', refs: [], headBranch: null },
        { hash: 'new-commit', refs: [], headBranch: null },
      ],
    );

    expect(labels.get('new-commit')).toBe('video-integration');
  });
});

describe('summarizeGraphBranches', () => {
  it('does not summarize the stash ref as an unpublished branch', () => {
    expect(isStashRef('refs/stash')).toBe(true);
    expect(isStashRef('stash')).toBe(false);
    expect(
      summarizeGraphBranches([
        { hash: 'stash', parentHashes: ['tip'], refs: [local('refs/stash')], headBranch: null },
      ]),
    ).toEqual([]);
  });

  it('marks a local and remote branch on the same tip as synced', () => {
    expect(
      summarizeGraphBranches([
        {
          hash: 'tip',
          parentHashes: [],
          refs: [local('main'), remote('origin/main')],
          headBranch: 'main',
        },
      ]),
    ).toEqual([
      {
        branch: 'main',
        localRef: 'main',
        remoteRef: 'origin/main',
        localHash: 'tip',
        remoteHash: 'tip',
        isCurrent: true,
        ahead: 0,
        behind: 0,
        state: 'synced',
        primaryAction: 'none',
      },
    ]);
  });

  it('marks a local branch ahead of its remote when local reaches the remote tip', () => {
    expect(
      summarizeGraphBranches([
        {
          hash: 'local-tip',
          parentHashes: ['remote-tip'],
          refs: [local('feature')],
          headBranch: 'feature',
        },
        {
          hash: 'remote-tip',
          parentHashes: [],
          refs: [remote('origin/feature')],
          headBranch: 'feature',
        },
      ])[0],
    ).toMatchObject({
      branch: 'feature',
      ahead: 1,
      behind: 0,
      state: 'ahead',
      primaryAction: 'push',
    });
  });

  it('marks the current branch behind when the remote reaches the local tip', () => {
    expect(
      summarizeGraphBranches([
        {
          hash: 'remote-tip',
          parentHashes: ['local-tip'],
          refs: [remote('origin/feature')],
          headBranch: 'feature',
        },
        {
          hash: 'local-tip',
          parentHashes: [],
          refs: [local('feature')],
          headBranch: 'feature',
        },
      ])[0],
    ).toMatchObject({
      branch: 'feature',
      ahead: 0,
      behind: 1,
      state: 'behind',
      primaryAction: 'pull',
    });
  });

  it('marks a non-current behind branch as checkout before pull', () => {
    expect(
      summarizeGraphBranches([
        {
          hash: 'remote-tip',
          parentHashes: ['local-tip'],
          refs: [remote('origin/feature')],
          headBranch: 'main',
        },
        {
          hash: 'local-tip',
          parentHashes: [],
          refs: [local('feature')],
          headBranch: 'main',
        },
      ])[0],
    ).toMatchObject({
      state: 'behind',
      primaryAction: 'checkout',
    });
  });

  it('marks diverged branches with both ahead and behind counts', () => {
    expect(
      summarizeGraphBranches([
        {
          hash: 'local-tip',
          parentHashes: ['base'],
          refs: [local('feature')],
          headBranch: 'feature',
        },
        {
          hash: 'remote-tip',
          parentHashes: ['base'],
          refs: [remote('origin/feature')],
          headBranch: 'feature',
        },
        { hash: 'base', parentHashes: [], refs: [], headBranch: 'feature' },
      ])[0],
    ).toMatchObject({
      branch: 'feature',
      ahead: 1,
      behind: 1,
      state: 'diverged',
      primaryAction: 'sync',
    });
  });

  it('marks local-only and remote-only branches distinctly', () => {
    expect(
      summarizeGraphBranches([
        {
          hash: 'local-tip',
          parentHashes: [],
          refs: [local('draft')],
          headBranch: 'main',
        },
        {
          hash: 'remote-tip',
          parentHashes: [],
          refs: [remote('origin/review')],
          headBranch: 'main',
        },
      ]),
    ).toEqual([
      expect.objectContaining({
        branch: 'draft',
        state: 'local-only',
        primaryAction: 'publish',
      }),
      expect.objectContaining({
        branch: 'review',
        state: 'remote-only',
        primaryAction: 'checkout',
      }),
    ]);
  });
});

describe('graphBranchTipHashByLabel', () => {
  it('maps each branch label to the commit its tip sits on', () => {
    const tips = graphBranchTipHashByLabel([
      {
        hash: 'feature-tip',
        refs: [local('feat/x'), remote('origin/feat/x')],
        headBranch: 'feat/x',
        parentHashes: ['master-tip'],
      },
      { hash: 'middle', refs: [], headBranch: 'feat/x', parentHashes: ['master-tip'] },
      {
        hash: 'master-tip',
        refs: [local('master'), remote('origin/master'), tag('v1')],
        headBranch: 'feat/x',
        parentHashes: [],
      },
    ]);

    expect([...tips]).toEqual([
      ['feat/x', 'feature-tip'],
      ['master', 'master-tip'],
    ]);
  });
});

describe('chip order', () => {
  const names = (refs: GraphRefDTO[], headBranch: string | null, defaultBranch: string | null) =>
    pinDefaultBranchFirst(foldGraphRefs(refs, headBranch), defaultBranch).map((r) => r.name);

  it('is the same whichever branch git names first as the checked-out one', () => {
    const rest = [tag('v1.0'), remote('origin/z')];
    // `git log --decorate` puts the branch of HEAD first.
    const fromMaster = names([local('master'), ...rest, local('a/fix')], 'master', 'master');
    const fromFix = names([local('a/fix'), ...rest, local('master')], 'a/fix', 'master');
    expect(fromMaster).toEqual(['master', 'a/fix', 'origin/z', 'v1.0']);
    expect(fromFix).toEqual(fromMaster);
  });

  it('puts the stash and a detached HEAD after the branches', () => {
    expect(names([local('HEAD'), local('refs/stash'), local('z')], null, null)).toEqual([
      'z',
      'refs/stash',
      'HEAD',
    ]);
  });

  it('does not pin a tag that shares the default branch name', () => {
    expect(names([local('a'), tag('master')], null, 'master')).toEqual(['a', 'master']);
  });
});

describe('graphTrunkHash', () => {
  const entries = [
    { hash: 'f', refs: [local('feat')], headBranch: 'feat' },
    { hash: 'r', refs: [remote('origin/master')], headBranch: null },
    { hash: 'l', refs: [local('master')], headBranch: null },
  ];

  it('is the local default branch, never the checked-out one', () => {
    expect(graphTrunkHash(entries, { focusTip: null, defaultBranch: 'master' })).toBe('l');
  });

  it('falls back to the remote default branch', () => {
    const loaded = entries.slice(0, 2);
    expect(graphTrunkHash(loaded, { focusTip: null, defaultBranch: 'master' })).toBe('r');
  });

  it('is the focused branch when it is loaded', () => {
    expect(graphTrunkHash(entries, { focusTip: 'f', defaultBranch: 'master' })).toBe('f');
    expect(graphTrunkHash(entries, { focusTip: 'gone', defaultBranch: 'master' })).toBe('l');
  });

  it('is unknown without a default branch', () => {
    expect(graphTrunkHash(entries, { focusTip: null, defaultBranch: null })).toBeNull();
  });
});

describe('threadBaseBranchesAt', () => {
  it('lists local and lone remote branches by bare name, skipping tags and HEAD', () => {
    const refs = foldGraphRefs(
      [local('main'), remote('origin/main'), remote('origin/feat/x'), tag('v1.0'), local('HEAD')],
      'main',
    );
    expect(threadBaseBranchesAt(refs)).toEqual(['main', 'feat/x']);
  });

  it('never offers the stash ref as a thread base', () => {
    const refs = foldGraphRefs([local('refs/stash'), local('main')], 'main');
    expect(threadBaseBranchesAt(refs)).toEqual(['main']);
  });

  it('de-duplicates a branch present on two remotes', () => {
    const refs = foldGraphRefs([remote('origin/feat/y'), remote('upstream/feat/y')], null);
    expect(threadBaseBranchesAt(refs)).toEqual(['feat/y']);
  });
});

describe('commitSyncActions', () => {
  const summary = (
    branch: string,
    over: Partial<GraphBranchSummary> = {},
  ): [string, GraphBranchSummary] => [
    branch,
    {
      branch,
      isCurrent: false,
      ahead: 0,
      behind: 0,
      state: 'synced',
      primaryAction: 'none',
      ...over,
    },
  ];

  it('pushes a branch ahead of origin or not on it, never one behind or diverged', () => {
    const summaries = new Map([
      summary('ahead', { state: 'ahead', ahead: 2, primaryAction: 'push' }),
      summary('new', { state: 'local-only', primaryAction: 'publish' }),
      summary('behind', { state: 'behind', behind: 3, primaryAction: 'checkout' }),
      summary('diverged', { state: 'diverged', primaryAction: 'checkout' }),
    ]);
    const refs = foldGraphRefs(
      [local('ahead'), local('new'), local('behind'), local('diverged')],
      null,
    );
    expect(commitSyncActions(refs, summaries)).toEqual({ push: ['ahead', 'new'], pull: [] });
  });

  it('pulls only the current branch when it is behind, from its local or remote ref', () => {
    const summaries = new Map([
      summary('main', { state: 'behind', behind: 1, isCurrent: true, primaryAction: 'pull' }),
      summary('lane/x', { state: 'behind', behind: 17, primaryAction: 'checkout' }),
    ]);
    expect(
      commitSyncActions(
        foldGraphRefs([remote('origin/main'), remote('origin/lane/x')], null),
        summaries,
      ),
    ).toEqual({ push: [], pull: ['main'] });
    expect(commitSyncActions(foldGraphRefs([local('main')], 'main'), summaries).pull).toEqual([
      'main',
    ]);
  });
});
