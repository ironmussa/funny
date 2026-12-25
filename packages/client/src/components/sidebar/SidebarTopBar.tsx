import { useGridToolbarSlot } from '@/components/live-columns/grid-toolbar-slot';
import { cornerClearance } from '@/components/pane-corners/corner-clearance';
import { NewProjectButton } from '@/components/project-scope/NewProjectButton';
import { ProjectScopeButton } from '@/components/project-scope/ProjectScopeButton';
import { ThreadListMenu } from '@/components/sidebar/ThreadListMenu';
import { SidebarHeader } from '@/components/ui/sidebar';
import { ThreadSearchButton, ViewToolbars } from '@/components/view-header/ViewToolbars';

/**
 * Top of the thread list, as two toolbars: add project and the grid view's new
 * thread on the left, and on the right the thread search popup, the project
 * filter (the same window as Ctrl+K) and a menu with the rest
 * (`ThreadListMenu`: sort, grid size). The organization, the views, the
 * project settings and the user are in the global sidebar (openspec
 * `composed-views`), and nothing collapses the thread list. The kanban and
 * factory headers use the same `ViewToolbars`.
 */
export function SidebarTopBar() {
  const setGridToolbarSlot = useGridToolbarSlot((s) => s.setElement);

  return (
    <SidebarHeader>
      {/* `CORNER_CLEARANCE` less the header's own padding (`px-2`), which this row is inside of. */}
      <div ref={cornerClearance} className="data-[corner-left]:pl-8 data-[corner-right]:pr-8">
        <ViewToolbars
          testIdPrefix="sidebar"
          create={
            <>
              <NewProjectButton testId="sidebar-new-project" />
              {/* The new-thread button is rendered into the slot by `LiveColumnsView`. */}
              <div ref={setGridToolbarSlot} className="contents" />
            </>
          }
          view={
            <>
              <ThreadSearchButton testId="sidebar-search" />
              <ProjectScopeButton testId="sidebar-project-filter" />
              <ThreadListMenu />
            </>
          }
        />
      </div>
    </SidebarHeader>
  );
}
