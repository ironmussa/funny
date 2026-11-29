import { useCallback, useMemo, useRef, startTransition } from 'react';

import { Sidebar } from '@/components/ui/sidebar';
import { useProjects } from '@/data/projects/hooks';
import { useSidebarActions } from '@/hooks/use-sidebar-actions';
import { useSidebarDragDrop } from '@/hooks/use-sidebar-drag-drop';
import { useSidebarScrollSync } from '@/hooks/use-sidebar-scroll-sync';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { scopedViewPath } from '@/lib/project-scope';
import { useThreadById, useThreadsByProject } from '@/lib/thread-selectors';
import { buildPath } from '@/lib/url';
import { cn, scrollSidebarItemIntoView } from '@/lib/utils';
import { useProjectStore } from '@/stores/project-store';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';
import { useUIStore } from '@/stores/ui-store';

import { PreferencesPanelBody } from './PreferencesPanel';
import { SettingsPanelBody } from './SettingsPanel';
import { SidebarDialogs } from './sidebar/SidebarDialogs';
import { SidebarProjectsSection } from './sidebar/SidebarProjectsSection';
import { SidebarScratchSection } from './sidebar/SidebarScratchSection';
import { SidebarSharedSection } from './sidebar/SidebarSharedSection';
import { SidebarThreadsSection } from './sidebar/SidebarThreadsSection';
import { SidebarTopBar } from './sidebar/SidebarTopBar';

/**
 * The thread list: the navigator of the threads and grid views. Nothing
 * collapses it; Ctrl+B collapses the global sidebar instead (openspec
 * `composed-views`).
 */
export function AppSidebar({ singleProjectId }: { singleProjectId?: string | null } = {}) {
  return <AppSidebarBody singleProjectId={singleProjectId} />;
}

