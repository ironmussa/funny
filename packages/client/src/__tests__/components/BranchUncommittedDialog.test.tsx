import { afterEach, beforeEach, expect, mock, test, vi } from 'bun:test';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { BranchUncommittedDialog } from '@/components/commit-history/BranchUncommittedDialog';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { BranchUncommittedStatsDTO } from '@/lib/api/git';
import { useUIStore } from '@/stores/ui-store';

import { installTestDataLayer } from '../helpers/data-layer-harness';

const ok = <T,>(value: T) => ({ isOk: () => true, isErr: () => false, value });

const getDiffSummary = vi.fn(async () =>
  ok({
    files: [
      {
        path: 'src/first.ts',
        status: 'modified' as const,
        staged: false,
        additions: 3,
        deletions: 1,
      },
      {
        path: 'src/second.ts',
        status: 'added' as const,
        staged: true,
        additions: 5,
        deletions: 0,
      },
    ],
    total: 2,
    truncated: false,
  }),
);

const getFileDiff = vi.fn(async (_threadId: string, filePath: string) =>
  ok({
    diff:
      filePath === 'src/first.ts'
        ? '@@ -1,1 +1,2 @@\n-old first line\n+new first line\n+extra line'
        : '@@ -0,0 +1,1 @@\n+added second line',
  }),
);

const getBranchUncommittedFiles = vi.fn(async () =>
  ok({
    files: [
      {
        path: 'src/other.ts',
        status: 'modified' as const,
        staged: false,
        additions: 2,
        deletions: 1,
      },
    ],
    total: 1,
    truncated: false,
  }),
);

const getBranchUncommittedFileDiff = vi.fn(async () =>
  ok({ diff: '@@ -1,1 +1,1 @@\n-before\n+after' }),
);

mock.module('@/components/FileTree', () => ({
  FileTree: ({
    files,
    onFileClick,
  }: {
    files: Array<{ path: string }>;
    onFileClick: (path: string) => void;
  }) => (
    <div>
      {files.map((file) => (
        <button key={file.path} type="button" onClick={() => onFileClick(file.path)}>
          {file.path}
        </button>
      ))}
    </div>
  ),
}));

mock.module('@/lib/api/git', () => ({
  gitApi: {
    getDiffSummary,
    getFileDiff,
    projectDiffSummary: getDiffSummary,
    projectFileDiff: getFileDiff,
    getBranchUncommittedFiles,
    getBranchUncommittedFileDiff,
    projectBranchUncommittedFiles: getBranchUncommittedFiles,
    projectBranchUncommittedFileDiff: getBranchUncommittedFileDiff,
  },
}));

beforeEach(() => {
  installTestDataLayer();
});

afterEach(() => {
  cleanup();
  getDiffSummary.mockClear();
  getFileDiff.mockClear();
  getBranchUncommittedFiles.mockClear();
  getBranchUncommittedFileDiff.mockClear();
});

const baseStats: BranchUncommittedStatsDTO = {
  branch: 'master',
  worktreePath: '/repo/main',
  isCurrent: true,
  filesChanged: 2,
  linesAdded: 8,
  linesDeleted: 1,
};

function renderDialog(stats: BranchUncommittedStatsDTO | null, onClose = () => {}) {
  return render(
    <TooltipProvider>
      <BranchUncommittedDialog
        stats={stats}
        effectiveThreadId="thread-1"
        projectModeId={null}
        onClose={onClose}
      />
    </TooltipProvider>,
  );
}

test('loads uncommitted files, auto-opens the first file diff, and switches files on click', async () => {
  renderDialog(baseStats);

  expect(screen.getByText('Uncommitted changes')).toBeInTheDocument();
  expect(screen.getByText('master')).toBeInTheDocument();

  await waitFor(() => {
    expect(getDiffSummary).toHaveBeenCalledWith(
      'thread-1',
      undefined,
      undefined,
      expect.any(AbortSignal),
    );
  });

  await waitFor(() => {
    expect(getFileDiff).toHaveBeenCalledWith(
      'thread-1',
      'src/first.ts',
      false,
      expect.any(AbortSignal),
      undefined,
    );
  });

  // Commit-only actions should not be rendered
  expect(screen.queryByTestId('commit-checkout-btn')).toBeNull();
  expect(screen.queryByTestId('commit-revert-btn')).toBeNull();
  expect(screen.queryByTestId('commit-reset-btn')).toBeNull();

  // Clicking the second file loads its diff with its staged flag
  const secondFile = await screen.findByText('src/second.ts');
  fireEvent.click(secondFile);

  await waitFor(() => {
    expect(getFileDiff).toHaveBeenLastCalledWith(
      'thread-1',
      'src/second.ts',
      true,
      expect.any(AbortSignal),
      undefined,
    );
  });
});

test('shows Open in Changes only for the current checkout and uses branch endpoints for other worktrees', async () => {
  useUIStore.setState({ reviewSubTab: 'graph', openPanels: {} });
  const onClose = vi.fn();
  const { rerender } = renderDialog(baseStats, onClose);

  const openChangesBtn = screen.getByTestId('branch-uncommitted-open-changes');
  fireEvent.click(openChangesBtn);
  expect(useUIStore.getState().reviewSubTab).toBe('changes');
  // The changes are shown, not only remembered as the last tab.
  expect(useUIStore.getState().openPanels.right).toBe('review');
  expect(onClose).toHaveBeenCalledTimes(1);

  rerender(
    <TooltipProvider>
      <BranchUncommittedDialog
        stats={{
          ...baseStats,
          branch: 'feat/other',
          worktreePath: '/wt/feat-other',
          isCurrent: false,
        }}
        effectiveThreadId="thread-1"
        projectModeId={null}
        onClose={onClose}
      />
    </TooltipProvider>,
  );

  expect(screen.queryByTestId('branch-uncommitted-open-changes')).toBeNull();
  expect(screen.getByText(/feat-other/)).toBeInTheDocument();

  await waitFor(() => {
    expect(getBranchUncommittedFiles).toHaveBeenCalledWith(
      'thread-1',
      'feat/other',
      expect.any(AbortSignal),
    );
  });
});
