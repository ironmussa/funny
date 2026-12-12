import { includesSearchText } from '@funny/shared/lib/text-search';
import { Archive, ArchiveRestore, FileCode, Trash2, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { BranchBadge } from '@/components/BranchBadge';
import { FileTree } from '@/components/FileTree';
import { ListRowMenu } from '@/components/ListRowMenu';
import { ExpandedDiffView } from '@/components/tool-cards/ExpandedDiffDialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { HighlightText } from '@/components/ui/highlight-text';
import { LoadingState } from '@/components/ui/loading-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SearchBar } from '@/components/ui/search-bar';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import type { UseStashStateResult } from '@/hooks/use-stash-state';
import { parseDiffOld, parseDiffNew } from '@/lib/diff-parse';
import { listRowClassName, listRowTitleClassName } from '@/lib/list-row-styles';
import { timeAgo } from '@/lib/thread-utils';
import { cn } from '@/lib/utils';

import { TabSearchRow, TabToolbar, TabToolbarRefresh, tabCountLabel } from './TabToolbar';

interface StashTabProps {
  stash: UseStashStateResult;
  currentBranch: string | undefined;
  isAgentRunning: boolean;
  /** Caller opens its confirm dialog; the drop is executed via stash.executeStashDrop. */
  onRequestDrop: (stashIndex: string) => void;
}

export function StashTab({ stash, currentBranch, isAgentRunning, onRequestDrop }: StashTabProps) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const {
    stashEntries,
    filteredStashEntries,
    otherBranchStashGroups,
    selectedStashIndex,
    setSelectedStashIndex,
    selectedStashEntry,
    stashFiles,
    stashTreeFiles,
    stashFilesLoading,
    stashDialogFile,
    stashDialogDiff,
    stashDialogDiffLoading,
    stashDialogDiffCache,
    stashFileSearch,
    setStashFileSearch,
    stashFileSearchCaseSensitive,
    setStashFileSearchCaseSensitive,
    stashPopInProgress,
    stashDropInProgress,
    stashListLoading,
    handleStashPop,
    loadStashFileDiff,
    refreshStashList,
  } = stash;

  const noStashesTitle = currentBranch
    ? t('review.noStashesOnBranch', {
        branch: currentBranch,
        defaultValue: `No stashed changes on ${currentBranch}`,
      })
    : t('review.noStashes', 'No stashed changes');

  const refresh = (
    <TabToolbarRefresh
      loading={stashListLoading}
      onRefresh={() => void refreshStashList()}
      data-testid="stash-refresh"
    />
  );

  // With no stash the search row stays, like every tab's (openspec `unified-tool-workbench`).
  if (stashEntries.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <StashToolbar refresh={refresh} />
        <StashSearchBar
          query={query}
          onQueryChange={setQuery}
          caseSensitive={caseSensitive}
          onCaseSensitiveChange={setCaseSensitive}
          shown={0}
          total={0}
        />
        <EmptyState icon={Archive} title={noStashesTitle} />
      </div>
    );
  }

  const shown = filterStashes(filteredStashEntries, otherBranchStashGroups, currentBranch, {
    query,
    caseSensitive,
  });

  const rowProps = {
    query,
    caseSensitive,
    now,
    isAgentRunning,
    stashPopInProgress,
    stashDropInProgress,
    onSelect: setSelectedStashIndex,
    onPop: handleStashPop,
    onRequestDrop,
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <StashToolbar refresh={refresh} />
      <StashSearchBar
        query={query}
        onQueryChange={setQuery}
        caseSensitive={caseSensitive}
        onCaseSensitiveChange={setCaseSensitive}
        shown={shown.here.length + shown.other.length}
        total={stashEntries.length}
      />
      <StashList shown={shown} currentBranch={currentBranch} rowProps={rowProps} />

      {/* Stash detail dialog */}
      <Dialog
        open={!!selectedStashIndex}
        onOpenChange={(open) => {
          if (!open) setSelectedStashIndex(null);
        }}
      >
        <DialogContent
          flush
          className="flex h-[85vh] max-w-[90vw] flex-col"
          data-testid="stash-detail-dialog"
        >
          <div className="border-border shrink-0 border-b px-4 py-3">
            <div className="flex items-start justify-between gap-2">
              <DialogTitle size="sm" leading="tight">
                {selectedStashEntry?.message ?? t('review.stashDetails', 'Stash details')}
              </DialogTitle>
              <Button
                variant="muted"
                size="icon-xs"
                onClick={() => setSelectedStashIndex(null)}
                className="shrink-0"
                data-testid="stash-detail-close"
              >
                <X className="icon-xs" />
              </Button>
            </div>
            <DialogDescription className="sr-only">
              {t('review.stashDetailsDesc', 'Stash detail with file changes and diffs')}
            </DialogDescription>
            {selectedStashEntry && (
              <div className="text-muted-foreground text-compact flex items-center gap-1.5 pt-1">
                <Archive className="icon-xs shrink-0" />
                <code className="text-primary shrink-0 font-mono">{selectedStashEntry.index}</code>
                <span className="text-2xs shrink-0">
                  {timeAgo(selectedStashEntry.createdAt, t, now)}
                </span>
                <span className="text-muted-foreground shrink-0">
                  &middot; {stashFiles.length} file{stashFiles.length !== 1 ? 's' : ''}
                </span>
              </div>
            )}
          </div>

          {stashFilesLoading ? (
            <LoadingState
              testId="stash-detail-loading"
              label={t('review.loading', 'Loading changes…')}
            />
          ) : (
            <div className="flex min-h-0 flex-1">
              <div
                className="border-border flex w-[280px] shrink-0 flex-col border-r"
                data-testid="stash-detail-file-tree"
              >
                {stashFiles.length > 0 && (
                  <div className="border-sidebar-border shrink-0 border-b px-2 py-1">
                    <SearchBar
                      query={stashFileSearch}
                      onQueryChange={setStashFileSearch}
                      placeholder={t('review.searchFiles', 'Filter files…')}
                      totalMatches={stashTreeFiles.length}
                      resultLabel={
                        stashFileSearch ? `${stashTreeFiles.length}/${stashFiles.length}` : ''
                      }
                      caseSensitive={stashFileSearchCaseSensitive}
                      onCaseSensitiveChange={setStashFileSearchCaseSensitive}
                      onClose={stashFileSearch ? () => setStashFileSearch('') : undefined}
                      autoFocus={false}
                      testIdPrefix="stash-detail-file-filter"
                    />
                  </div>
                )}
                <div className="min-h-0 flex-1">
                  {stashFiles.length === 0 ? (
                    <EmptyState fill={false} title={t('review.noFiles', 'No files')} />
                  ) : stashTreeFiles.length === 0 ? (
                    <EmptyState
                      fill={false}
                      title={t('history.noMatchingFiles', 'No matching files')}
                    />
                  ) : (
                    <FileTree
                      files={stashTreeFiles}
                      selectedFile={stashDialogFile}
                      onFileClick={(p) =>
                        selectedStashIndex && loadStashFileDiff(selectedStashIndex, p)
                      }
                      testIdPrefix="stash-detail"
                      virtualize
                      searchQuery={stashFileSearch || undefined}
                    />
                  )}
                </div>
              </div>

              <div className="flex min-w-0 flex-1 flex-col" data-testid="stash-detail-diff-pane">
                {!stashDialogFile ? (
                  <div className="text-muted-foreground flex flex-1 flex-col items-center justify-center gap-2">
                    <FileCode className="size-8 opacity-30" />
                    <p className="text-xs">
                      {t('history.selectFile', 'Select a file to view changes')}
                    </p>
                  </div>
                ) : (
                  <ExpandedDiffView
                    filePath={stashDialogFile}
                    oldValue={stashDialogDiff ? parseDiffOld(stashDialogDiff) : ''}
                    newValue={stashDialogDiff ? parseDiffNew(stashDialogDiff) : ''}
                    loading={stashDialogDiffLoading}
                    rawDiff={stashDialogDiff ?? undefined}
                    files={stashTreeFiles}
                    onFileSelect={(p) =>
                      selectedStashIndex && loadStashFileDiff(selectedStashIndex, p)
                    }
                    diffCache={stashDialogDiffCache}
                  />
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Refresh. The stash count is on the search line. */
function StashToolbar({ refresh }: { refresh: ReactNode }) {
  return <TabToolbar data-testid="stash-toolbar">{refresh}</TabToolbar>;
}

/** The stash message without git's "On <branch>:" / "WIP on <branch>:" prefix: the row shows the branch itself. */
function stashTitle(message: string): string {
  return message.replace(/^(?:WIP )?[Oo]n [^:]+:\s*/, '') || message;
}

type StashEntry = UseStashStateResult['filteredStashEntries'][number];

/** Whether a stash matches the list's filter: its message or the branch it was made on. */
function stashMatchesSearch(entry: StashEntry, branch: string | undefined, search: StashSearch) {
  const needle = search.query.trim();
  if (!needle) return true;
  return [stashTitle(entry.message), branch].some(
    (field) => !!field && includesSearchText(field, needle, search.caseSensitive),
  );
}

/** The list's filter: the typed words and the Aa (match case) toggle. */
interface StashSearch {
  query: string;
  caseSensitive: boolean;
}

type StashRowProps = Omit<
  Parameters<typeof StashRow>[0],
  'entry' | 'branch' | 'current' | 'otherBranch'
>;

interface ShownStashes {
  /** This branch's stashes that match. */
  here: StashEntry[];
  /** Other branches' stashes that match, with their branch. */
  other: { entry: StashEntry; branch: string }[];
}

/** The stashes the list's filter keeps, this branch's first. */
function filterStashes(
  here: StashEntry[],
  otherGroups: UseStashStateResult['otherBranchStashGroups'],
  currentBranch: string | undefined,
  search: StashSearch,
): ShownStashes {
  return {
    here: here.filter((entry) => stashMatchesSearch(entry, currentBranch, search)),
    other: otherGroups.flatMap((group) =>
      group.entries
        .filter((entry) => stashMatchesSearch(entry, group.branch, search))
        .map((entry) => ({ entry, branch: group.branch })),
    ),
  };
}

/** The line under the toolbar that filters the stashes, like the worktrees'. */
function StashSearchBar({
  query,
  onQueryChange,
  caseSensitive,
  onCaseSensitiveChange,
  shown,
  total,
}: {
  query: string;
  onQueryChange: (query: string) => void;
  caseSensitive: boolean;
  onCaseSensitiveChange: (value: boolean) => void;
  shown: number;
  total: number;
}) {
  const { t } = useTranslation();
  return (
    <TabSearchRow
      query={query}
      onQueryChange={onQueryChange}
      caseSensitive={caseSensitive}
      onCaseSensitiveChange={onCaseSensitiveChange}
      placeholder={t('review.searchStashes', 'Filter stashes…')}
      totalMatches={shown}
      resultLabel={tabCountLabel(shown, total, (count) =>
        t('review.toolbarCount.stashes', { count }),
      )}
      onClose={query ? () => onQueryChange('') : undefined}
      testIdPrefix="stash-search"
    />
  );
}

/**
 * The stashes the filter keeps, in one list: this branch's first (branch chip
 * outlined), then the other branches' — each row names its branch, like the
 * worktrees. Says so when none matches.
 */
function StashList({
  shown,
  currentBranch,
  rowProps,
}: {
  shown: ShownStashes;
  currentBranch: string | undefined;
  rowProps: StashRowProps;
}) {
  const { t } = useTranslation();
  if (shown.here.length + shown.other.length === 0) {
    return (
      <EmptyState
        icon={Archive}
        title={t('review.noMatchingStashes', 'No stash matches the search')}
        testId="stash-no-match"
      />
    );
  }
  return (
    <ScrollArea className="flex min-h-0 flex-1 flex-col">
      <div className="divide-sidebar-border flex flex-col divide-y" data-testid="stash-list">
        {shown.here.map((entry) => (
          <StashRow key={entry.index} entry={entry} branch={currentBranch} current {...rowProps} />
        ))}
        {shown.other.map(({ entry, branch }) => (
          <StashRow
            key={entry.index}
            entry={entry}
            branch={branch}
            otherBranch={branch}
            {...rowProps}
          />
        ))}
      </div>
    </ScrollArea>
  );
}

/**
 * One stash in the list: opens its detail; pop and discard are in its ⋮ menu.
 */
function StashRow({
  entry,
  branch,
  current = false,
  otherBranch,
  now,
  isAgentRunning,
  stashPopInProgress,
  stashDropInProgress,
  onSelect,
  onPop,
  onRequestDrop,
  query,
  caseSensitive,
}: {
  entry: StashEntry;
  /** The list's filter: the matching part of the title and branch is marked. */
  query: string;
  caseSensitive: boolean;
  /** The branch the stash was made on (shown on the row). */
  branch?: string;
  /** The stash was made on the checked-out branch: its branch chip is outlined. */
  current?: boolean;
  /** Set when the stash was made on another branch: popping it here is refused. */
  otherBranch?: string;
  now: number;
  isAgentRunning: boolean;
  stashPopInProgress: UseStashStateResult['stashPopInProgress'];
  stashDropInProgress: UseStashStateResult['stashDropInProgress'];
  onSelect: (idx: string) => void;
  onPop: () => void;
  onRequestDrop: (idx: string) => void;
}) {
  const { t } = useTranslation();
  const idx = entry.index.replace('stash@{', '').replace('}', '');
  return (
    <div
      role="button"
      tabIndex={0}
      className={cn(listRowClassName, 'cursor-pointer text-left')}
      onClick={() => onSelect(idx)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(idx);
        }
      }}
      data-testid={`stash-entry-${idx}`}
    >
      {/* Icon, title, then its branch right after the title (like the worktree rows). */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className="flex size-3.5 shrink-0 items-center justify-center">
          <Archive
            className="icon-xs text-muted-foreground"
            aria-hidden
            data-testid={`stash-icon-${idx}`}
          />
        </span>
        <span className={cn(listRowTitleClassName, 'min-w-0 truncate')}>
          <HighlightText
            text={stashTitle(entry.message)}
            query={query}
            caseSensitive={caseSensitive}
          />
        </span>
        {branch && (
          <span className="flex max-w-[60%] min-w-0 shrink-0 items-center">
            <BranchBadge
              branch={branch}
              size="xs"
              highlighted={current}
              highlightLabel={t('review.stashCurrentBranch', 'Current')}
              query={query}
              queryCaseSensitive={caseSensitive}
              data-testid={`stash-branch-${idx}`}
            />
          </span>
        )}
      </div>
      <StashRowMenu
        idx={idx}
        time={timeAgo(entry.createdAt, t, now)}
        otherBranch={otherBranch}
        popping={stashPopInProgress && idx === '0'}
        dropping={stashDropInProgress === idx}
        popDisabled={stashPopInProgress || isAgentRunning}
        dropDisabled={!!stashDropInProgress || isAgentRunning}
        onPop={onPop}
        onRequestDrop={onRequestDrop}
      />
    </div>
  );
}

/**
 * The row's ⋮ menu: pop (only the latest stash, and only on the branch it was
 * made on; otherwise the item is disabled and says why) and discard (the
 * caller confirms).
 */
function StashRowMenu({
  idx,
  time,
  otherBranch,
  popping,
  dropping,
  popDisabled,
  dropDisabled,
  onPop,
  onRequestDrop,
}: {
  idx: string;
  /** The stash's age: the ⋮ takes its place on hover. */
  time: string;
  otherBranch?: string;
  popping: boolean;
  dropping: boolean;
  popDisabled: boolean;
  dropDisabled: boolean;
  onPop: () => void;
  onRequestDrop: (idx: string) => void;
}) {
  const { t } = useTranslation();
  const blocked = !!otherBranch || idx !== '0';
  const popLabel = otherBranch
    ? t('review.popStashOtherBranch', {
        branch: otherBranch,
        defaultValue: `Made on ${otherBranch}: switch to that branch to pop it`,
      })
    : idx === '0'
      ? t('review.popStash', 'Pop stash')
      : t('review.popStashOnlyLatest', 'Only the latest stash can be popped');
  return (
    <ListRowMenu testId={`stash-menu-${idx}`} time={time} busy={popping || dropping}>
      <DropdownMenuItem
        disabled={blocked || popDisabled}
        onClick={onPop}
        data-testid={`stash-pop-${idx}`}
      >
        <ArchiveRestore />
        {popLabel}
      </DropdownMenuItem>
      <DropdownMenuItem
        variant="destructive"
        disabled={dropDisabled}
        onClick={() => onRequestDrop(idx)}
        data-testid={`stash-drop-${idx}`}
      >
        <Trash2 />
        {t('review.dropStash', 'Discard stash')}
      </DropdownMenuItem>
    </ListRowMenu>
  );
}
