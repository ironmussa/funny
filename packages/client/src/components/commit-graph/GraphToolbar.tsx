import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { GraphEntry } from '@/components/commit-graph/graph-entry';
import { HistoryFilters } from '@/components/commit-graph/HistoryFilters';
import type { GraphFocusControls } from '@/components/commit-graph/use-commit-graph-log';
import { useGraphAuthors } from '@/components/commit-graph/use-graph-authors';
import {
  TabToolbar,
  TabToolbarRefresh,
  TabToolbarSpacer,
} from '@/components/review-pane/TabToolbar';
import { ToolbarCount } from '@/components/review-pane/ToolbarCount';
import type { GraphBranchScope } from '@/lib/api/git';
import type { CommitSyncFilter } from '@/lib/git-history-search';

/** Toolbar: the filters, refresh, and a commit counter at the right edge. */
export function GraphToolbar({
  logLoading,
  branchScope,
  commitCount,
  syncFilter,
  onToggleSyncFilter,
  authors,
  onAuthorsChange,
  entries,
  gitContextKey,
  onRefresh,
  onBranchScopeChange,
  projectId,
  focus,
}: {
  logLoading: boolean;
  branchScope: GraphBranchScope;
  commitCount: number;
  syncFilter: CommitSyncFilter;
  authors: string[];
  onAuthorsChange: (authors: string[]) => void;
  /** Loaded commits: their authors fill the picker until the repository's arrive. */
  entries: GraphEntry[];
  gitContextKey: string;
  onToggleSyncFilter: (filter: Exclude<CommitSyncFilter, 'all'>) => void;
  onRefresh: () => void;
  onBranchScopeChange: (scope: GraphBranchScope) => void;
  projectId: string | null | undefined;
  focus: GraphFocusControls;
}) {
  const { t } = useTranslation();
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
      <TabToolbarRefresh loading={logLoading} onRefresh={onRefresh} data-testid="graph-refresh" />
      <TabToolbarSpacer />
      <ToolbarCount
        label={t('graph.commitCount', {
          count: commitCount,
          defaultValue: `${commitCount} commits`,
        })}
        testId="graph-count"
      />
    </TabToolbar>
  );
}
