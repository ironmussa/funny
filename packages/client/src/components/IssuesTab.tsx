import type { EnrichedGitHubIssue, IssueFilterOptions } from '@funny/shared';
import { MAX_ISSUES_PER_SEND } from '@funny/shared/contracts/factory';
import { MAX_ISSUES_PER_DELETE } from '@funny/shared/contracts/github-issues';
import type { TFunction } from 'i18next';
import { CircleDot } from 'lucide-react';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { AuthorBadge } from '@/components/AuthorBadge';
import { GitHubProjectGate } from '@/components/GitHubProjectGate';
import { IssueLabelBadges, IssueLinkBadges } from '@/components/IssueBadges';
import { IssueBlockedBadge } from '@/components/IssueBlockedBadge';
import { IssueChip } from '@/components/IssueChip';
import { IssueDetailDialog } from '@/components/IssueDetailDialog';
import { IssueAssignees } from '@/components/issues/IssueAssignees';
import {
  canSelectIssue,
  canSendIssue,
  IssuesFactoryUnavailable,
  IssueSelectToggle,
  useIssueFactory,
  type IssueFactory,
} from '@/components/issues/IssueFactoryControls';
import {
  EMPTY_ISSUE_FILTERS,
  hasActiveIssueFilters,
  IssueFilterBar,
  type IssueFilterState,
  type IssueState,
} from '@/components/issues/IssueFilterBar';
import { IssueRowMenu } from '@/components/issues/IssueRowMenu';
import { IssuesDeleteDialog } from '@/components/issues/IssuesDeleteDialog';
import { IssuesSelectionBar } from '@/components/issues/IssuesSelectionBar';
import { IssueStateIcon } from '@/components/IssueStateIcon';
import { LoadMoreSentinel } from '@/components/LoadMoreSentinel';
import { ListControls } from '@/components/review-pane/ListControls';
import {
  TabToolbarExternalLink,
  TabSearchRow,
  TabToolbarRefresh,
  tabCountLabel,
} from '@/components/review-pane/TabToolbar';
import { SubIssuesBadge } from '@/components/SubIssuesBadge';
import { EmptyState } from '@/components/ui/empty-state';
import { HighlightText } from '@/components/ui/highlight-text';
import { LoadingState } from '@/components/ui/loading-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useIssueFilterOptions } from '@/data/issue-filters/hooks';
import { useGitHubProjectId } from '@/hooks/use-github-project-id';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { usePagedGitHubList, type FetchGitHubListPage } from '@/hooks/use-paged-github-list';
import { useResettableState } from '@/hooks/use-resettable-state';
import { useStartThreadFromIssue } from '@/hooks/use-start-thread-from-issue';
import { api } from '@/lib/api';
import { buildIssueThreadPrompt } from '@/lib/build-issue-thread-prompt';
import { selectAllState, toggleCapped } from '@/lib/capped-selection';
import { createClientLogger } from '@/lib/client-logger';
import { issueMatchesText, issueTitleHighlights } from '@/lib/issue-text-match';
import { listRowClassName, listRowTitleClassName } from '@/lib/list-row-styles';
import { cn } from '@/lib/utils';

const log = createClientLogger('issues-tab');

