import type { EnrichedGitHubIssue } from '@funny/shared';
import { MAX_ISSUES_PER_SEND } from '@funny/shared/contracts/factory';
import { MAX_ISSUES_PER_DELETE } from '@funny/shared/contracts/github-issues';
import type { TFunction } from 'i18next';
import { CircleCheck, CircleDot } from 'lucide-react';
import { useCallback, useMemo, useState, type ComponentProps, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { AuthorBadge } from '@/components/AuthorBadge';
import { GitHubProjectGate } from '@/components/GitHubProjectGate';
import { IssueLabelBadges, IssueLinkBadges } from '@/components/IssueBadges';
import { IssueChip } from '@/components/IssueChip';
import { IssueDetailDialog } from '@/components/IssueDetailDialog';
import {
  canSelectIssue,
  canSendIssue,
  IssueFactoryStatus,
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
import { IssuesSelectionBar } from '@/components/issues/IssuesSelectionBar';
import { LoadMoreSentinel } from '@/components/LoadMoreSentinel';
import {
  TabToolbar,
  TabToolbarExternalLink,
  TabToolbarRefresh,
  TabToolbarSpacer,
} from '@/components/review-pane/TabToolbar';
import { ToolbarCount } from '@/components/review-pane/ToolbarCount';
import { EmptyState } from '@/components/ui/empty-state';
import { HighlightText } from '@/components/ui/highlight-text';
import { LoadingState } from '@/components/ui/loading-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { TriCheckbox } from '@/components/ui/tri-checkbox';
import { useIssueFilterOptions } from '@/data/issue-filters/hooks';
import { useGitHubProjectId } from '@/hooks/use-github-project-id';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { usePagedGitHubList, type FetchGitHubListPage } from '@/hooks/use-paged-github-list';
import { useResettableState } from '@/hooks/use-resettable-state';
import { api } from '@/lib/api';
import { buildIssueThreadPrompt } from '@/lib/build-issue-thread-prompt';
import { createClientLogger } from '@/lib/client-logger';
import { issueMatchesText, issueTitleHighlights } from '@/lib/issue-text-match';
import { listRowClassName, listRowTitleClassName } from '@/lib/list-row-styles';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/ui-store';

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
  const { filters, setFilters, toggleLabel } = useIssueFilters(projectId);
  // What is typed in the search box: filters the loaded issues until Enter sends it to GitHub.
  const [searchText, setSearchText] = useResettableState('', [projectId]);
  const filterOptions = useIssueFilterOptions(projectId, !!visible);
  const [selectedIssue, setSelectedIssue] = useState<EnrichedGitHubIssue | null>(null);
  const factory = useIssueFactory(projectId);

  const fetchPage = useMemo(
    () => issuesPageFetcher(projectId, state, filters),
    [projectId, state, filters],
  );

  const list = usePagedGitHubList({
    visible,
    fetchPage,
    errorFallback: t('issues.error', 'Failed to load issues'),
  });
  const { repoInfo } = list;
  // GitHub was already asked for these words: its answer is the list, matched in the body too.
  const localText = searchText.trim() === filters.search.trim() ? '' : searchText;
  const shownIssues = useMemo(() => shownIssueList(list.items, localText), [list.items, localText]);
  const selection = useIssueSelection(shownIssues, factory, [projectId, state, filters, localText]);

  const handleCreateThread = useIssueThreadCreator(projectId, repoInfo);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="issues-tab">
      <IssuesToolbar
        loading={list.loading}
        onRefresh={list.refresh}
        repoInfo={repoInfo}
        count={shownIssues.length}
        filters={
          <IssuesToolbarFilters
            projectId={projectId}
            factory={factory}
            selection={selection}
            labelsOf={(n) => issueLabelNames(list.items, n)}
            onDeleted={(deleted) => {
              selection.leave(deleted);
              if (deleted.length > 0) list.refresh();
            }}
            filterBar={{
              value: filters,
              onChange: setFilters,
              options: filterOptions.options,
              optionsLoading: filterOptions.loading,
              state,
              onStateChange: setState,
              searchText,
              onSearchTextChange: setSearchText,
            }}
          />
        }
      />
      <IssuesBody
        projectId={projectId}
        factory={factory}
        selected={selection.selected}
        onToggle={selection.toggle}
        issues={shownIssues}
        loading={list.loading}
        highlight={searchText.trim()}
        error={list.error}
        empty={{
          state,
          typedSearch: localText.trim(),
          filtered: hasActiveIssueFilters(filters) || localText.trim() !== '',
        }}
        labels={{ active: filters.labels, onToggle: toggleLabel }}
        hasMore={list.hasMore}
        onLoadMore={list.loadMore}
        onOpenIssue={setSelectedIssue}
      />
      {selectedIssue && (
        <IssueDetailDialog
          open
          onOpenChange={(open) => {
            if (!open) setSelectedIssue(null);
          }}
          projectId={projectId}
          issue={selectedIssue}
          onCreateThread={handleCreateThread}
        />
      )}
    </div>
  );
}

