import { describe, expect, test, vi, mock, setDefaultTimeout } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { graphCommitSyncStats } from '@/components/commit-graph/GraphCommitMarkers';
import { GraphRefChips } from '@/components/commit-graph/GraphRefChips';
import {
  GraphCommitTime,
  GraphGutterHorizontalScroller,
  GraphWipRow,
  RebaseCopyLinksOverlay,
  titleYForRow,
} from '@/components/CommitGraphTab';
import { GitStatGroup } from '@/components/git/GitStatChip';
import { buildProject, withProjects } from '@/data/projects/testing';
import {
  graphGutterViewportWidth,
  graphRefLeaderLineXRange,
  renderedGraphLaneCount,
} from '@/lib/commit-graph-layout';
import {
  inferUnpulledHashesFromGraphEntries,
  type FoldedRef,
  type GraphBranchSummary,
} from '@/lib/graph-refs';
import {
  indexRebaseEventsByHash,
  inferRebaseCopyLinks,
  rebaseEventScopeLabel,
} from '@/lib/rebase-events';
import { useProjectStore } from '@/stores/project-store';

import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

// The proof and pre-push run these files together under `bun test --parallel`; on a
// loaded machine a first render (cold module load) ran well past the 5 s default.
setDefaultTimeout(60_000);

/** Hovers a branch chip the way a mouse does: its details open on hover. */
function hoverChip(trigger: HTMLElement) {
  fireEvent.pointerEnter(trigger, { pointerType: 'mouse' });
  fireEvent.mouseEnter(trigger);
  fireEvent.pointerMove(trigger, { pointerType: 'mouse' });
  fireEvent.mouseMove(trigger);
}

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallbackOrOpts?: string | Record<string, any>) =>
      typeof fallbackOrOpts === 'string' ? fallbackOrOpts : fallbackOrOpts?.defaultValue || _key,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

describe('GraphCommitTime', () => {
  test('derives the label from the absolute commit timestamp', () => {
    const dateNow = vi
      .spyOn(Date, 'now')
      .mockReturnValue(new Date('2026-01-01T00:13:00.000Z').getTime());

    renderWithProviders(<GraphCommitTime committedAt="2026-01-01T00:00:00.000Z" />);

    expect(screen.getByText('13m')).toBeInTheDocument();
    dateNow.mockRestore();
  });
});

/** A commit's sync stats in the chip group its row draws. */
function SyncChip({
  unpushed = false,
  unpulled = false,
  ...rest
}: Partial<Parameters<typeof graphCommitSyncStats>[0]> & { shortHash: string }) {
  return <GitStatGroup stats={graphCommitSyncStats({ unpushed, unpulled, ...rest })} />;
}

describe('graphCommitSyncStats', () => {
  test("shows an unpushed commit like the sidebar's chip: an arrow, and the run's size on its newest commit", () => {
    renderWithProviders(<SyncChip unpushed unpushedCount={16} shortHash="1111111" />);

    const chip = screen.getByTestId('graph-unpushed-1111111');
    expect(chip).toHaveClass('text-git-icon-unpushed');
    expect(chip.querySelector('svg')).toHaveClass('lucide-arrow-up');
    expect(chip).toHaveTextContent('16');
  });

  test('an older commit of the run counts itself: 1', () => {
    renderWithProviders(<SyncChip unpushed shortHash="1111112" />);

    const chip = screen.getByTestId('graph-unpushed-1111112');
    expect(chip.querySelector('svg')).toHaveClass('lucide-arrow-up');
    expect(chip).toHaveTextContent('1');
  });

  test('does not render when the commit has no sync markers', () => {
    const { container } = renderWithProviders(<SyncChip shortHash="1111111" />);

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('graph-unpushed-1111111')).not.toBeInTheDocument();
    expect(screen.queryByTestId('graph-unpulled-1111111')).not.toBeInTheDocument();
  });

  test('shows an unpulled commit as a down arrow with its run size', () => {
    renderWithProviders(<SyncChip unpulled unpulledCount={2} shortHash="2222222" />);

    const chip = screen.getByTestId('graph-unpulled-2222222');
    expect(chip.querySelector('svg')).toHaveClass('lucide-arrow-down');
    expect(chip).toHaveTextContent('2');
    expect(screen.queryByTestId('graph-unpushed-2222222')).not.toBeInTheDocument();
  });
});

