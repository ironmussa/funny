import { expect, mock, test, vi } from 'bun:test';

import type { FileDiffSummary } from '@funny/shared';
import { render, screen } from '@testing-library/react';

import { TooltipProvider } from '@/components/ui/tooltip';

mock.module('@/components/tool-cards/ExpandedDiffDialog', () => ({
  ExpandedDiffView: () => <div data-testid="expanded-diff-view-stub" />,
}));

const { DiffViewerModal } = await import('@/components/review-pane/DiffViewerModal');

// A branch that deletes a generated folder changes tens of thousands of files.
// The sidebar mounted one row per file, which blocked the main thread for ~40 s
// when a diff was opened.
test('the file sidebar mounts only the visible rows of a very large change set', () => {
  const files: FileDiffSummary[] = Array.from({ length: 5000 }, (_, i) => ({
    path: `build/file-${i}.js`,
    status: 'deleted',
    staged: true,
  }));
  files.push({ path: '.gitignore', status: 'modified', staged: true });
  render(
    <TooltipProvider>
      <DiffViewerModal
        expandedFile=".gitignore"
        expandedSummary={files.at(-1)}
        expandedDiffContent=""
        ExpandedIcon={() => null}
        onClose={vi.fn()}
        onFileSelect={vi.fn()}
        fileSearch=""
        setFileSearch={vi.fn()}
        fileSearchCaseSensitive={false}
        setFileSearchCaseSensitive={vi.fn()}
        filteredDiffs={files}
        summaries={files}
        checkedFiles={new Set()}
        toggleFile={vi.fn()}
        onRevertFile={vi.fn()}
        onIgnore={vi.fn()}
        basePath={undefined}
        loadingDiff={null}
        diffCache={new Map()}
        prThreads={undefined}
        requestFullDiff={vi.fn(async () => null)}
        handleResolveConflict={vi.fn(async () => {})}
        handleStagePatch={vi.fn(async () => {})}
        patchStagingInProgress={false}
        handleSelectionStateChange={vi.fn()}
        selectAllSignal={0}
        deselectAllSignal={0}
      />
    </TooltipProvider>,
  );
  expect(screen.getByTestId('expanded-diff-file-tree')).toBeInTheDocument();
  const rows = document.querySelectorAll('[data-testid^="expanded-diff-file-"]');
  expect(rows.length).toBeLessThan(200);
});
