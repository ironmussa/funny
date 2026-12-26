import { cornerClearance } from '@/components/pane-corners/corner-clearance';
import { ThreadListTools } from '@/components/sidebar/ThreadListTools';
import { SidebarHeader } from '@/components/ui/sidebar';
import { ViewToolbars } from '@/components/view-header/ViewToolbars';

/**
 * Top of the thread list: the button that hides it (`PaneToggles`, drawn over
 * this header's left end) and its tools (`ThreadListTools`: search, sort, grid size).
 * Everything else (the project filter, add project, new thread, the
 * views and the user) is in the app toolbar (openspec `composed-views`). The
 * factory's header uses the same `ViewToolbars`.
 */
export function SidebarTopBar() {
  return (
    <SidebarHeader>
      {/* The header's own padding is part of the room. */}
      <div ref={cornerClearance} className="data-[corner-left]:pl-8 data-[corner-right]:pr-8">
        <ViewToolbars testIdPrefix="sidebar" view={<ThreadListTools />} />
      </div>
    </SidebarHeader>
  );
}