/**
 * The issue filters, which belong to the project: switching projects starts
 * without any. Clicking a label chip on a row toggles that label in the Labels
 * filter, the same value the filter bar's multi-select sets.
 */
function useIssueFilters(projectId: string) {
  const [filters, setFilters] = useResettableState<IssueFilterState>(EMPTY_ISSUE_FILTERS, [
    projectId,
  ]);
  const toggleLabel = useCallback(
    (name: string) =>
      setFilters((current) => ({
        ...current,
        labels: current.labels.includes(name)
          ? current.labels.filter((l) => l !== name)
          : [...current.labels, name],
      })),
    [setFilters],
  );
  return { filters, setFilters, toggleLabel };
}

/** Starts a new thread from an issue; undefined until the repository is known. */
function useIssueThreadCreator(
  projectId: string,
  repoInfo: { owner: string; repo: string } | null,
): ((issue: EnrichedGitHubIssue) => void) | undefined {
  const startNewThreadFromIssue = useUIStore((s) => s.startNewThreadFromIssue);
  return useMemo(() => {
    if (!repoInfo) return undefined;
    return (issue: EnrichedGitHubIssue) =>
      startNewThreadFromIssue(projectId, {
        prompt: buildIssueThreadPrompt(issue, repoInfo),
        branchName: issue.suggestedBranchName,
        title: issue.title,
      });
  }, [projectId, repoInfo, startNewThreadFromIssue]);
}

/** How one page of the project's issues is fetched for this state and these filters. */
function issuesPageFetcher(
  projectId: string,
  state: IssueState,
  filters: IssueFilterState,
): FetchGitHubListPage<EnrichedGitHubIssue> {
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
}

/**
 * The loaded issues to show: each once (a search's first page carries the
 * issues found by title, which a later page of GitHub's own results can bring
 * again), and only the ones matching the typed words not yet sent to GitHub.
 */
function shownIssueList(items: EnrichedGitHubIssue[], localText: string): EnrichedGitHubIssue[] {
  const seen = new Set<number>();
  return items.filter((issue) => {
    if (seen.has(issue.number)) return false;
    seen.add(issue.number);
    return !localText || issueMatchesText(issue, localText);
  });
}

function issueLabelNames(items: EnrichedGitHubIssue[], issueNumber: number): string[] {
  const issue = items.find((item) => item.number === issueNumber);
  return issue ? issue.labels.map((label) => label.name) : [];
}

/** First on the toolbar: the filters, or the selection's actions while issues are selected. */
function IssuesToolbarFilters({
  projectId,
  factory,
  selection,
  labelsOf,
  onDeleted,
  filterBar,
}: {
  projectId: string;
  factory: IssueFactory;
  selection: IssueSelection;
  labelsOf: (issueNumber: number) => string[];
  onDeleted: (deleted: number[]) => void;
  filterBar: Omit<ComponentProps<typeof IssueFilterBar>, 'leading'>;
}) {
  const selectAll = <IssuesSelectAll selection={selection} />;
  if (selection.selected.length === 0) return <IssueFilterBar {...filterBar} leading={selectAll} />;
  return (
    <IssuesSelectionBar
      projectId={projectId}
      factory={factory}
      selected={selection.selected}
      sendable={selection.sendable}
      labelsOf={labelsOf}
      onSent={selection.leave}
      onDeleted={onDeleted}
      onClear={selection.clear}
      leading={selectAll}
    />
  );
}

