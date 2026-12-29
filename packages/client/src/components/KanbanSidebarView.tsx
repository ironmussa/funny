import type { Project } from '@funny/shared';
import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { useNewThreadActionRegistration } from '@/components/app-toolbar/new-thread-action';
import { useKanbanColumnPages } from '@/components/kanban/use-column-pages';
import { useKanbanFilters } from '@/components/kanban/use-kanban-filters';
import { KanbanView, type KanbanViewHandle } from '@/components/KanbanView';
import { ProjectPickerDialog } from '@/components/live-columns/ProjectPickerDialog';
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
      <BoardNewThread projects={newThreadProjects} boardRef={boardRef} />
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
  // A new thread from the app toolbar goes to one of the projects the board shows.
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

/**
 * What the app toolbar's new-thread button does on the board: a thread in its
 * backlog, for one of the projects the board shows. It asks which one when
 * there are several; the board shows no scratch thread, so none is offered.
 */
function BoardNewThread({
  projects,
  boardRef,
}: {
  projects: Project[];
  boardRef: RefObject<KanbanViewHandle | null>;
}) {
  const [picking, setPicking] = useState(false);
  const add = (id: string) => boardRef.current?.addThread(id);
  useNewThreadActionRegistration((projectId) => {
    if (projectId) add(projectId);
    else if (projects.length === 1) add(projects[0]!.id);
    else setPicking(true);
  });
  return (
    <ProjectPickerDialog
      open={picking}
      onOpenChange={setPicking}
      onSelect={add}
      projects={projects}
      allowScratch={false}
    />
  );
}
