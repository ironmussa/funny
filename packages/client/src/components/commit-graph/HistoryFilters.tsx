import type { TFunction } from 'i18next';
import { ArrowUpDown, Cloud, GitBranch, Server, User, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { BranchFocusPicker } from '@/components/commit-graph/BranchFocusPicker';
import type { GraphRefControls } from '@/components/commit-graph/use-commit-graph-log';
import {
  FilterMenu,
  type FilterSection,
  type MultiSelectOption,
} from '@/components/ui/filter-menu';
import {
  DEFAULT_GRAPH_REF_FILTER,
  type GraphBranchScope,
  type GraphFocusQuery,
  type GraphRefFilter,
} from '@/lib/api/git';
import type { CommitSyncFilter } from '@/lib/git-history-search';

/** The scope the graph opens with: merged branches hidden. */
export const DEFAULT_GRAPH_BRANCH_SCOPE: GraphBranchScope = 'unmerged';

const SCOPES: readonly GraphBranchScope[] = ['unmerged', 'all', 'current'];
const SYNC_FILTERS: readonly CommitSyncFilter[] = ['all', 'pull', 'push'];
const REF_SIDES: readonly GraphRefFilter['side'][] = ['both', 'local', 'remote'];

/** Whether the ref filter is not the default (every ref). */
function isRefFilterSet(filter: GraphRefFilter): boolean {
  return filter.side !== 'both' || filter.remotes.length > 0;
}

export function HistoryFilters({
  branchScope,
  onBranchScopeChange,
  syncFilter,
  onToggleSyncFilter,
  authors,
  authorOptions,
  onAuthorsChange,
  onAuthorOpenChange,
  authorsLoading,
  projectId,
  focus = null,
  onFocusChange,
  refs,
}: {
  branchScope: GraphBranchScope;
  onBranchScopeChange: (scope: GraphBranchScope) => void;
  syncFilter: CommitSyncFilter;
  onToggleSyncFilter: (filter: Exclude<CommitSyncFilter, 'all'>) => void;
  authors: string[];
  authorOptions: MultiSelectOption[];
  onAuthorsChange: (authors: string[]) => void;
  onAuthorOpenChange: (open: boolean) => void;
  /** True while the repository's authors are being loaded. */
  authorsLoading?: boolean;
  /** Project whose branches the focus picker lists; no picker without `onFocusChange`. */
  projectId?: string | null;
  /**
   * Which refs the graph walks (local / remote / both, and which remotes);
   * no Refs section without it. A focused branch replaces it, like the scope.
   */
  refs?: GraphRefControls;
  /** The focused branch, which replaces the branch scope while set. */
  focus?: GraphFocusQuery | null;
  onFocusChange?: (focus: GraphFocusQuery | null) => void;
}) {
  const { t } = useTranslation();
  const scopeLabels: Record<GraphBranchScope, string> = {
    unmerged: t('graph.unmergedBranches', 'Unmerged'),
    all: t('graph.allBranches', 'All'),
    current: t('graph.currentBranchScope', 'Current'),
  };
  const refFilter = refs?.filter ?? DEFAULT_GRAPH_REF_FILTER;
  const statusLabels = {
    all: t('graph.allCommits', 'All commits'),
    pull: t('graph.pendingPull', 'Pending pull'),
    push: t('graph.pendingPush', 'Pending push'),
  };
  const setStatus = (next: CommitSyncFilter) => {
    if (next === syncFilter) return;
    if (next !== 'all') onToggleSyncFilter(next);
    else if (syncFilter !== 'all') onToggleSyncFilter(syncFilter);
  };
  return (
    <div className="flex shrink-0 items-center gap-1.5" data-testid="history-filter-bar">
      {onFocusChange && (
        <BranchFocusPicker projectId={projectId} focus={focus} onFocusChange={onFocusChange} />
      )}
      <FilterMenu
        testId="graph-filters"
        sections={[
          {
            kind: 'single',
            testId: 'graph-toggle-all-branches',
            icon: <GitBranch className="icon-xs" />,
            label: t('graph.branches', 'Branches'),
            // A focused branch replaces the scope.
            disabled: !!focus,
            value: branchScope,
            defaultValue: DEFAULT_GRAPH_BRANCH_SCOPE,
            choices: SCOPES.map((scope) => ({
              value: scope,
              label: scopeLabels[scope],
              testId: `graph-branch-scope-${scope}`,
            })),
            onChange: (value) => {
              const scope = SCOPES.find((s) => s === value);
              if (scope) onBranchScopeChange(scope);
            },
          },
          ...refSections(refs, !!focus, t),
          {
            kind: 'single',
            testId: 'graph-filter-status',
            icon: <ArrowUpDown className="icon-xs" />,
            label: t('graph.syncStatus', 'Status'),
            value: syncFilter,
            defaultValue: 'all',
            choices: SYNC_FILTERS.map((status) => ({
              value: status,
              label: statusLabels[status],
              testId: `graph-filter-${status}`,
            })),
            onChange: (value) => {
              const status = SYNC_FILTERS.find((s) => s === value);
              if (status) setStatus(status);
            },
          },
          {
            kind: 'multi',
            testId: 'graph-filter-author',
            icon: <User className="icon-xs" />,
            label: t('graph.author', 'Author'),
            anyLabel: t('filters.anyone', 'Anyone'),
            options: authorOptions,
            selected: authors,
            onChange: onAuthorsChange,
            onOpenChange: onAuthorOpenChange,
            searchPlaceholder: t('graph.authorPlaceholder', 'Name or email'),
            emptyText: t('graph.noAuthors', 'No authors found'),
            footer: authorsLoading && (
              <div
                className="text-muted-foreground w-full border-t px-2 py-2 text-center text-xs"
                data-testid="graph-author-loading"
              >
                {t('graph.loadingAuthors', 'Loading authors…')}
              </div>
            ),
          },
        ]}
      />
      {(authors.length > 0 ||
        syncFilter !== 'all' ||
        focus !== null ||
        isRefFilterSet(refFilter) ||
        branchScope !== DEFAULT_GRAPH_BRANCH_SCOPE) && (
        <button
          type="button"
          onClick={() => {
            onAuthorsChange([]);
            setStatus('all');
            onBranchScopeChange(DEFAULT_GRAPH_BRANCH_SCOPE);
            refs?.change(DEFAULT_GRAPH_REF_FILTER);
            onFocusChange?.(null);
          }}
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs transition-colors"
          data-testid="graph-filter-clear"
        >
          <X className="icon-xs" />
          {t('review.pullRequests.filter.clear', 'Clear')}
        </button>
      )}
    </div>
  );
}

/**
 * The Refs section (local and remote, local, remote) and, with more than one
 * remote and remote-tracking branches in the walk, the Remotes section. None
 * without `refs`; a focused branch replaces them, like the branch scope.
 */
function refSections(
  refs: GraphRefControls | undefined,
  focused: boolean,
  t: TFunction,
): FilterSection[] {
  if (!refs) return [];
  const filter = refs.filter;
  const sideLabels: Record<GraphRefFilter['side'], string> = {
    both: t('graph.refsBoth', 'Local and remote'),
    local: t('graph.refsLocal', 'Local'),
    remote: t('graph.refsRemote', 'Remote'),
  };
  const sections: FilterSection[] = [
    {
      kind: 'single',
      testId: 'graph-filter-refs',
      icon: <Cloud className="icon-xs" />,
      label: t('graph.refs', 'Refs'),
      disabled: focused,
      value: filter.side,
      defaultValue: DEFAULT_GRAPH_REF_FILTER.side,
      choices: REF_SIDES.map((side) => ({
        value: side,
        label: sideLabels[side],
        testId: `graph-refs-${side}`,
      })),
      onChange: (value) => {
        const side = REF_SIDES.find((s) => s === value);
        if (side) refs.change({ ...filter, side });
      },
    },
  ];
  if (refs.remotes.length > 1 && filter.side !== 'local') {
    sections.push({
      kind: 'multi',
      testId: 'graph-filter-remotes',
      icon: <Server className="icon-xs" />,
      label: t('graph.remotes', 'Remotes'),
      anyLabel: t('filters.all', 'All'),
      options: refs.remotes.map((name) => ({ value: name, label: name })),
      selected: filter.remotes,
      onChange: (remotes) => refs.change({ ...filter, remotes }),
      searchPlaceholder: t('graph.searchRemotes', 'Search remotes'),
      emptyText: t('graph.noRemotes', 'No remotes'),
    });
  }
  return sections;
}
