import type { FileDiffSummary } from '@funny/shared';
import { FileCode } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { FileTree } from '@/components/FileTree';
import { ResizableFileSidebar } from '@/components/ResizableFileSidebar';
import { ExpandedDiffView } from '@/components/tool-cards/ExpandedDiffDialog';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { SearchBar } from '@/components/ui/search-bar';
import { parseDiffNew, parseDiffOld } from '@/lib/diff-parse';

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

function DiffFileSidebar({
  view,
  testIdPrefix,
  emptyFilesLabel,
}: {
  view: ActiveDiffView;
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
    <ResizableFileSidebar testIdPrefix={testIdPrefix}>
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
    </ResizableFileSidebar>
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
        testIdPrefix={testIdPrefix}
        emptyFilesLabel={emptyFilesLabel ?? t('history.noFiles', 'No files changed')}
      />
      <DiffContentPane view={view} testIdPrefix={testIdPrefix} />
    </div>
  );
}
