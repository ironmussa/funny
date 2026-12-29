import { expect, mock, test, vi } from 'bun:test';

import type { FileDiffSummary } from '@funny/shared';
import { render, screen } from '@testing-library/react';

import { TooltipProvider } from '@/components/ui/tooltip';

mock.module('@/components/tool-cards/ExpandedDiffDialog', () => ({
  ExpandedDiffView: ({ selectable }: { selectable?: boolean }) => (
    <div data-testid="expanded-diff-view-stub" data-selectable={String(selectable)} />
  ),
}));

const { DiffViewerModal } = await import('@/components/review-pane/DiffViewerModal');

function renderModal(
  files: FileDiffSummary[],
  { diff = '', readOnly = false }: { diff?: string; readOnly?: boolean } = {},
) {
  const open = files.at(-1);
  return render(
    <TooltipProvider>
      <DiffViewerModal
        expandedFile={open?.path ?? null}
        expandedSummary={open}
        expandedDiffContent={diff}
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
        readOnly={readOnly}
        patchStagingInProgress={false}
        handleSelectionStateChange={vi.fn()}
        selectAllSignal={0}
        deselectAllSignal={0}
      />
    </TooltipProvider>,
  );
}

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
  renderModal(files);
  expect(screen.getByTestId('expanded-diff-file-tree')).toBeInTheDocument();
  const rows = document.querySelectorAll('[data-testid^="expanded-diff-file-"]');
  expect(rows.length).toBeLessThan(200);
});

test('lines are selected only where they can be staged', () => {
  const file: FileDiffSummary = { path: 'a.ts', status: 'modified', staged: false };
  const selectable = (...args: Parameters<typeof renderModal>) => {
    const { unmount } = renderModal(...args);
    const value = screen.getByTestId('expanded-diff-view-stub').dataset.selectable;
    unmount();
    return value;
  };
  expect(selectable([file])).toBe('true');
  // Its diff is what is staged already.
  expect(selectable([{ ...file, staged: true }])).toBe('false');
  // Its lines belong to another repository.
  expect(selectable([{ ...file, kind: 'submodule' }])).toBe('false');
  expect(selectable([file], { readOnly: true })).toBe('false');
  // The runner could not read it as UTF-8: the patch would write the replacement mark.
  expect(selectable([file], { diff: '@@ -1 +1 @@\n-a\n+\uFFFD\n' })).toBe('false');
});