function AppSidebarBody({ singleProjectId }: { singleProjectId?: string | null }) {
  const navigate = useStableNavigate();
  // project-store
  const allProjects = useProjects();
  const pickedProjectIds = useSidebarProjectStore((s) => s.projectIds);
  const projects = useMemo(() => {
    const focused = singleProjectId ? [singleProjectId] : pickedProjectIds;
    return focused.length > 0 ? allProjects.filter((p) => focused.includes(p.id)) : allProjects;
  }, [allProjects, singleProjectId, pickedProjectIds]);
  const projectsInitialized = useProjectStore((s) => s.initialized);
  const storeSelectedProjectId = useProjectStore((s) => s.selectedProjectId);
  const expandedProjects = useProjectStore((s) => s.expandedProjects);
  const toggleProject = useProjectStore((s) => s.toggleProject);
  const reorderProjects = useProjectStore((s) => s.reorderProjects);
  // thread-store
  const threadsByProject = useThreadsByProject();
  // ui-store
  const settingsOpen = useUIStore((s) => s.settingsOpen);
  const generalSettingsOpen = useUIStore((s) => s.generalSettingsOpen);
  const settingsNavOpen = settingsOpen || generalSettingsOpen;
  const startNewThread = useUIStore((s) => s.startNewThread);
  const showGlobalSearch = useUIStore((s) => s.showGlobalSearch);
  const liveColumnsOpen = useUIStore((s) => s.liveColumnsOpen);
  const gridSelectedThreadId = useUIStore((s) => s.gridSelectedThreadId);
  const gridSelectedThread = useThreadById(liveColumnsOpen ? gridSelectedThreadId : null);
  const selectedProjectId = liveColumnsOpen
    ? gridSelectedThread?.projectId || null
    : storeSelectedProjectId;

  const actions = useSidebarActions();
  const {
    archiveConfirm,
    setArchiveConfirm,
    deleteThreadConfirm,
    setDeleteThreadConfirm,
    renameProjectState,
    setRenameProjectState,
    deleteProjectConfirm,
    setDeleteProjectConfirm,
    actionLoading,
    issuesProjectId,
    setIssuesProjectId,
    handleArchiveConfirm,
    handleDeleteThreadConfirm,
    handleRenameProjectConfirm,
    handleDeleteProjectConfirm,
    handleSelectThread,
    handleArchiveThread,
    handleArchiveThreadFromList,
    handleRenameThread,
    handlePinThread,
    handleDeleteThread,
    handleDeleteThreadFromList,
    handleRenameProject,
    handleDeleteProject,
    handleCloseProject,
    handleReopenProject,
    handleShowIssues,
  } = actions;

  const projectsScrollRef = useRef<HTMLDivElement>(null);
  const threadsScrollRef = useRef<HTMLDivElement>(null);

  useSidebarScrollSync({
    selectedProjectId,
    projectsScrollRef,
    settingsNavOpen,
  });
  useSidebarDragDrop({ projectsScrollRef, threadsScrollRef, projects, reorderProjects });

  const handleToggleProject = useCallback(
    (projectId: string) => {
      toggleProject(projectId);
    },
    [toggleProject],
  );

  const handleSelectProject = useCallback(
    (projectId: string) => {
      startTransition(() => {
        useProjectStore.getState().selectProject(projectId);
        useUIStore.getState().closeRightPanel();
        navigate(buildPath(`/projects/${projectId}`));
      });
      requestAnimationFrame(() => {
        const root = projectsScrollRef.current;
        const el = root?.querySelector(`[data-project-id="${projectId}"]`);
        if (root && el) scrollSidebarItemIntoView(root, el, 'nearest');
        const ta = document.querySelector<HTMLElement>('[data-testid="prompt-editor"]');
        ta?.focus();
      });
    },
    [navigate],
  );

  const handleNewThread = useCallback(
    (projectId: string) => {
      startTransition(() => {
        startNewThread(projectId);
        navigate(buildPath(`/projects/${projectId}`));
      });
    },
    [startNewThread, navigate],
  );

  const handleShowAllThreads = useCallback(
    (projectId: string) => {
      showGlobalSearch();
      navigate(buildPath(scopedViewPath('/list', projectId)));
    },
    [showGlobalSearch, navigate],
  );

  return (
    <div className="sidebar-focus-scope contents">
      <Sidebar collapsible="none" className="h-full w-full select-none">
        {/* Project settings nav — rendered alongside the projects tree so the
          tree stays mounted (avoiding a costly remount when returning). */}
        {settingsOpen && <SettingsPanelBody />}
        {generalSettingsOpen && <PreferencesPanelBody />}

        {/* Projects/threads tree — always mounted; hidden via display:none
          when settings nav is open so toggling is instant. Uses
          `display:contents` so the wrapper is layout-transparent inside
          the Sidebar's flex column. */}
        <div className={cn(settingsNavOpen ? 'hidden' : 'contents')}>
          <SidebarTopBar />

          <SidebarThreadsSection
            scrollRef={threadsScrollRef}
            onRenameThread={handleRenameThread}
            onArchiveThread={handleArchiveThreadFromList}
            onDeleteThread={handleDeleteThreadFromList}
          />

          <SidebarProjectsSection
            projects={projects}
            projectsInitialized={projectsInitialized}
            selectedProjectId={selectedProjectId}
            expandedProjects={expandedProjects}
            threadsByProject={threadsByProject}
            scrollRef={projectsScrollRef}
            onToggle={handleToggleProject}
            onSelectProject={handleSelectProject}
            onNewThread={handleNewThread}
            onRenameProject={handleRenameProject}
            onDeleteProject={handleDeleteProject}
            onCloseProject={handleCloseProject}
            onReopenProject={handleReopenProject}
            onSelectThread={handleSelectThread}
            onRenameThread={handleRenameThread}
            onArchiveThread={handleArchiveThread}
            onPinThread={handlePinThread}
            onDeleteThread={handleDeleteThread}
            onShowAllThreads={handleShowAllThreads}
            onShowIssues={handleShowIssues}
          />

          <SidebarScratchSection
            onRenameThread={handleRenameThread}
            onDeleteThread={handleDeleteThreadFromList}
          />

          <SidebarSharedSection />
        </div>

        <SidebarDialogs
          archiveConfirm={archiveConfirm}
          setArchiveConfirm={setArchiveConfirm}
          handleArchiveConfirm={handleArchiveConfirm}
          deleteThreadConfirm={deleteThreadConfirm}
          setDeleteThreadConfirm={setDeleteThreadConfirm}
          handleDeleteThreadConfirm={handleDeleteThreadConfirm}
          renameProjectState={renameProjectState}
          setRenameProjectState={setRenameProjectState}
          handleRenameProjectConfirm={handleRenameProjectConfirm}
          deleteProjectConfirm={deleteProjectConfirm}
          setDeleteProjectConfirm={setDeleteProjectConfirm}
          handleDeleteProjectConfirm={handleDeleteProjectConfirm}
          issuesProjectId={issuesProjectId}
          setIssuesProjectId={setIssuesProjectId}
          actionLoading={actionLoading}
        />
      </Sidebar>
    </div>
  );
}
