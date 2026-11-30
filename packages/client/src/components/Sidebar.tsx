import type { Project } from '@funny/shared';
import { useEffect, useRef } from 'react';

import { Sidebar } from '@/components/ui/sidebar';
import { useProjects } from '@/data/projects/hooks';
import { useSidebarActions } from '@/hooks/use-sidebar-actions';
import { useSidebarDragDrop } from '@/hooks/use-sidebar-drag-drop';
import { useThreadsByProject } from '@/lib/thread-selectors';
import { cn } from '@/lib/utils';
import { sidebarThreadFilter, useSidebarProjectStore } from '@/stores/sidebar-project-store';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

import { PreferencesPanelBody } from './PreferencesPanel';
import { SettingsPanelBody } from './SettingsPanel';
import { SidebarDialogs } from './sidebar/SidebarDialogs';
import { SidebarScratchSection } from './sidebar/SidebarScratchSection';
import { SidebarSharedSection } from './sidebar/SidebarSharedSection';
import { SidebarThreadsSection } from './sidebar/SidebarThreadsSection';
import { SidebarTopBar } from './sidebar/SidebarTopBar';

/**
 * The thread list: the navigator of the threads and grid views. Nothing
 * collapses it; Ctrl+B collapses the global sidebar instead (openspec
 * `composed-views`).
 */
export function ThreadSidebar({ singleProjectId }: { singleProjectId?: string | null } = {}) {
  return <AppSidebarBody singleProjectId={singleProjectId} />;
}

function AppSidebarBody({ singleProjectId }: { singleProjectId?: string | null }) {
  const allProjects = useProjects();
  const pickedProjectIds = useSidebarProjectStore((s) => s.projectIds);
  const scratchPicked = useSidebarProjectStore((s) => s.scratchPicked);
  const { showScratch } = sidebarThreadFilter(pickedProjectIds, scratchPicked);
  const settingsOpen = useUIStore((s) => s.settingsOpen);
  const generalSettingsOpen = useUIStore((s) => s.generalSettingsOpen);
  const settingsNavOpen = settingsOpen || generalSettingsOpen;

  useActivityThreadsLoaded(allProjects, singleProjectId ? [singleProjectId] : pickedProjectIds);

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
    handleArchiveThreadFromList,
    handleRenameThread,
    handleDeleteThreadFromList,
  } = useSidebarActions();

  const threadsScrollRef = useRef<HTMLDivElement>(null);
  useSidebarDragDrop({ threadsScrollRef });

  return (
    // The thread list takes the thread's background (the lighter one), not the
    // global sidebar's: `<Sidebar>` owns its color, so the variable is redefined here.
    <div className="sidebar-focus-scope contents [--sidebar-background:var(--background)]">
      <Sidebar collapsible="none" className="h-full w-full select-none">
        {/* Project settings nav — rendered alongside the projects tree so the
          tree stays mounted (avoiding a costly remount when returning). */}
        {settingsOpen && <SettingsPanelBody />}
        {generalSettingsOpen && <PreferencesPanelBody />}

        {/* Thread list — always mounted; hidden via display:none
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

          {/* Hidden when projects are picked without the scratch pads. */}
          {showScratch && (
            <SidebarScratchSection
              onRenameThread={handleRenameThread}
              onDeleteThread={handleDeleteThreadFromList}
            />
          )}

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

/**
 * Activity lists the threads of the projects in scope (every open project
 * when none is picked), so their thread lists are loaded here; the thread
 * store de-duplicates requests already in flight.
 */
function useActivityThreadsLoaded(projects: readonly Project[], scope: readonly string[]) {
  const threadsByProject = useThreadsByProject();
  const unloaded = projects
    .flatMap((p) =>
      !p.closed &&
      (scope.length === 0 || scope.includes(p.id)) &&
      !Array.isArray(threadsByProject[p.id])
        ? [p.id]
        : [],
    )
    .join(',');

  useEffect(() => {
    if (!unloaded) return;
    const { loadThreadsForProject } = useThreadStore.getState();
    for (const projectId of unloaded.split(',')) void loadThreadsForProject(projectId);
  }, [unloaded]);
}