describe('renderedGraphLaneCount', () => {
  test('reserves every computed lane instead of capping the graph gutter', () => {
    expect(renderedGraphLaneCount(18)).toBe(18);
    expect(renderedGraphLaneCount(0)).toBe(1);
  });
});

describe('graphGutterViewportWidth', () => {
  test('keeps wide branch graphs from consuming the commit text column', () => {
    expect(graphGutterViewportWidth(544, 780)).toBe(320);
    expect(graphGutterViewportWidth(160, 780)).toBe(160);
    expect(graphGutterViewportWidth(544, 220)).toBe(92);
  });

  test('keeps a capped viewport before the hidden review tab has a measured width', () => {
    expect(graphGutterViewportWidth(544, 0)).toBe(320);
  });
});

describe('GraphGutterHorizontalScroller', () => {
  test('renders a native bottom scrollbar for wide branch graphs', () => {
    const onScrollLeftChange = vi.fn();
    renderWithProviders(
      <GraphGutterHorizontalScroller
        graphViewportWidth={120}
        gutterWidth={320}
        onScrollLeftChange={onScrollLeftChange}
      />,
    );

    expect(screen.queryByTestId('graph-gutter-horizontal-range')).not.toBeInTheDocument();

    const frame = screen.getByTestId('graph-gutter-horizontal-scroll');
    const scrollbar = screen.getByTestId('graph-gutter-horizontal-scrollbar');
    expect(frame).toHaveClass('border-t');
    expect(scrollbar).toHaveClass('scrollbar-visible', 'overflow-x-auto');
    expect(scrollbar.style.getPropertyValue('--graph-hscroll-viewport-width')).toBe('120px');
    expect(scrollbar).toHaveClass('w-[var(--graph-hscroll-viewport-width)]', 'h-2.5');

    Object.defineProperty(scrollbar, 'scrollLeft', { configurable: true, value: 64 });
    fireEvent.scroll(scrollbar);
    expect(onScrollLeftChange).toHaveBeenCalledWith(64);
  });
});

describe('graphRefLeaderLineXRange', () => {
  test('keeps the visible connector when the branch node scrolls off the left edge', () => {
    expect(
      graphRefLeaderLineXRange({
        nodeX: -24,
        avatarR: 8,
        graphViewportWidth: 120,
        chipLeftX: 144,
      }),
    ).toEqual({ x1: 12, x2: 144 });
  });

  test('omits the connector when the branch node is still off the right edge', () => {
    expect(
      graphRefLeaderLineXRange({
        nodeX: 160,
        avatarR: 8,
        graphViewportWidth: 120,
        chipLeftX: 144,
      }),
    ).toBeNull();
  });
});

describe('GraphWipRow', () => {
  test('does not draw a separator before the first commit row', () => {
    renderWithProviders(<GraphWipRow rail={null} gutterWidth={16} rowHeight={48} />);

    expect(screen.getByTestId('graph-wip-row')).not.toHaveClass('border-b');
  });

  test('shows only its node: the name is the accessible label, the counts are on the branch chip', () => {
    renderWithProviders(<GraphWipRow rail={null} gutterWidth={16} rowHeight={48} />);

    const row = screen.getByTestId('graph-wip-row');
    expect(row).toHaveTextContent(/^$/);
    expect(row).toHaveAccessibleName('Uncommitted changes');
  });
});

