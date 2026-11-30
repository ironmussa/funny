import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type { GitStatusInfo, Thread } from '@funny/shared';
import { act, screen } from '@testing-library/react';
import { okAsync } from 'neverthrow';
import type { KeyboardEvent, MutableRefObject } from 'react';

import { AllThreadsThreadList } from '@/components/all-threads/AllThreadsThreadList';
import { seedGitStatus } from '@/data/git-status/testing';
import { buildThread } from '@/data/threads/testing';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

// The list loads the project's git statuses on mount; the tests seed them instead.
const actualLibApiGit = { ...(await import('@/lib/api/git')) };
mock.module('@/lib/api/git', () => ({
  ...actualLibApiGit,
  gitApi: {
    ...actualLibApiGit.gitApi,
    getGitStatuses: vi.fn(() => okAsync({ statuses: [] })),
  },
}));

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

mock.module('@tanstack/react-virtual', () => ({
  useVirtualizer: ({
    count,
    estimateSize,
    getItemKey,
  }: {
    count: number;
    estimateSize: () => number;
    getItemKey: (index: number) => string | number;
  }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: getItemKey(index),
        start: index * estimateSize(),
      })),
    getTotalSize: () => count * estimateSize(),
    measureElement: vi.fn(),
    scrollToIndex: vi.fn(),
  }),
}));

mock.module('@/hooks/use-sidebar-actions', () => ({
  useSidebarActions: () => ({
    archiveConfirm: null,
    setArchiveConfirm: vi.fn(),
    deleteThreadConfirm: null,
    setDeleteThreadConfirm: vi.fn(),
    renameProjectState: null,
    setRenameProjectState: vi.fn(),
    deleteProjectConfirm: null,
    setDeleteProjectConfirm: vi.fn(),
    actionLoading: false,
    issuesProjectId: null,
    setIssuesProjectId: vi.fn(),
    handleArchiveConfirm: vi.fn(),
    handleDeleteThreadConfirm: vi.fn(),
    handleRenameProjectConfirm: vi.fn(),
    handleDeleteProjectConfirm: vi.fn(),
    handleSelectThread: vi.fn(),
    handleArchiveThreadFromList: vi.fn(),
    handleRenameThread: vi.fn(),
    handlePinThread: vi.fn(),
    handleDeleteThreadFromList: vi.fn(),
    branchSwitchDialog: null,
  }),
}));

mock.module('@/hooks/use-minute-tick', () => ({
  useMinuteTick: () => {},
}));

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return buildThread({
    id: 'thread-1',
    projectId: 'project-1',
    title: 'Fix sidebar search result rows',
    branch: 'main',
    provider: 'claude-sdk',
    completedAt: '2026-01-02T00:00:00.000Z',
    ...overrides,
  });
}

function makeList(
  threads: Thread[],
  onSearchKeyDownRef: MutableRefObject<((e: KeyboardEvent) => void) | null>,
  onThreadSelect?: (thread: Thread) => void,
) {
  return (
    <AllThreadsThreadList
      threads={threads}
      search=""
      caseSensitive={false}
      contentSnippets={new Map()}
      emptyMessage="No threads"
      searchEmptyMessage="No matches"
      projectFilter={null}
      projectInfoById={{
        'project-1': { name: 'Funny', path: '/repo/funny', color: '#0ea5e9' },
      }}
      hasMore={false}
      loadingMore={false}
      onEndReached={vi.fn()}
      onSearchKeyDownRef={onSearchKeyDownRef}
      onThreadSelect={onThreadSelect}
    />
  );
}

/** Calls the list's search key handler with a minimal keyboard event. */
function pressSearchKey(ref: MutableRefObject<((e: KeyboardEvent) => void) | null>, key: string) {
  act(() => {
    // SAFETY: the search key handler reads only `key` and calls `preventDefault`.
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test stub with partial shape
    ref.current?.({ key, preventDefault: vi.fn() } as unknown as KeyboardEvent);
  });
}