function timeAgo(dateStr: string, now: number): string {
  const seconds = Math.floor((now - new Date(dateStr).getTime()) / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  const months = Math.floor(days / 30);
  return `${months}mo`;
}

interface IssuesTabProps {
  visible?: boolean;
}

export function IssuesTab({ visible }: IssuesTabProps) {
  return (
    <GitHubProjectGate visible={visible}>
      <IssuesContent visible={visible} />
    </GitHubProjectGate>
  );
}

function IssuesContent({ visible }: IssuesTabProps) {
  const { t } = useTranslation();
  const projectId = useGitHubProjectId();
  if (!projectId) {
    return (
      <EmptyState
        icon={CircleDot}
        title={t('review.issues.noProject', 'Select a project to view issues')}
      />
    );
  }
  return <ProjectIssues projectId={projectId} visible={visible} />;
}

function ProjectIssues({ projectId, visible }: IssuesTabProps & { projectId: string }) {
  const { t } = useTranslation();
  const [state, setState] = useState<IssueState>('open');
  // Filters belong to the project: switching projects starts without any.
  const [filters, setFilters] = useResettableState<IssueFilterState>(EMPTY_ISSUE_FILTERS, [
    projectId,
  ]);
  // What is typed in the search box: filters the loaded issues until Enter sends it to GitHub.
  const [searchText, setSearchText] = useResettableState('', [projectId]);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const filterOptions = useIssueFilterOptions(projectId, !!visible);
  const [selectedIssue, setSelectedIssue] = useState<EnrichedGitHubIssue | null>(null);
  const issues = useProjectIssueList({
    projectId,
    visible,
    state,
    filters,
    searchText,
    caseSensitive,
  });
  const { list, selection, factory } = issues;
  const createThread = useCreateIssueThread(projectId, list.repoInfo);
  const [deletingIssue, setDeletingIssue] = useState<number | null>(null);
  const onDeleted = (deleted: number[]) => {
    selection.leave(deleted);
    if (deleted.length > 0) list.refresh();
  };

  // Clicking a label chip on a row toggles that label in the Labels filter, the
  // same value the filter bar's multi-select sets.
  const toggleLabel = useCallback(
    (name: string) => setFilters((current) => withLabelToggled(current, name)),
    [setFilters],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="issues-tab">
      <IssuesSearchRow
        text={searchText}
        onTextChange={setSearchText}
        submitted={filters.search}
        onSubmit={(search) => setFilters((current) => ({ ...current, search }))}
        caseSensitive={caseSensitive}
        onCaseSensitiveChange={setCaseSensitive}
        shown={issues.shown.length}
        loaded={list.items.length}
        leading={
          <TabToolbarRefresh
            loading={list.loading}
            onRefresh={list.refresh}
            data-testid="issues-refresh"
          />
        }
        trailing={<IssuesGitHubLink repoInfo={list.repoInfo} />}
      />
      <ListControls
        selected={selection.selected.length}
        selectable={selection.selectable.length}
        max={MAX_SELECTED}
        onToggleAll={selection.toggleAll}
        selectAllLabel={t('issues.selectAll', 'Select all issues')}
        testIdPrefix="issues"
      >
        <IssuesFiltersOrSelection
          projectId={projectId}
          factory={factory}
          selection={selection}
          issues={list.items}
          options={filterOptions.options}
          onUpdated={list.refresh}
          onDeleted={onDeleted}
          filterBar={
            <IssueFilterBar
              value={filters}
              onChange={setFilters}
              options={filterOptions.options}
              optionsLoading={filterOptions.loading}
              state={state}
              onStateChange={setState}
              searchText={searchText}
              onSearchTextChange={setSearchText}
            />
          }
        />
      </ListControls>
      <IssuesBody
        issues={issues.shown}
        loading={list.loading}
        error={list.error}
        empty={{
          filtered: isIssueListFiltered(filters, issues.localText),
          state,
          typedSearch: issues.localText.trim(),
        }}
        rows={{
          projectId,
          highlight: searchText.trim(),
          highlightCaseSensitive: caseSensitive,
          factory,
          selected: selection.selected,
          onToggle: selection.toggle,
          activeLabels: filters.labels,
          onToggleLabel: toggleLabel,
          hasMore: list.hasMore,
          loadingMore: list.loadingMore,
          onLoadMore: list.loadMore,
          onOpenIssue: setSelectedIssue,
          onCreateThread: createThread,
          onDeleteIssue: setDeletingIssue,
        }}
      />
      <SelectedIssueDialog
        projectId={projectId}
        issue={selectedIssue}
        onCreateThread={createThread}
        onClose={() => setSelectedIssue(null)}
      />
      {deletingIssue !== null && (
        <IssuesDeleteDialog
          projectId={projectId}
          issueNumbers={[deletingIssue]}
          open
          onOpenChange={(open) => {
            if (!open) setDeletingIssue(null);
          }}
          onDeleted={onDeleted}
        />
      )}
    </div>
  );
}

/** The filters with `name` added to the Labels filter, or removed if it was there. */
function withLabelToggled(filters: IssueFilterState, name: string): IssueFilterState {
  const labels = filters.labels.includes(name)
    ? filters.labels.filter((l) => l !== name)
    : [...filters.labels, name];
  return { ...filters, labels };
}

/**
 * The project's issues in a state, with the filters: the paged list from GitHub,
 * what it shows of it (typed words still filter it), the factory, and the selection.
 */
function useProjectIssueList({
  projectId,
  visible,
  state,
  filters,
  searchText,
  caseSensitive,
}: {
  projectId: string;
  visible?: boolean;
  state: IssueState;
  filters: IssueFilterState;
  searchText: string;
  caseSensitive: boolean;
}) {
  const { t } = useTranslation();
  const factory = useIssueFactory(projectId);
  const fetchPage = useIssuesFetchPage(projectId, state, filters);
  const list = usePagedGitHubList({
    visible,
    fetchPage,
    errorFallback: t('issues.error', 'Failed to load issues'),
  });
  const { localText, shownIssues } = useShownIssues(
    list.items,
    searchText,
    filters.search,
    caseSensitive,
  );
  const selection = useIssueSelection(shownIssues, factory, [projectId, state, filters, localText]);
  return { factory, list, localText, shown: shownIssues, selection };
}

/** Starts a thread from an issue; undefined until the repository is known. */
function useCreateIssueThread(
  projectId: string,
  repoInfo: { owner: string; repo: string } | null,
): ((issue: EnrichedGitHubIssue) => void) | undefined {
  const startThreadFromIssue = useStartThreadFromIssue();
  return useMemo(() => {
    if (!repoInfo) return undefined;
    return (issue) =>
      startThreadFromIssue(projectId, {
        prompt: buildIssueThreadPrompt(issue, repoInfo),
        branchName: issue.suggestedBranchName,
        title: issue.title,
      });
  }, [projectId, repoInfo, startThreadFromIssue]);
}

/** The open issue's detail; a new thread can start from it once the repository is known. */
function SelectedIssueDialog({
  projectId,
  issue,
  onCreateThread,
  onClose,
}: {
  projectId: string;
  issue: EnrichedGitHubIssue | null;
  onCreateThread?: (issue: EnrichedGitHubIssue) => void;
  onClose: () => void;
}) {
  if (!issue) return null;
  return (
    <IssueDetailDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      projectId={projectId}
      issue={issue}
      onCreateThread={onCreateThread}
    />
  );
}

/** Loads one page of the project's issues in a state, with the filters. */
function useIssuesFetchPage(
  projectId: string,
  state: IssueState,
  filters: IssueFilterState,
): FetchGitHubListPage<EnrichedGitHubIssue> | null {
  return useMemo(() => {
    if (!projectId) return null;
    return (page, signal, cursor) =>
      api
        .githubIssuesEnriched(projectId, { state, page, per_page: 30, cursor, ...filters }, signal)
        .map((data) => ({ ...data, items: data.issues }))
        .mapErr((error) => {
          if (!signal.aborted) {
            log.error('failed to load issues', { projectId, state, error: error.message });
          }
          return error;
        });
  }, [projectId, state, filters]);
}

/**
 * The issues the list shows: each once, and only those matching the words typed
 * but not yet sent to GitHub (`localText`). Words GitHub was already asked for
 * filter nothing here: its answer is the list, matched in the body too.
 */
function useShownIssues(
  items: EnrichedGitHubIssue[],
  searchText: string,
  sentSearch: string,
  caseSensitive: boolean,
) {
  const localText = searchText.trim() === sentSearch.trim() ? '' : searchText;
  const shownIssues = useMemo(() => {
    // A search's first page carries the issues found by title, which a later
    // page of GitHub's own results can bring again.
    const seen = new Set<number>();
    return items.filter((issue) => {
      if (seen.has(issue.number)) return false;
      seen.add(issue.number);
      return !localText || issueMatchesText(issue, localText, caseSensitive);
    });
  }, [items, localText, caseSensitive]);
  return { localText, shownIssues };
}

/** A filter is set or words are typed: the empty state says no issue matches. */
function isIssueListFiltered(filters: IssueFilterState, localText: string): boolean {
  return hasActiveIssueFilters(filters) || localText.trim() !== '';
}

/** The filter bar, or the selection's actions in its place while issues are selected. */
function IssuesFiltersOrSelection({
  projectId,
  factory,
  selection,
  issues,
  options,
  onUpdated,
  onDeleted,
  filterBar,
}: {
  projectId: string;
  factory: IssueFactory;
  selection: IssueSelection;
  issues: EnrichedGitHubIssue[];
  options: IssueFilterOptions | null;
  /** The selected issues changed on GitHub: the list is read again. */
  onUpdated: () => void;
  /** The issues GitHub deleted: they leave the selection and the list. */
  onDeleted: (deleted: number[]) => void;
  filterBar: ReactNode;
}) {
  if (selection.selected.length === 0) return filterBar;
  const labelsOf = (n: number) =>
    issues.find((issue) => issue.number === n)?.labels.map((label) => label.name) ?? [];
  return (
    <IssuesSelectionBar
      projectId={projectId}
      factory={factory}
      selected={selection.selected}
      sendable={selection.sendable}
      labelsOf={labelsOf}
      onSent={selection.leave}
      options={options}
      onUpdated={onUpdated}
      onDeleted={onDeleted}
    />
  );
}

/**
 * The search line at the top, laid out like the Changes tab's. Typing
 * filters the loaded issues at once, by any part of a word; Enter asks GitHub
 * for the words, so every issue of the repository is searched (there a part of
 * a word is found in titles only; the body and comments match whole words).
 */
function IssuesSearchRow({
  text,
  onTextChange,
  submitted,
  onSubmit,
  caseSensitive,
  onCaseSensitiveChange,
  shown,
  loaded,
  leading,
  trailing,
}: {
  text: string;
  onTextChange: (next: string) => void;
  /** The words GitHub was asked for (the `search` filter). */
  submitted: string;
  onSubmit: (search: string) => void;
  /** Aa: the loaded issues match the typed words' case (GitHub's own search ignores it). */
  caseSensitive: boolean;
  onCaseSensitiveChange: (value: boolean) => void;
  shown: number;
  loaded: number;
  /** Refresh, at the left edge before the search. */
  leading: ReactNode;
  /** "Open on GitHub", at the right edge after the search. */
  trailing: ReactNode;
}) {
  const { t } = useTranslation();
  const clear = () => {
    onTextChange('');
    if (submitted) onSubmit('');
  };
  return (
    <TabSearchRow
      leading={leading}
      trailing={trailing}
      query={text}
      onQueryChange={onTextChange}
      caseSensitive={caseSensitive}
      onCaseSensitiveChange={onCaseSensitiveChange}
      placeholder={t('review.issues.searchPlaceholder', 'Search issues…')}
      totalMatches={shown}
      resultLabel={tabCountLabel(shown, loaded, (count) =>
        t('review.toolbarCount.issues', { count }),
      )}
      onClose={text || submitted ? clear : undefined}
      onInputKeyDown={(e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        onSubmit(text.trim());
      }}
      testIdPrefix="issues-search"
    />
  );
}

/** "Open on GitHub", at the right edge of the search line. */
function IssuesGitHubLink({ repoInfo }: { repoInfo: { owner: string; repo: string } | null }) {
  const { t } = useTranslation();
  if (!repoInfo) return null;
  return (
    <TabToolbarExternalLink
      href={`https://github.com/${repoInfo.owner}/${repoInfo.repo}/issues`}
      label={t('review.issues.openOnGithub', 'Open issues on GitHub')}
      data-testid="issues-open-github"
    />
  );
}

/** The empty list's title: no issue matches the filters, or there are none in this state. */
function emptyIssuesTitle(t: TFunction, filtered: boolean, state: IssueState): string {
  if (filtered) return t('review.issues.noMatchingIssues', 'No issues match these filters');
  if (state === 'all') return t('issues.noIssues', 'No issues found');
  return state === 'open'
    ? t('review.issues.noOpenIssues', 'No open issues')
    : t('review.issues.noClosedIssues', 'No closed issues');
}

/** No issue to list; typed words not yet sent to GitHub get a hint that Enter searches them. */
interface IssuesEmptyProps {
  /** A filter is set: the empty state says no issue matches, not that there are none. */
  filtered: boolean;
  state: IssueState;
  /** Typed search words not yet sent to GitHub: the empty state says Enter searches them. */
  typedSearch: string;
}

function IssuesEmpty({ filtered, state, typedSearch }: IssuesEmptyProps) {
  const { t } = useTranslation();
  const hint = t('review.issues.searchEnterHint', 'Press Enter to search every issue on GitHub');
  return (
    <EmptyState
      icon={CircleDot}
      title={emptyIssuesTitle(t, filtered, state)}
      description={typedSearch ? hint : undefined}
    />
  );
}

function IssuesError({ error }: { error: string }) {
  const { t } = useTranslation();
  return (
    <div className="text-muted-foreground flex flex-1 flex-col items-center justify-center px-4 py-12 text-center text-sm">
      <p>{t('issues.error', 'Failed to load issues')}</p>
      <p className="mt-1 text-xs">{error}</p>
    </div>
  );
}

function IssuesBody({
  issues,
  loading,
  error,
  empty,
  rows,
}: {
  issues: EnrichedGitHubIssue[];
  loading: boolean;
  error: string | null;
  /** What the empty list says. */
  empty: IssuesEmptyProps;
  rows: IssueRowsProps;
}) {
  const { t } = useTranslation();

  if (loading && issues.length === 0) {
    return (
      <LoadingState
        fill
        testId="issues-loading"
        label={t('review.issues.loading', 'Loading issues…')}
      />
    );
  }
  if (error) return <IssuesError error={error} />;
  if (issues.length === 0) return <IssuesEmpty {...empty} />;
  return <IssuesList {...rows} issues={issues} loading={loading} />;
}

/** The most issues one selection takes: what one send or one delete accepts. */
const MAX_SELECTED = Math.min(MAX_ISSUES_PER_SEND, MAX_ISSUES_PER_DELETE);

interface IssueSelection {
  /** The selected issues that can still be selected. */
  selected: number[];
  /** The selected issues that can go to the factory. */
  sendable: number[];
  /** The listed issues a checkbox could select now. */
  selectable: number[];
  toggle: (issueNumber: number) => void;
  /** Select every selectable issue (up to MAX_SELECTED), or none if all are selected. */
  toggleAll: () => void;
  /** Drop these issues from the selection (sent or deleted). */
  leave: (gone: number[]) => void;
}

/**
 * The selection that is sent to the factory (change factory-manual-queue) or
 * deleted. It starts empty again when the project, the state or a filter changes.
 */
function useIssueSelection(
  issues: EnrichedGitHubIssue[],
  factory: IssueFactory,
  resetKeys: readonly unknown[],
): IssueSelection {
  const [selected, setSelected] = useResettableState<number[]>([], resetKeys);
  // One send or delete takes at most MAX_SELECTED issues: past that, a checkbox adds nothing.
  const toggle = useCallback(
    (n: number) => setSelected((current) => toggleCapped(current, n, MAX_SELECTED)),
    [setSelected],
  );
  const selectable = issues.flatMap((issue) =>
    canSelectIssue(factory, issue) ? [issue.number] : [],
  );
  // A selected issue that can no longer be selected (it entered the factory,
  // or left the list) leaves the selection for good, so it does not come back
  // if its run is cancelled.
  const kept = selected.filter((n) => selectable.includes(n));
  if (kept.length !== selected.length) setSelected(kept);
  const sendable = kept.filter((n) => {
    const issue = issues.find((i) => i.number === n);
    return issue ? canSendIssue(factory, issue) : false;
  });
  const allSelected = selectAllState(kept.length, selectable.length, MAX_SELECTED) === 'checked';
  return {
    selected: kept,
    sendable,
    selectable,
    toggle,
    toggleAll: () => setSelected(allSelected ? [] : selectable.slice(0, MAX_SELECTED)),
    leave: (gone) => setSelected((current) => current.filter((n) => !gone.includes(n))),
  };
}

/** The issues, plus their state in the caller's factory and their selection checkbox. */
/** What every issue row needs, besides the issue: passed through `IssuesBody` as one object. */
interface IssueRowsProps {
  projectId: string;
  /** The search words, marked in each title. */
  highlight: string;
  /** Mark only exact-case matches (the search bar's Aa toggle). */
  highlightCaseSensitive: boolean;
  factory: IssueFactory;
  selected: number[];
  onToggle: (issueNumber: number) => void;
  /** Labels currently filtered on, so a row's active label chips show pressed. */
  activeLabels: readonly string[];
  /** Toggle a label in the Labels filter when its chip on a row is clicked. */
  onToggleLabel: (name: string) => void;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onOpenIssue: (issue: EnrichedGitHubIssue) => void;
  /** Start a thread from an issue; absent until the repository is known. */
  onCreateThread?: (issue: EnrichedGitHubIssue) => void;
  /** Ask to delete an issue on GitHub. */
  onDeleteIssue: (issueNumber: number) => void;
}

function IssuesList({
  projectId,
  highlight,
  highlightCaseSensitive,
  factory,
  selected,
  onToggle,
  issues,
  loading,
  activeLabels,
  onToggleLabel,
  hasMore,
  loadingMore,
  onLoadMore,
  onOpenIssue,
  onCreateThread,
  onDeleteIssue,
}: IssueRowsProps & { issues: EnrichedGitHubIssue[]; loading: boolean }) {
  const now = useMinuteTick();

  return (
    <>
      {factory.unavailable && <IssuesFactoryUnavailable projectId={projectId} />}
      <ScrollArea className="min-h-0 flex-1">
        <div className="divide-sidebar-border divide-y">
          {issues.map((issue) => (
            <IssueRow
              key={issue.number}
              projectId={projectId}
              highlight={highlight}
              highlightCaseSensitive={highlightCaseSensitive}
              issue={issue}
              now={now}
              factory={factory}
              selected={selected.includes(issue.number)}
              onToggle={onToggle}
              onOpen={onOpenIssue}
              onCreateThread={onCreateThread}
              onDelete={onDeleteIssue}
              activeLabels={activeLabels}
              onToggleLabel={onToggleLabel}
            />
          ))}
        </div>

        <LoadMoreSentinel
          hasMore={hasMore}
          loading={loading}
          loadingMore={loadingMore}
          itemCount={issues.length}
          onLoadMore={onLoadMore}
          testId="issues-load-more"
        />
      </ScrollArea>
    </>
  );
}

function IssueRow({
  projectId,
  highlight,
  highlightCaseSensitive,
  issue,
  now,
  factory,
  selected,
  onToggle,
  onOpen,
  onCreateThread,
  onDelete,
  activeLabels,
  onToggleLabel,
}: {
  projectId: string;
  highlight: string;
  highlightCaseSensitive: boolean;
  issue: EnrichedGitHubIssue;
  now: number;
  factory: IssueFactory;
  selected: boolean;
  onToggle: (issueNumber: number) => void;
  onOpen: (issue: EnrichedGitHubIssue) => void;
  onCreateThread?: (issue: EnrichedGitHubIssue) => void;
  onDelete: (issueNumber: number) => void;
  activeLabels: readonly string[];
  onToggleLabel: (name: string) => void;
}) {
  const { t } = useTranslation();
  const titleRanges = useMemo(
    () => issueTitleHighlights(issue.title, highlight, highlightCaseSensitive),
    [issue.title, highlight, highlightCaseSensitive],
  );
  return (
    <div
      // Multi-line row: the state icon stays by the title's first line.
      // oxlint-disable-next-line shadcn/require-static-classes -- listRowClassName is a static constant from list-row-styles
      className={cn(listRowClassName, 'items-start py-2.5')}
      data-testid={`issue-item-${issue.number}`}
    >
      {canSelectIssue(factory, issue) ? (
        <IssueSelectToggle
          issueNumber={issue.number}
          icon={<IssueStateIcon issue={issue} className="icon-sm" />}
          checked={selected}
          onToggle={onToggle}
        />
      ) : (
        <IssueStateIcon issue={issue} className="icon-sm mt-[3px] shrink-0" />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {/* The number as the issue chip (its arrow opens GitHub), then the title… */}
        {/* Two columns, as a pull request row: a <button> is never broken across
            lines, so as inline text a long title dropped whole under its number. */}
        <div className="flex min-w-0 items-start gap-1.5 leading-5">
          <span className="mt-0.5 inline-flex shrink-0 whitespace-nowrap">
            <IssueChip
              projectId={projectId}
              number={issue.number}
              closed={issue.state === 'closed'}
              githubUrl={issue.html_url}
              showStateIcon={false}
              data-testid={`issue-number-${issue.number}`}
            />
          </span>
          <button
            type="button"
            onClick={() => onOpen(issue)}
            className={cn(
              listRowTitleClassName,
              'hover:text-primary min-w-0 flex-1 cursor-pointer text-left text-sm font-normal break-words transition-colors',
            )}
            data-testid={`issue-title-${issue.number}`}
          >
            <HighlightText text={issue.title} ranges={titleRanges} />
          </button>
        </div>
        {/* …then who opened it (the author chip) and when, and its labels right after. */}
        <div
          className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs"
          data-testid={`issue-meta-${issue.number}`}
        >
          <span className="flex min-w-0 items-center gap-1">
            {issue.user ? (
              <Trans
                i18nKey="issues.openedBy"
                defaults="<author/> opened {{time}} ago"
                values={{ time: timeAgo(issue.created_at, now) }}
                components={{
                  author: (
                    <AuthorBadge
                      name={issue.user.login}
                      avatarUrl={issue.user.avatar_url}
                      githubLogin={issue.user.login}
                      className="shrink-0"
                      data-testid={`issue-author-${issue.number}`}
                    />
                  ),
                }}
              />
            ) : (
              t('issues.opened', 'opened {{time}} ago', {
                time: timeAgo(issue.created_at, now),
              })
            )}
          </span>
          <IssueBlockedBadge issue={issue} />
          <SubIssuesBadge issue={issue} />
          {issue.labels.length > 0 && (
            <span
              className="flex flex-wrap items-center gap-1"
              data-testid={`issue-tags-${issue.number}`}
            >
              <IssueLabelBadges
                issue={issue}
                plain
                activeLabels={activeLabels}
                onLabelClick={onToggleLabel}
              />
            </span>
          )}
        </div>
        {/* funny's own: the linked branch and pull request. */}
        <div
          className="mt-1 flex flex-wrap items-center gap-1.5 empty:hidden"
          data-testid={`issue-links-${issue.number}`}
        >
          <IssueLinkBadges issue={issue} projectId={projectId} />
        </div>
      </div>
      <IssueAssignees issue={issue} />
      <IssueRowMenu
        issueNumber={issue.number}
        // Also for an issue with a branch: a finished run or a triage leaves one behind.
        onCreateThread={
          onCreateThread && factory.canSteer ? () => onCreateThread(issue) : undefined
        }
        onDelete={canSelectIssue(factory, issue) ? () => onDelete(issue.number) : undefined}
      />
    </div>
  );
}
