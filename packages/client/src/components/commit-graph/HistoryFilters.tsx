import { ArrowUpDown, GitBranch, User, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { BranchFocusPicker } from '@/components/commit-graph/BranchFocusPicker';
import { FilterMenu, type MultiSelectOption } from '@/components/ui/filter-menu';
import type { GraphBranchScope, GraphFocusQuery } from '@/lib/api/git';
import type { CommitSyncFilter } from '@/lib/git-history-search';

/** The scope the graph opens with: merged branches hidden. */
export const DEFAULT_GRAPH_BRANCH_SCOPE: GraphBranchScope = 'unmerged';

const SCOPES: readonly GraphBranchScope[] = ['unmerged', 'all', 'current'];
const SYNC_FILTERS: readonly CommitSyncFilter[] = ['all', 'pull', 'push'];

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
        branchScope !== DEFAULT_GRAPH_BRANCH_SCOPE) && (
        <button
          type="button"
          onClick={() => {
            onAuthorsChange([]);
            setStatus('all');
            onBranchScopeChange(DEFAULT_GRAPH_BRANCH_SCOPE);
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