function expectThreadHighlighted(threadId: string, highlighted: boolean) {
  const row = screen.getByTestId(`thread-item-${threadId}`).parentElement;
  if (highlighted) {
    expect(row?.className).toContain('bg-sidebar-selected text-foreground');
  } else {
    expect(row?.className).not.toContain('bg-sidebar-selected text-foreground');
  }
}

describe('AllThreadsThreadList', () => {
  beforeEach(() => {
    seedGitStatus({
      statusByBranch: {},
      threadToBranchKey: {},
    });
  });

  test('uses the sidebar ThreadItem layout with PR badge and menu actions', () => {
    const thread = makeThread();
    const gitStatus: GitStatusInfo = {
      threadId: thread.id,
      branchKey: 'project-1:main',
      state: 'dirty',
      dirtyFileCount: 1,
      unpushedCommitCount: 0,
      unpulledCommitCount: 0,
      hasRemoteBranch: true,
      isMergedIntoBase: false,
      linesAdded: 12,
      linesDeleted: 3,
      prNumber: 42,
      prState: 'OPEN',
      prUrl: 'https://example.test/pull/42',
    };
    seedGitStatus({
      statusByBranch: { 'project-1:main': gitStatus },
      threadToBranchKey: { [thread.id]: 'project-1:main' },
    });

    renderWithProviders(
      <AllThreadsThreadList
        threads={[thread]}
        search="important"
        caseSensitive={false}
        contentSnippets={new Map([[thread.id, 'An important content match']])}
        emptyMessage="No threads"
        searchEmptyMessage="No matches"
        projectFilter={null}
        projectInfoById={{
          'project-1': { name: 'Funny', path: '/repo/funny', color: '#0ea5e9' },
        }}
        hasMore={false}
        loadingMore={false}
        onEndReached={vi.fn()}
        onSearchKeyDownRef={{ current: null }}
      />,
    );

    expect(screen.getByTestId(`thread-item-${thread.id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`thread-item-more-${thread.id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`thread-pr-badge-${thread.id}`)).toHaveTextContent('#42');
    expect(screen.getByTestId(`thread-powerline-${thread.id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`thread-item-${thread.id}`)).toHaveTextContent(
      /important content match/i,
    );
  });

  test('keeps keyboard highlight on the same thread when thread rows update', () => {
    const first = makeThread({
      id: 'thread-1',
      title: 'First thread',
      completedAt: '2026-01-03T00:00:00.000Z',
    });
    const second = makeThread({
      id: 'thread-2',
      title: 'Second thread',
      completedAt: '2026-01-02T00:00:00.000Z',
    });
    const onSearchKeyDownRef: MutableRefObject<((e: KeyboardEvent) => void) | null> = {
      current: null,
    };
    const { rerender } = renderWithProviders(makeList([first, second], onSearchKeyDownRef));

    act(() => {
      // SAFETY: the search key handler reads only `key` and calls `preventDefault`.
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test stub with partial shape
      onSearchKeyDownRef.current?.({
        key: 'ArrowDown',
        preventDefault: vi.fn(),
      } as unknown as KeyboardEvent);
    });

    expectThreadHighlighted('thread-1', true);
    expectThreadHighlighted('thread-2', false);

    rerender(
      makeList(
        [
          second,
          {
            ...first,
            title: 'First thread with refreshed message preview',
            completedAt: '2026-01-04T00:00:00.000Z',
          },
        ],
        onSearchKeyDownRef,
      ),
    );

    expectThreadHighlighted('thread-1', true);
    expectThreadHighlighted('thread-2', false);
  });

  test('Enter hands the highlighted thread to onThreadSelect instead of opening it', () => {
    const thread = makeThread();
    const onThreadSelect = vi.fn();
    const ref: MutableRefObject<((e: KeyboardEvent) => void) | null> = { current: null };
    renderWithProviders(makeList([thread], ref, onThreadSelect));

    pressSearchKey(ref, 'ArrowDown');
    pressSearchKey(ref, 'Enter');

    expect(onThreadSelect).toHaveBeenCalledTimes(1);
    expect(onThreadSelect.mock.calls[0]?.[0]?.id).toBe(thread.id);
  });
});
