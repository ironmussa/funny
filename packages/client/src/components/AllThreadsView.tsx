import { useEffect } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';

import { AllThreadsHeader } from '@/components/all-threads/AllThreadsHeader';
import { ThreadSearchPanel } from '@/components/all-threads/ThreadSearchPanel';
import { useAllThreadsBack } from '@/components/all-threads/use-all-threads-back';
import { useEscapeToLastThread } from '@/components/all-threads/use-escape-to-last-thread';
import { useThreadSearch } from '@/components/all-threads/use-thread-search';
import { parseRoute } from '@/hooks/route-parser';
import { useProjectScope } from '@/hooks/use-project-scope';
import { useUIStore } from '@/stores/ui-store';

export function AllThreadsView() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const allThreadsProjectId = useUIStore((s) => s.allThreadsProjectId);

  // View mode from the route: the list (`/list`), or the board.
  // When ?status= param is present, force list view
  const viewMode: 'list' | 'board' =
    !searchParams.get('status') && parseRoute(location.pathname).kanban ? 'board' : 'list';
  // The project filter is the project scope (`?projects=`): the one project picked, or none.
  const scope = useProjectScope();
  const model = useThreadSearch({ searchParams, setSearchParams, viewMode, scope });
  const { projectFilter, search } = model.filters;

  // Auto-focus search input on mount
  const { searchInputRef } = model;
  useEffect(() => {
    searchInputRef.current?.focus();
  }, [searchInputRef]);

  useEscapeToLastThread(search, navigate, projectFilter);
  const handleBack = useAllThreadsBack(navigate, projectFilter, searchParams);

  if (!allThreadsProjectId) return null;

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <AllThreadsHeader
        projectFilter={projectFilter}
        filteredProject={model.filteredProject}
        viewMode={viewMode}
        scratchOnlyFilter={model.scratchOnlyFilter}
        threadCount={model.allThreads.length}
        projectCount={model.projects.length}
        onBack={handleBack}
      />
      <ThreadSearchPanel
        model={model}
        highlightThreadId={searchParams.get('highlight') || undefined}
      />
    </div>
  );
}
