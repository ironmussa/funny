import type { Project } from '@funny/shared';
import { type RefObject, useEffect, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';

import { AddThreadButton } from '@/components/kanban/AddThreadButton';
import { useKanbanColumnPages } from '@/components/kanban/use-column-pages';
import { useKanbanFilters } from '@/components/kanban/use-kanban-filters';
import { KanbanView, type KanbanViewHandle } from '@/components/KanbanView';
import { NewProjectButton } from '@/components/project-scope/NewProjectButton';
import { ProjectScopeButton } from '@/components/project-scope/ProjectScopeButton';
import { buttonVariants } from '@/components/ui/button';
import { ThreadSearchButton, ViewHeaderBar } from '@/components/view-header/ViewToolbars';
import { useProjects } from '@/data/projects/hooks';
import { useBoardThreads } from '@/data/threads/hooks';
import { useProjectScope } from '@/hooks/use-project-scope';
import { useThreadStore } from '@/stores/thread-store';

/**
 * The kanban board, over the whole window (`/kanban` for every project,
 * `/kanban?projects=<id>` for some) or in the left sidebar beside a thread
 * opened from it (`?left=kanban`), where it shows the project picked in the
 * sidebar. `?highlight=<threadId>` marks one card.
 */
export function KanbanSidebarView() {
  const projects = useProjects();
  const { projectIds, projectId, newThreadProjects, setProjectId } = useBoardProjects(projects);
  const columnProjectIds = useMemo(() => newThreadProjects.map((p) => p.id), [newThreadProjects]);
  const threads = useBoardThreads(projectIds, columnProjectIds);
  const [searchParams] = useSearchParams();
  const highlightThreadId = searchParams.get('highlight') ?? undefined;
  const boardRef = useRef<KanbanViewHandle>(null);
  const { filtered, toolbar, search, caseSensitive, contentMatches } = useKanbanFilters({
    threads,
    projects,
    projectId,
    setProjectId,
  });

  const pages = useKanbanColumnPages(columnProjectIds, search.trim() !== '');

  useArchivedThreadsLoaded(projects, projectIds);

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col" data-testid="kanban-sidebar-view">
      <ViewHeaderBar
        testId="kanban-header"
        create={
          <>
            <NewProjectButton testId="kanban-header-new-project" />
            <HeaderNewThread projects={newThreadProjects} boardRef={boardRef} />
          </>
        }
        view={
          <>
            <ThreadSearchButton testId="kanban-header-search" />
            <ProjectScopeButton testId="kanban-header-project-filter" />
          </>
        }
      />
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
          pages={pages}
        />
      </div>
    </div>
  );
}

/** The projects the board shows, from the project scope, and the ones a new thread may go to. */
function useBoardProjects(projects: Project[]) {
  const { projectIds: scopeProjectIds, setProjectId } = useProjectScope();
  // An unknown project (deleted, or not the caller's) is left out; none left shows every project.
  const projectIds = useMemo(
    () => scopeProjectIds.filter((id) => projects.some((p) => p.id === id)),
    [scopeProjectIds, projects],
  );
  // A new thread from the header goes to one of the projects the board shows.
  const newThreadProjects = useMemo(
    () => (projectIds.length > 0 ? projects.filter((p) => projectIds.includes(p.id)) : projects),
    [projectIds, projects],
  );
  // The one picked project, for what the board offers per project; null with none or several.
  const projectId = projectIds.length === 1 ? projectIds[0]! : null;
  return { projectIds, projectId, newThreadProjects, setProjectId };
}

/** The "Archived" column needs archived threads loaded; other loads skip them. */
function useArchivedThreadsLoaded(projects: Project[], projectIds: string[]) {
  useEffect(() => {
    for (const project of projects) {
      if (projectIds.length > 0 && !projectIds.includes(project.id)) continue;
      useThreadStore.getState().loadThreadsForProject(project.id, true);
    }
  }, [projects, projectIds]);
}

/** The header's new thread button, for the projects the board shows; none with no project. */
function HeaderNewThread({
  projects,
  boardRef,
}: {
  projects: Project[];
  boardRef: RefObject<KanbanViewHandle | null>;
}) {
  if (projects.length === 0) return null;
  return (
    <AddThreadButton
      testId="kanban-header-new-thread"
      className={buttonVariants({ variant: 'muted', size: 'icon-sm' })}
      projectId={projects.length === 1 ? projects[0]!.id : undefined}
      projects={projects}
      onSelect={(id) => boardRef.current?.addThread(id)}
    />
  );
}