function IssuesToolbar({
  loading,
  onRefresh,
  repoInfo,
  count,
  filters,
}: {
  loading: boolean;
  onRefresh: () => void;
  repoInfo: { owner: string; repo: string } | null;
  count: number;
  /** First on the line: the filters, or the selection's actions while issues are selected. */
  filters?: ReactNode;
}) {
  const { t } = useTranslation();

  return (
    <TabToolbar data-testid="issues-toolbar">
      {filters}
      <TabToolbarRefresh loading={loading} onRefresh={onRefresh} data-testid="issues-refresh" />

      {repoInfo && (
        <TabToolbarExternalLink
          href={`https://github.com/${repoInfo.owner}/${repoInfo.repo}/issues`}
          label={t('review.issues.openOnGithub', 'Open issues on GitHub')}
          data-testid="issues-open-github"
        />
      )}

      <TabToolbarSpacer />
      <ToolbarCount label={t('review.toolbarCount.issues', { count })} testId="issues-count" />
    </TabToolbar>
  );
}

/** The empty list's title: no issue matches the filters, or there are none in this state. */
function emptyIssuesTitle(t: TFunction, filtered: boolean, state: IssueState): string {
  if (filtered) return t('review.issues.noMatchingIssues', 'No issues match these filters');
  return state === 'open'
    ? t('review.issues.noOpenIssues', 'No open issues')
    : t('review.issues.noClosedIssues', 'No closed issues');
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

function IssuesEmpty({
  filtered,
  state,
  typedSearch,
}: {
  /** A filter is set: the empty state says no issue matches, not that there are none. */
  filtered: boolean;
  state: IssueState;
  /** Typed search words not yet sent to GitHub: the empty state says Enter searches them. */
  typedSearch: string;
}) {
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

function IssuesBody({
  projectId,
  factory,
  selected,
  onToggle,
  issues,
  loading,
  error,
  empty,
  highlight,
  labels,
  hasMore,
  onLoadMore,
  onOpenIssue,
}: {
  projectId: string;
  factory: IssueFactory;
  selected: number[];
  onToggle: (issueNumber: number) => void;
  issues: EnrichedGitHubIssue[];
  loading: boolean;
  error: string | null;
  /** What the empty state says. */
  empty: ComponentProps<typeof IssuesEmpty>;
  /** The search words, marked in each title. */
  highlight: string;
  /**
   * The labels filtered on (a row's active label chips show pressed), and the
   * toggle of a label in the Labels filter when its chip on a row is clicked.
   */
  labels: { active: readonly string[]; onToggle: (name: string) => void };
  hasMore: boolean;
  onLoadMore: () => void;
  onOpenIssue: (issue: EnrichedGitHubIssue) => void;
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
  if (error) {
    return <IssuesError error={error} />;
  }
  if (issues.length === 0) {
    return <IssuesEmpty {...empty} />;
  }
  return (
    <IssuesList
      projectId={projectId}
      highlight={highlight}
      factory={factory}
      selected={selected}
      onToggle={onToggle}
      issues={issues}
      loading={loading}
      activeLabels={labels.active}
      onToggleLabel={labels.onToggle}
      hasMore={hasMore}
      onLoadMore={onLoadMore}
      onOpenIssue={onOpenIssue}
    />
  );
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
  clear: () => void;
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
    (n: number) =>
      setSelected((current) => {
        if (current.includes(n)) return current.filter((x) => x !== n);
        return current.length < MAX_SELECTED ? [...current, n] : current;
      }),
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
  const allSelected = kept.length > 0 && kept.length >= Math.min(selectable.length, MAX_SELECTED);
  return {
    selected: kept,
    sendable,
    selectable,
    toggle,
    toggleAll: () => setSelected(allSelected ? [] : selectable.slice(0, MAX_SELECTED)),
    leave: (gone) => setSelected((current) => current.filter((n) => !gone.includes(n))),
    clear: () => setSelected([]),
  };
}

/**
 * The checkbox before the filters (or the selection's actions) that selects
 * every issue of the list a checkbox could select, in the rows' checkbox column.
 */
function IssuesSelectAll({ selection }: { selection: IssueSelection }) {
  const { t } = useTranslation();
  if (selection.selectable.length === 0) return null;
  const count = selection.selected.length;
  const state =
    count === 0
      ? 'unchecked'
      : count >= Math.min(selection.selectable.length, MAX_SELECTED)
        ? 'checked'
        : 'indeterminate';
  return (
    <span className="icon-sm ml-1 grid shrink-0 place-items-center">
      <TriCheckbox
        state={state}
        onToggle={selection.toggleAll}
        aria-label={t('issues.selectAll', 'Select all issues')}
        data-testid="issues-select-all"
      />
    </span>
  );
}

/** The issues, plus their state in the caller's factory and their selection checkbox. */
function IssuesList({
  projectId,
  highlight,
  factory,
  selected,
  onToggle,
  issues,
  loading,
  activeLabels,
  onToggleLabel,
  hasMore,
  onLoadMore,
  onOpenIssue,
}: {
  projectId: string;
  highlight: string;
  factory: IssueFactory;
  selected: number[];
  onToggle: (issueNumber: number) => void;
  issues: EnrichedGitHubIssue[];
  loading: boolean;
  activeLabels: readonly string[];
  onToggleLabel: (name: string) => void;
  hasMore: boolean;
  onLoadMore: () => void;
  onOpenIssue: (issue: EnrichedGitHubIssue) => void;
}) {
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
              issue={issue}
              now={now}
              factory={factory}
              selected={selected.includes(issue.number)}
              onToggle={onToggle}
              onOpen={onOpenIssue}
              activeLabels={activeLabels}
              onToggleLabel={onToggleLabel}
            />
          ))}
        </div>

        <LoadMoreSentinel
          hasMore={hasMore}
          loading={loading}
          itemCount={issues.length}
          onLoadMore={onLoadMore}
          testId="issues-load-more"
        />
      </ScrollArea>
    </>
  );
}