describe('GraphRefChips', () => {
  test('copies the branch from its detail without widening the chip', async () => {
    const writeText = vi.fn();
    const branch: GraphBranchSummary = {
      branch: 'feat/video',
      localRef: 'feat/video',
      remoteRef: 'origin/feat/video',
      localHash: 'local-tip',
      remoteHash: 'remote-tip',
      isCurrent: false,
      ahead: 0,
      behind: 0,
      state: 'synced',
      primaryAction: 'none',
    };
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    renderWithProviders(
      <GraphRefChips
        refs={[{ kind: 'remote', name: 'origin/feat/video', isCurrent: false }]}
        branchSummaryByName={new Map([[branch.branch, branch]])}
        actionInProgress={null}
        color="#7cb9e8"
        searchQuery=""
        onPushBranch={vi.fn()}
        onPullCurrentBranch={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('graph-ref-copy-remote:origin/feat/video')).not.toBeInTheDocument();

    hoverChip(screen.getByTestId('graph-branch-info-origin/feat/video'));
    await screen.findByTestId('graph-branch-detail-origin/feat/video');
    fireEvent.click(screen.getByTestId('graph-branch-detail-origin/feat/video-copy'));
    // The copied state is set once the clipboard write resolves.
    await flushAsyncUpdates();

    expect(writeText).toHaveBeenCalledWith('feat/video');
    expect(screen.getByTestId('graph-branch-detail-origin/feat/video')).toBeInTheDocument();
  });

  test('shows push action and details, but no count, on a local branch chip that is ahead', async () => {
    const onPushBranch = vi.fn();
    const onPullCurrentBranch = vi.fn();
    const refs: FoldedRef[] = [{ kind: 'local', name: 'feat/video', isCurrent: true }];
    const branch: GraphBranchSummary = {
      branch: 'feat/video',
      localRef: 'feat/video',
      remoteRef: 'origin/feat/video',
      localHash: 'local-tip',
      remoteHash: 'remote-tip',
      isCurrent: true,
      ahead: 2,
      behind: 0,
      state: 'ahead',
      primaryAction: 'push',
    };

    renderWithProviders(
      <GraphRefChips
        refs={refs}
        branchSummaryByName={new Map([[branch.branch, branch]])}
        branchUncommittedStats={
          new Map([
            [
              'feat/video',
              {
                branch: 'feat/video',
                worktreePath: '/repo',
                isCurrent: true,
                filesChanged: 25,
                linesAdded: 552,
                linesDeleted: 295,
              },
            ],
          ])
        }
        committedAt="2026-03-05T12:00:00.000Z"
        actionInProgress={null}
        color="#7cb9e8"
        searchQuery=""
        onPushBranch={onPushBranch}
        onPullCurrentBranch={onPullCurrentBranch}
      />,
    );

    // The count is the row's sync widget, beside the chip, not inside it.
    expect(screen.queryByTestId('graph-branch-status-feat/video')).not.toBeInTheDocument();
    expect(screen.getByTestId('graph-ref-chip-local:feat/video')).toHaveClass(
      'hover:brightness-90',
    );
    expect(screen.getByTestId('graph-branch-info-feat/video').className).not.toContain(
      'hover:bg-background/20',
    );
    expect(screen.queryByTestId('graph-branch-action-feat/video')).not.toBeInTheDocument();

    hoverChip(screen.getByTestId('graph-branch-info-feat/video'));

    expect(await screen.findByTestId('graph-branch-detail-feat/video')).toHaveTextContent(
      'feat/video',
    );
    // Like a thread row's card: the branch, named only once, then its rows.
    expect(screen.getByTestId('graph-branch-detail-feat/video').textContent).toBe(
      'feat/video' +
        'threadCard.branchAhead 2' +
        'threadCard.changesthreadCard.files · +552 -295' +
        `threadCard.updated${screen.getByTestId('graph-branch-detail-feat/video-updated').textContent}` +
        'Push',
    );
    expect(screen.getByTestId('graph-branch-detail-feat/video-updated')).toHaveAttribute(
      'datetime',
      '2026-03-05T12:00:00.000Z',
    );
    expect(screen.getByTestId('graph-branch-action-feat/video')).toHaveTextContent('Push');
    expect(screen.getByTestId('graph-branch-action-feat/video')).toHaveClass('bg-primary');
    expect(screen.getByTestId('graph-branch-action-icon-feat/video')).toHaveClass('lucide-upload');

    fireEvent.click(screen.getByTestId('graph-branch-action-feat/video'));

    expect(onPushBranch).toHaveBeenCalledWith('feat/video');
    expect(onPullCurrentBranch).not.toHaveBeenCalled();
  });

  test('a branch detail names its project before the branch, as the powerline of a thread does', async () => {
    useProjectStore.setState(
      withProjects({ projects: [buildProject({ id: 'p1', name: 'My Project' })] }),
    );
    renderWithProviders(
      <GraphRefChips
        refs={[{ kind: 'local', name: 'feat/video', isCurrent: true }]}
        branchSummaryByName={new Map()}
        projectId="p1"
        actionInProgress={null}
        color="#7cb9e8"
        searchQuery=""
        onPushBranch={vi.fn()}
        onPullCurrentBranch={vi.fn()}
      />,
    );

    hoverChip(screen.getByTestId('graph-branch-info-feat/video'));

    expect(
      (await screen.findByTestId('graph-branch-detail-feat/video-powerline')).textContent,
    ).toBe('My Project/feat/video');
  });

  test('links a remote branch detail to its GitHub page', async () => {
    const branch: GraphBranchSummary = {
      branch: 'feat/video',
      localRef: 'feat/video',
      remoteRef: 'origin/feat/video',
      localHash: 'local-tip',
      remoteHash: 'remote-tip',
      isCurrent: true,
      ahead: 0,
      behind: 0,
      state: 'synced',
      primaryAction: 'none',
    };

    renderWithProviders(
      <GraphRefChips
        refs={[{ kind: 'local', name: 'feat/video', isCurrent: true }]}
        branchSummaryByName={new Map([[branch.branch, branch]])}
        githubBrowseBaseUrl="https://github.com/acme/funny"
        actionInProgress={null}
        color="#7cb9e8"
        searchQuery=""
        onPushBranch={vi.fn()}
        onPullCurrentBranch={vi.fn()}
      />,
    );

    hoverChip(screen.getByTestId('graph-branch-info-feat/video'));

    expect(await screen.findByTestId('graph-branch-detail-feat/video')).toBeInTheDocument();
    expect(screen.getByTestId('graph-branch-detail-feat/video-github')).toHaveAttribute(
      'href',
      'https://github.com/acme/funny/tree/feat/video',
    );
    expect(screen.getByTestId('graph-branch-detail-feat/video-github')).toHaveAttribute(
      'target',
      '_blank',
    );
    // The link and the copy button are icons beside the name; nothing says what to do next.
    expect(screen.getByTestId('graph-branch-detail-feat/video-copy')).toBeInTheDocument();
    expect(screen.getByTestId('graph-branch-detail-feat/video')).not.toHaveTextContent(
      /Action|Up to date|GitHub/,
    );
  });

  test('shows pull action and details, but no count, on the remote chip for the current behind branch', async () => {
    const onPushBranch = vi.fn();
    const onPullCurrentBranch = vi.fn();
    const refs: FoldedRef[] = [{ kind: 'remote', name: 'origin/main', isCurrent: false }];
    const branch: GraphBranchSummary = {
      branch: 'main',
      localRef: 'main',
      remoteRef: 'origin/main',
      localHash: 'local-tip',
      remoteHash: 'remote-tip',
      isCurrent: true,
      ahead: 0,
      behind: 3,
      state: 'behind',
      primaryAction: 'pull',
    };

    renderWithProviders(
      <GraphRefChips
        refs={refs}
        branchSummaryByName={new Map([[branch.branch, branch]])}
        actionInProgress={null}
        color="#7cb9e8"
        searchQuery=""
        onPushBranch={onPushBranch}
        onPullCurrentBranch={onPullCurrentBranch}
      />,
    );

    expect(screen.getByTestId('graph-branch-info-origin/main')).toHaveTextContent('main');
    expect(screen.getByTestId('graph-branch-info-origin/main')).not.toHaveTextContent(
      'origin/main',
    );
    // The count is the row's sync widget, beside the chip, not inside it.
    expect(screen.queryByTestId('graph-branch-status-origin/main')).not.toBeInTheDocument();
    expect(screen.queryByTestId('graph-branch-action-main')).not.toBeInTheDocument();

    hoverChip(screen.getByTestId('graph-branch-info-origin/main'));

    expect(await screen.findByTestId('graph-branch-detail-origin/main')).toHaveTextContent('main');
    expect(screen.getByTestId('graph-branch-detail-origin/main')).toHaveTextContent('Behind 3');
    expect(screen.getByTestId('graph-branch-action-main')).toHaveTextContent('Pull');
    expect(screen.getByTestId('graph-branch-action-main')).toHaveClass('bg-primary');
    expect(screen.getByTestId('graph-branch-action-icon-main')).toHaveClass('lucide-download');

    fireEvent.click(screen.getByTestId('graph-branch-action-main'));

    expect(onPullCurrentBranch).toHaveBeenCalledWith('main');
    expect(onPushBranch).not.toHaveBeenCalled();
  });

  test('marks a remote-only branch with the cloud-download icon, without a status badge', () => {
    const refs: FoldedRef[] = [{ kind: 'remote', name: 'origin/feature', isCurrent: false }];
    const branch: GraphBranchSummary = {
      branch: 'feature',
      remoteRef: 'origin/feature',
      remoteHash: 'remote-tip',
      isCurrent: false,
      ahead: 0,
      behind: 1,
      state: 'remote-only',
      primaryAction: 'checkout',
    };

    renderWithProviders(
      <GraphRefChips
        refs={refs}
        branchSummaryByName={new Map([[branch.branch, branch]])}
        actionInProgress={null}
        color="#7cb9e8"
        searchQuery=""
        onPushBranch={vi.fn()}
        onPullCurrentBranch={vi.fn()}
      />,
    );

    expect(screen.getByTestId('graph-ref-chip-remote:origin/feature')).toBeInTheDocument();
    expect(screen.getByTestId('graph-branch-info-origin/feature')).toHaveTextContent('feature');
    expect(screen.getByTestId('graph-branch-info-origin/feature')).not.toHaveTextContent(
      'origin/feature',
    );
    expect(screen.getByTestId('graph-ref-icon-origin/feature')).toHaveClass(
      'lucide-cloud-download',
    );
    expect(screen.queryByTestId('graph-branch-status-origin/feature')).not.toBeInTheDocument();
  });

  test('stacks branch chips vertically without shrinking their rows', () => {
    renderWithProviders(
      <GraphRefChips
        refs={[
          { kind: 'local', name: 'worktree/first', isCurrent: false },
          { kind: 'local', name: 'worktree/second', isCurrent: false },
        ]}
        branchSummaryByName={new Map()}
        actionInProgress={null}
        color="#90b4ee"
        searchQuery=""
        onPushBranch={vi.fn()}
        onPullCurrentBranch={vi.fn()}
      />,
    );
    expect(screen.getByTestId('graph-ref-chips')).toHaveClass('flex-col', 'items-stretch');
    expect(screen.getByTestId('graph-branch-info-worktree/first')).toBeVisible();
    expect(screen.getByTestId('graph-branch-info-worktree/second')).toBeVisible();
  });

  test('a local branch in sync with origin shows a cloud-check icon, a worktree branch a worktree icon, and no status badge', () => {
    const refs: FoldedRef[] = [
      { kind: 'local', name: 'main', isCurrent: true, syncedRemote: 'origin/main' },
      { kind: 'local', name: 'draft', isCurrent: false },
    ];
    const syncedBranch: GraphBranchSummary = {
      branch: 'main',
      localRef: 'main',
      remoteRef: 'origin/main',
      localHash: 'main-tip',
      remoteHash: 'main-tip',
      isCurrent: true,
      ahead: 0,
      behind: 0,
      state: 'synced',
      primaryAction: 'none',
    };
    const localBranch: GraphBranchSummary = {
      branch: 'draft',
      localRef: 'draft',
      localHash: 'draft-tip',
      isCurrent: false,
      ahead: 1,
      behind: 0,
      state: 'local-only',
      primaryAction: 'publish',
    };

    renderWithProviders(
      <GraphRefChips
        refs={refs}
        branchSummaryByName={
          new Map([
            [syncedBranch.branch, syncedBranch],
            [localBranch.branch, localBranch],
          ])
        }
        worktreeBranches={new Set(['draft'])}
        actionInProgress={null}
        color="#7cb9e8"
        searchQuery=""
        onPushBranch={vi.fn()}
        onPullCurrentBranch={vi.fn()}
      />,
    );

    expect(screen.getByTestId('graph-ref-chip-local:main')).toBeInTheDocument();
    expect(screen.getByTestId('graph-ref-chip-local:draft')).toBeInTheDocument();
    expect(screen.getByTestId('graph-ref-icon-main')).toHaveClass('lucide-cloud-check');
    expect(screen.queryByTestId('graph-branch-status-main')).not.toBeInTheDocument();
    expect(screen.getByTestId('graph-ref-icon-draft')).toHaveClass('lucide-folder-git-2');
    expect(screen.queryByTestId('graph-branch-status-draft')).not.toBeInTheDocument();
    expect(screen.queryByTestId('graph-branch-action-main')).not.toBeInTheDocument();
    expect(screen.queryByTestId('graph-branch-action-draft')).not.toBeInTheDocument();
  });
});

describe('inferUnpulledHashesFromGraphEntries', () => {
  test('marks commits reachable from remote refs but not local refs', () => {
    const inferred = inferUnpulledHashesFromGraphEntries([
      {
        hash: 'remote-tip',
        parentHashes: ['remote-parent'],
        refs: [{ name: 'origin/feature', kind: 'remote' }],
      },
      {
        hash: 'remote-parent',
        parentHashes: ['shared-base'],
        refs: [],
      },
      {
        hash: 'shared-base',
        parentHashes: [],
        refs: [{ name: 'main', kind: 'local' }],
      },
    ]);

    expect([...inferred]).toEqual(['remote-tip', 'remote-parent']);
  });

  test('does not mark commits when local and remote refs point at the same tip', () => {
    const inferred = inferUnpulledHashesFromGraphEntries([
      {
        hash: 'synced-tip',
        parentHashes: ['base'],
        refs: [
          { name: 'main', kind: 'local' },
          { name: 'origin/main', kind: 'remote' },
        ],
      },
      {
        hash: 'base',
        parentHashes: [],
        refs: [],
      },
    ]);

    expect([...inferred]).toEqual([]);
  });
});

describe('indexRebaseEventsByHash', () => {
  test('indexes replayed, start, and finish commits for graph decoration', () => {
    const indexed = indexRebaseEventsByHash([
      {
        id: 'rebase-1',
        kind: 'rebase',
        label: 'rebase',
        branch: 'feature',
        onto: 'main',
        startedAt: '2026-06-20T19:51:20-06:00',
        finishedAt: '2026-06-20T20:17:55-06:00',
        startHash: 'base-hash',
        startShortHash: 'base',
        finishHash: 'tip-hash',
        finishShortHash: 'tip',
        completed: true,
        steps: [],
        commitHashes: ['replayed-one', 'tip-hash'],
        commitPairs: [
          {
            originalHash: 'original-one',
            originalShortHash: 'orig1',
            rebasedHash: 'replayed-one',
            rebasedShortHash: 'new1',
            subject: 'feature one',
          },
        ],
      },
    ]);

    expect(indexed.get('base-hash')?.[0].id).toBe('rebase-1');
    expect(indexed.get('original-one')?.[0].id).toBe('rebase-1');
    expect(indexed.get('replayed-one')?.[0].id).toBe('rebase-1');
    expect(indexed.get('tip-hash')?.[0].id).toBe('rebase-1');
    expect(indexed.has('unrelated')).toBe(false);
  });
});

describe('inferRebaseCopyLinks', () => {
  test('uses server-provided original to replayed commit pairs', () => {
    const event = {
      id: 'rebase-1',
      kind: 'rebase' as const,
      label: 'rebase',
      branch: 'feature',
      onto: 'main',
      startedAt: '2026-06-20T19:51:20-06:00',
      finishedAt: '2026-06-20T20:17:55-06:00',
      startHash: 'base-hash',
      startShortHash: 'base',
      finishHash: 'new-three',
      finishShortHash: 'new3',
      completed: true,
      steps: [
        {
          hash: 'new-one',
          shortHash: 'new1',
          selector: 'HEAD@{1}',
          timestamp: '2026-06-20T20:00:00-06:00',
          action: 'pick' as const,
          message: 'feature one',
          subject: 'rebase (pick): feature one',
        },
        {
          hash: 'new-two',
          shortHash: 'new2',
          selector: 'HEAD@{2}',
          timestamp: '2026-06-20T20:01:00-06:00',
          action: 'pick' as const,
          message: 'feature two',
          subject: 'rebase (pick): feature two',
        },
      ],
      commitHashes: ['new-one', 'new-two', 'new-three'],
      commitPairs: [
        {
          originalHash: 'old-one',
          originalShortHash: 'old1',
          rebasedHash: 'new-one',
          rebasedShortHash: 'new1',
          subject: 'feature one',
        },
        {
          originalHash: 'old-two',
          originalShortHash: 'old2',
          rebasedHash: 'new-two',
          rebasedShortHash: 'new2',
          subject: 'feature two',
        },
      ],
    };

    const links = inferRebaseCopyLinks(
      [event],
      [
        { hash: 'new-two' },
        { hash: 'new-one' },
        { hash: 'base-hash' },
        { hash: 'old-two' },
        { hash: 'old-one' },
      ],
    );

    expect(
      links.map((link) => [
        link.sourceHash,
        link.sourceShortHash,
        link.targetHash,
        link.targetShortHash,
        link.subject,
      ]),
    ).toEqual([
      ['old-one', 'old1', 'new-one', 'new1', 'feature one'],
      ['old-two', 'old2', 'new-two', 'new2', 'feature two'],
    ]);
  });

  test('drops links unless both original and rebased commits are visible', () => {
    const event = {
      id: 'rebase-1',
      kind: 'rebase' as const,
      label: 'rebase',
      branch: 'master',
      onto: 'origin/master',
      startedAt: '2026-06-20T19:51:20-06:00',
      finishedAt: '2026-06-20T20:17:55-06:00',
      startHash: 'base-hash',
      startShortHash: 'base',
      finishHash: 'new-one',
      finishShortHash: 'new1',
      completed: true,
      steps: [],
      commitHashes: ['new-one'],
      commitPairs: [
        {
          originalHash: 'old-one',
          originalShortHash: 'old1',
          rebasedHash: 'new-one',
          rebasedShortHash: 'new1',
          subject: 'feature one',
        },
      ],
    };

    const missingOriginal = inferRebaseCopyLinks(
      [event],
      [{ hash: 'new-one' }, { hash: 'base-hash' }],
    );
    const missingTarget = inferRebaseCopyLinks(
      [event],
      [{ hash: 'old-one' }, { hash: 'base-hash' }],
    );

    expect(missingOriginal).toEqual([]);
    expect(missingTarget).toEqual([]);
  });

  test('links cherry-picked copies that left no rebase in the reflog', () => {
    const commit = (hash: string, committedAt: string, overrides = {}) => ({
      hash,
      shortHash: hash.slice(0, 4),
      authorEmail: 'dev@example.com',
      authoredAt: 1_762_210_111,
      committedAt,
      message: 'feat(client): add the data layer',
      parentHashes: ['parent'],
      ...overrides,
    });

    const links = inferRebaseCopyLinks(
      [],
      [
        commit('copy-2', '2026-11-05T10:00:00Z'),
        commit('copy-1', '2026-11-04T10:00:00Z'),
        commit('orig', '2026-11-03T10:00:00Z'),
        commit('other-author', '2026-11-04T11:00:00Z', { authorEmail: 'else@example.com' }),
        commit('other-date', '2026-11-04T12:00:00Z', { authoredAt: 1_762_210_112 }),
        commit('merge', '2026-11-04T13:00:00Z', { parentHashes: ['a', 'b'] }),
      ],
    );

    expect(links.map((link) => [link.event, link.sourceHash, link.targetHash])).toEqual([
      [null, 'orig', 'copy-1'],
      [null, 'orig', 'copy-2'],
    ]);
  });

  test('prefers the reflog pair over an inferred one for the same copy', () => {
    const commit = (hash: string, committedAt: string) => ({
      hash,
      authorEmail: 'dev@example.com',
      authoredAt: 1_762_210_111,
      committedAt,
      message: 'feature one',
      parentHashes: ['parent'],
    });
    const event = {
      id: 'rebase-1',
      kind: 'rebase' as const,
      label: 'rebase',
      branch: 'feature',
      onto: 'main',
      startedAt: null,
      finishedAt: null,
      startHash: null,
      startShortHash: null,
      finishHash: null,
      finishShortHash: null,
      completed: true,
      steps: [],
      commitHashes: ['new-one'],
      commitPairs: [
        {
          originalHash: 'old-one',
          originalShortHash: 'old1',
          rebasedHash: 'new-one',
          rebasedShortHash: 'new1',
          subject: 'feature one',
        },
      ],
    };

    const links = inferRebaseCopyLinks(
      [event],
      [commit('new-one', '2026-11-04T10:00:00Z'), commit('old-one', '2026-11-03T10:00:00Z')],
    );

    expect(links.map((link) => [link.event?.id, link.sourceHash, link.targetHash])).toEqual([
      ['rebase-1', 'old-one', 'new-one'],
    ]);
  });
});

describe('rebaseEventScopeLabel', () => {
  test('shows the branch and target when Git recorded both sides of the rebase', () => {
    expect(rebaseEventScopeLabel({ branch: 'feature/auth', onto: 'main' })).toBe(
      'feature/auth -> main',
    );
  });

  test('falls back to the available side when reflog data is partial', () => {
    expect(rebaseEventScopeLabel({ branch: 'feature/auth', onto: null })).toBe('feature/auth');
    expect(rebaseEventScopeLabel({ branch: null, onto: 'main' })).toBe('onto main');
    expect(rebaseEventScopeLabel({ branch: null, onto: null })).toBeNull();
  });
});

describe('RebaseCopyLinksOverlay', () => {
  // Five rows: `copy-1` (row 1) was rebased from `orig-1` (row 3).
  const entries = ['head', 'copy-1', 'mid', 'orig-1', 'tail'].map(
    (hash) => ({ hash, refs: [], headBranch: null }) as any,
  );
  const layoutRows = entries.map(() => ({ commitLane: 0 }) as any);
  const links = [
    {
      event: null,
      sourceHash: 'orig-1',
      sourceShortHash: 'orig1',
      targetHash: 'copy-1',
      targetShortHash: 'copy1',
      subject: 'feature',
    },
  ];
  const renderOverlay = (renderedRange: { start: number; end: number } | null) =>
    renderWithProviders(
      <RebaseCopyLinksOverlay
        renderedRange={renderedRange}
        links={links}
        entries={entries}
        layoutRows={layoutRows}
        gutterWidth={40}
        graphViewportWidth={40}
        graphScrollLeft={0}
        rowHeightFor={() => 24}
      />,
    );

  test('draws nothing before the virtualizer has rendered rows', () => {
    // Regression: the links painted on an empty History list, a frame before
    // the commit rows, whenever the tab was first shown.
    renderOverlay(null);
    expect(screen.queryByTestId('graph-rebase-copy-links')).toBeNull();
  });

  test('draws a link that crosses the rendered rows', () => {
    renderOverlay({ start: 2, end: 4 });
    expect(screen.getByTestId('graph-rebase-copy-links')).toBeTruthy();
  });

  test('skips a link whose rows are all outside the rendered range', () => {
    renderOverlay({ start: 4, end: 4 });
    expect(screen.queryByTestId('graph-rebase-copy-links')).toBeNull();
  });
});

describe('titleYForRow', () => {
  test('a row without refs centers the title (and the time) on the row', () => {
    expect(titleYForRow({ refs: [], headBranch: null }, 22)).toBe(11);
  });

  test('a row with a branch chip puts the title line below the chip, not at the row middle', () => {
    // Regression: the commit time was centered on the whole row, so in a row
    // with a branch chip it sat beside the chip instead of beside the title.
    const entry = { refs: [{ name: 'master', kind: 'local' as const }], headBranch: null };
    const rowHeight = 43;
    const titleLineH = 16;
    const y = titleYForRow(entry, rowHeight);
    expect(y).toBeGreaterThan(rowHeight / 2);
    expect(y + titleLineH / 2).toBeLessThanOrEqual(rowHeight);
  });
});
