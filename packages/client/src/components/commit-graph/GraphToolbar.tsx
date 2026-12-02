import { type ReactNode, useState } from 'react';

import type { GraphEntry } from '@/components/commit-graph/graph-entry';
import { HistoryFilters } from '@/components/commit-graph/HistoryFilters';
import type { GraphFocusControls } from '@/components/commit-graph/use-commit-graph-log';
import { useGraphAuthors } from '@/components/commit-graph/use-graph-authors';
import { TabToolbar } from '@/components/review-pane/TabToolbar';
import type { GraphBranchScope } from '@/lib/api/git';
import type { CommitSyncFilter } from '@/lib/git-history-search';

/** Toolbar: refresh and the filters. The commit count is on the search line. */
export function GraphToolbar({
  branchScope,
  syncFilter,
  onToggleSyncFilter,
  authors,
  onAuthorsChange,
  entries,
  gitContextKey,
  onBranchScopeChange,
  projectId,
  focus,
  refresh,
}: {
  branchScope: GraphBranchScope;
  syncFilter: CommitSyncFilter;
  authors: string[];
  onAuthorsChange: (authors: string[]) => void;
  /** Loaded commits: their authors fill the picker until the repository's arrive. */
  entries: GraphEntry[];
  gitContextKey: string;
  onToggleSyncFilter: (filter: Exclude<CommitSyncFilter, 'all'>) => void;
  onBranchScopeChange: (scope: GraphBranchScope) => void;
  projectId: string | null | undefined;
  focus: GraphFocusControls;
  /** The refresh button, first on the toolbar. */
  refresh: ReactNode;
}) {
  const [authorsOpen, setAuthorsOpen] = useState(false);
  const { authorOptions, authorsLoading } = useGraphAuthors({
    open: authorsOpen,
    branchScope,
    focus: focus.query,
    gitContextKey,
    entries,
  });
  return (
    <TabToolbar data-testid="graph-toolbar">
      {refresh}
      <HistoryFilters
        branchScope={branchScope}
        onBranchScopeChange={onBranchScopeChange}
        syncFilter={syncFilter}
        onToggleSyncFilter={onToggleSyncFilter}
        authors={authors}
        authorOptions={authorOptions}
        onAuthorsChange={onAuthorsChange}
        onAuthorOpenChange={setAuthorsOpen}
        authorsLoading={authorsLoading}
        projectId={projectId}
        focus={focus.query}
        onFocusChange={focus.change}
      />
    </TabToolbar>
  );
}