/** Open (green dot) or closed (purple check). */
function IssueStateIcon({ state, className }: { state: string; className?: string }) {
  return state === 'open' ? (
    <CircleDot className={cn(className, 'text-status-success')} />
  ) : (
    <CircleCheck className={cn(className, 'text-status-violet')} />
  );
}

function IssueRow({
  projectId,
  highlight,
  issue,
  now,
  factory,
  selected,
  onToggle,
  onOpen,
  activeLabels,
  onToggleLabel,
}: {
  projectId: string;
  highlight: string;
  issue: EnrichedGitHubIssue;
  now: number;
  factory: IssueFactory;
  selected: boolean;
  onToggle: (issueNumber: number) => void;
  onOpen: (issue: EnrichedGitHubIssue) => void;
  activeLabels: readonly string[];
  onToggleLabel: (name: string) => void;
}) {
  const { t } = useTranslation();
  const factoryRun = factory.active ? factory.latestRun.get(issue.number) : undefined;
  const titleRanges = useMemo(
    () => issueTitleHighlights(issue.title, highlight),
    [issue.title, highlight],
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
          icon={<IssueStateIcon state={issue.state} className="icon-sm" />}
          checked={selected}
          onToggle={onToggle}
        />
      ) : (
        <IssueStateIcon state={issue.state} className="icon-sm mt-[3px] shrink-0" />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {/* The title on its own line… */}
        <p className="min-w-0 leading-5">
          <button
            type="button"
            onClick={() => onOpen(issue)}
            className={cn(
              listRowTitleClassName,
              'hover:text-primary inline cursor-pointer text-left break-words transition-colors',
            )}
            data-testid={`issue-title-${issue.number}`}
          >
            <HighlightText text={issue.title} ranges={titleRanges} />
          </button>
        </p>
        {/* …then the number (the thread list's chip), who opened it and when, and its labels right after. */}
        <div
          className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs"
          data-testid={`issue-meta-${issue.number}`}
        >
          <IssueChip
            projectId={projectId}
            number={issue.number}
            closed={issue.state !== 'open'}
            githubUrl={issue.html_url}
            showStateIcon={false}
            data-testid={`issue-number-${issue.number}`}
          />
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
        {/* funny's own: the linked branch and pull request… */}
        <div
          className="mt-1 flex flex-wrap items-center gap-1.5 empty:hidden"
          data-testid={`issue-links-${issue.number}`}
        >
          <IssueLinkBadges issue={issue} projectId={projectId} />
        </div>
        {/* …and the issue's state in the factory. */}
        {factoryRun && (
          <div
            className="mt-1 flex items-center gap-1.5"
            data-testid={`issue-factory-line-${issue.number}`}
          >
            <IssueFactoryStatus
              projectId={projectId}
              run={factoryRun}
              position={factory.queuePosition.get(issue.number)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
