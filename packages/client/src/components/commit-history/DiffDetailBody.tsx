import type { FileDiffSummary } from '@funny/shared';
import { FileCode } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { FileTree } from '@/components/FileTree';
import { ExpandedDiffView } from '@/components/tool-cards/ExpandedDiffDialog';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { ResizeHandle, useResizeHandle } from '@/components/ui/resize-handle';
import { SearchBar } from '@/components/ui/search-bar';
import { parseDiffNew, parseDiffOld } from '@/lib/diff-parse';

const SIDEBAR_WIDTH_STORAGE_KEY = 'commit-detail-dialog:sidebar-width';
const SIDEBAR_MIN_WIDTH = 180;
const SIDEBAR_MAX_WIDTH = 600;
const SIDEBAR_DEFAULT_WIDTH = 280;

export interface ActiveDiffView {
  totalFiles: number;
  treeFiles: FileDiffSummary[];
  fileSearch: string;
  setFileSearch: (value: string) => void;
  fileSearchCaseSensitive: boolean;
  setFileSearchCaseSensitive: (value: boolean) => void;
  expandedFile: string | null;
  diffContent: string | null;
  diffLoading: boolean;
  handleFileClick: (filePath: string) => void;
  diffCache: Map<string, string>;
}

export function filterFilesBySearch(
  files: FileDiffSummary[],
  search: string,
  caseSensitive: boolean,
): FileDiffSummary[] {
  if (!search.trim()) return files;
  if (caseSensitive) return files.filter((f) => f.path.includes(search));
  const q = search.toLowerCase();
  return files.filter((f) => f.path.toLowerCase().includes(q));
}

function useSidebarWidth() {
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const stored = Number(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY));
    return Number.isFinite(stored) && stored >= SIDEBAR_MIN_WIDTH && stored <= SIDEBAR_MAX_WIDTH
      ? stored
      : SIDEBAR_DEFAULT_WIDTH;
  });
  const sidebarWidthAtDragStart = useRef(sidebarWidth);
  const { resizing, handlePointerDown, handlePointerMove, handlePointerUp } = useResizeHandle({
    direction: 'horizontal',
    onResizeStart: () => {
      sidebarWidthAtDragStart.current = sidebarWidth;
    },
    onResize: (delta) => {
      const next = Math.max(
        SIDEBAR_MIN_WIDTH,
        Math.min(SIDEBAR_MAX_WIDTH, sidebarWidthAtDragStart.current + delta),
      );
      setSidebarWidth(next);
    },
  });

  useEffect(() => {
    if (resizing) return;
    localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(sidebarWidth));
  }, [resizing, sidebarWidth]);

  return { sidebarWidth, resizing, handlePointerDown, handlePointerMove, handlePointerUp };
}

function DiffFileSidebar({
  view,
  width,
  testIdPrefix,
  emptyFilesLabel,
}: {
  view: ActiveDiffView;
  width: number;
  testIdPrefix: string;
  emptyFilesLabel: string;
}) {
  const { t } = useTranslation();
  const {
    totalFiles,
    treeFiles,
    fileSearch,
    setFileSearch,
    fileSearchCaseSensitive,
    setFileSearchCaseSensitive,
    expandedFile,
    handleFileClick,
  } = view;
  return (
    <div
      className="flex w-[var(--commit-detail-sidebar-width)] shrink-0 flex-col"
      style={{ '--commit-detail-sidebar-width': `${width}px` }}
      data-testid={`${testIdPrefix}-file-tree`}
    >
      {totalFiles > 0 && (
        <div className="border-sidebar-border shrink-0 border-b px-2 py-1">
          <SearchBar
            query={fileSearch}
            onQueryChange={setFileSearch}
            placeholder={t('review.searchFiles', 'Filter files…')}
            totalMatches={treeFiles.length}
            resultLabel={fileSearch ? `${treeFiles.length}/${totalFiles}` : ''}
            caseSensitive={fileSearchCaseSensitive}
            onCaseSensitiveChange={setFileSearchCaseSensitive}
            onClose={fileSearch ? () => setFileSearch('') : undefined}
            autoFocus={false}
            testIdPrefix={`${testIdPrefix}-file-filter`}
          />
        </div>
      )}
      <div className="min-h-0 flex-1">
        {totalFiles === 0 ? (
          <EmptyState fill={false} title={emptyFilesLabel} />
        ) : treeFiles.length === 0 ? (
          <EmptyState fill={false} title={t('history.noMatchingFiles', 'No matching files')} />
        ) : (
          <FileTree
            files={treeFiles}
            selectedFile={expandedFile}
            onFileClick={handleFileClick}
            testIdPrefix={testIdPrefix}
            virtualize
            searchQuery={fileSearch || undefined}
          />
        )}
      </div>
    </div>
  );
}

function DiffContentPane({ view, testIdPrefix }: { view: ActiveDiffView; testIdPrefix: string }) {
  const { t } = useTranslation();
  const { expandedFile, diffContent, diffLoading, treeFiles, handleFileClick, diffCache } = view;
  return (
    <div className="flex min-w-0 flex-1 flex-col" data-testid={`${testIdPrefix}-diff-pane`}>
      {!expandedFile ? (
        <div className="text-muted-foreground flex flex-1 flex-col items-center justify-center gap-2">
          <FileCode className="size-8 opacity-30" />
          <p className="text-xs">{t('history.selectFile', 'Select a file to view changes')}</p>
        </div>
      ) : (
        <ExpandedDiffView
          filePath={expandedFile}
          oldValue={diffContent ? parseDiffOld(diffContent) : ''}
          newValue={diffContent ? parseDiffNew(diffContent) : ''}
          loading={diffLoading}
          rawDiff={diffContent ?? undefined}
          files={treeFiles}
          onFileSelect={handleFileClick}
          diffCache={diffCache}
        />
      )}
    </div>
  );
}

/**
 * Shared split-pane body for diff inspection dialogs (commit details and
 * branch uncommitted changes): searchable file tree on the left, resizable
 * splitter, and unified/split diff viewer on the right.
 */
export function DiffDetailBody({
  loading,
  view,
  testIdPrefix,
  emptyFilesLabel,
}: {
  loading: boolean;
  view: ActiveDiffView;
  testIdPrefix: string;
  emptyFilesLabel?: string;
}) {
  const { t } = useTranslation();
  const { sidebarWidth, resizing, handlePointerDown, handlePointerMove, handlePointerUp } =
    useSidebarWidth();

  if (loading) {
    return (
      <LoadingState
        testId={`${testIdPrefix}-loading`}
        label={t('review.loading', 'Loading changes…')}
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1">
      <DiffFileSidebar
        view={view}
        width={sidebarWidth}
        testIdPrefix={testIdPrefix}
        emptyFilesLabel={emptyFilesLabel ?? t('history.noFiles', 'No files changed')}
      />
      <ResizeHandle
        direction="horizontal"
        resizing={resizing}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        data-testid={`${testIdPrefix}-sidebar-resize`}
      />
      <DiffContentPane view={view} testIdPrefix={testIdPrefix} />
    </div>
  );
}
