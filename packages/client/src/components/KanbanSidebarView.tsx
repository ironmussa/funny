import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';

import { AddThreadButton } from '@/components/kanban/AddThreadButton';
import { useKanbanFilters } from '@/components/kanban/use-kanban-filters';
import { KanbanView, type KanbanViewHandle } from '@/components/KanbanView';
import { NewProjectButton } from '@/components/project-scope/NewProjectButton';
import { ProjectScopeButton } from '@/components/project-scope/ProjectScopeButton';
import { buttonVariants } from '@/components/ui/button';
import { useProjects } from '@/data/projects/hooks';
import { useLoadedThreadsIn } from '@/data/threads/hooks';
import { useProjectScope } from '@/hooks/use-project-scope';
import { useThreadStore } from '@/stores/thread-store';

/**
 * The kanban board, over the whole window (`/kanban` for every project,
 * `/kanban?projects=<id>` for some) or in the left sidebar beside a thread
 * opened from it (`?left=kanban`), where it shows the project picked in the
 * sidebar. `?highlight=<threadId>` marks one card.
 */
export function KanbanSidebarView() {
  const { t } = useTranslation();
  const projects = useProjects();
  const { projectIds: scopeProjectIds, setProjectId } = useProjectScope();
  // An unknown project (deleted, or not the caller's) is left out; none left shows every project.
  const projectIds = useMemo(
    () => scopeProjectIds.filter((id) => projects.some((p) => p.id === id)),
    [scopeProjectIds, projects],
  );
  // The one picked project, for what the board offers per project; null with none or several.
  const projectId = projectIds.length === 1 ? projectIds[0]! : null;
  const threads = useLoadedThreadsIn(projectIds);
  const [searchParams] = useSearchParams();
  const highlightThreadId = searchParams.get('highlight') ?? undefined;
  const boardRef = useRef<KanbanViewHandle>(null);
  // A new thread from the header goes to one of the projects the board shows.
  const newThreadProjects = useMemo(
    () => (projectIds.length > 0 ? projects.filter((p) => projectIds.includes(p.id)) : projects),
    [projectIds, projects],
  );
  const { filtered, toolbar, search, caseSensitive, contentMatches } = useKanbanFilters({
    threads,
    projects,
    projectId,
    setProjectId,
  });

  // The "Archived" column needs archived threads loaded; other loads skip them.
  useEffect(() => {
    for (const project of projects) {
      if (projectIds.length > 0 && !projectIds.includes(project.id)) continue;
      useThreadStore.getState().loadThreadsForProject(project.id, true);
    }
  }, [projects, projectIds]);

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col" data-testid="kanban-sidebar-view">
      <div
        className="border-border flex h-12 shrink-0 items-center gap-0.5 border-b px-4"
        data-testid="kanban-header"
      >
        <h2 className="mr-auto text-sm font-medium">{t('sidebar.kanbanView', 'Kanban')}</h2>
        {newThreadProjects.length > 0 && (
          <AddThreadButton
            testId="kanban-header-new-thread"
            className={buttonVariants({ variant: 'muted', size: 'icon-sm' })}
            projectId={newThreadProjects.length === 1 ? newThreadProjects[0]!.id : undefined}
            projects={newThreadProjects}
            onSelect={(id) => boardRef.current?.addThread(id)}
          />
        )}
        <NewProjectButton testId="kanban-header-new-project" />
        <div className="bg-border mx-1 h-4 w-px" />
        <ProjectScopeButton testId="kanban-header-project-filter" />
      </div>
      {toolbar}
      <div className="min-h-0 flex-1">
        <KanbanView
          ref={boardRef}
          threads={filtered}
          projectId={projectId ?? undefined}
          search={search}
          caseSensitive={caseSensitive}
          contentSnippets={contentMatches}
          highlightThreadId={highlightThreadId}
        />
      </div>
    </div>
  );
}
