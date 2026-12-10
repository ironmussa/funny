import { ArrowUpDown, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useGridToolbarSlot } from '@/components/live-columns/grid-toolbar-slot';
import { NewProjectButton } from '@/components/project-scope/NewProjectButton';
import { ProjectScopeButton } from '@/components/project-scope/ProjectScopeButton';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SidebarHeader } from '@/components/ui/sidebar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { ActivitySort } from '@/data/threads/views';
import { useActivitySortStore } from '@/stores/activity-sort-store';
import { useUIStore } from '@/stores/ui-store';

const SORT_OPTIONS: ReadonlyArray<{ value: ActivitySort; labelKey: string; fallback: string }> = [
  { value: 'activity', labelKey: 'sidebar.sortByActivity', fallback: 'Last activity' },
  { value: 'created', labelKey: 'sidebar.sortByCreated', fallback: 'Created' },
  { value: 'title', labelKey: 'sidebar.sortByTitle', fallback: 'Title' },
];

/**
 * Top of the thread list, as two toolbars: create (add project and, in the
 * grid view, the new column) on the left, and view (the thread search popup,
 * the project filter (the same window as Ctrl+K), the sort of the Activity
 * section and, in the grid view, the grid size) on the right. The organization, the views, the project
 * settings and the user are in the global sidebar (openspec `composed-views`),
 * and nothing collapses the thread list.
 */
export function SidebarTopBar() {
  const { t } = useTranslation();
  // Same popup as the Ctrl+Shift+L shortcut (`ThreadSearchDialog`).
  const openThreadSearch = () => useUIStore.getState().setThreadSearchOpen(true);
  const sort = useActivitySortStore((s) => s.sort);
  const setSort = useActivitySortStore((s) => s.setSort);
  const setGridToolbarSlot = useGridToolbarSlot((s) => s.setElement);
  const setGridSizeSlot = useGridToolbarSlot((s) => s.setSizeElement);

  return (
    <SidebarHeader>
      <div className="flex items-center justify-between gap-2">
        {/* Create: add project, then the grid view's new column (rendered into
            the slot by `LiveColumnsView`; empty in every other view). */}
        <div
          role="toolbar"
          aria-label={t('sidebar.createToolbar', 'Create')}
          data-testid="sidebar-create-toolbar"
          className="flex min-w-0 items-center gap-0.5"
        >
          <NewProjectButton testId="sidebar-new-project" />
          <div ref={setGridToolbarSlot} className="contents" />
        </div>

        {/* View: search, the project filter, the sort and, in the grid view,
            the grid size (rendered into the last slot by `LiveColumnsView`). */}
        <div
          role="toolbar"
          aria-label={t('sidebar.viewToolbar', 'View')}
          data-testid="sidebar-view-toolbar"
          className="flex items-center gap-0.5"
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="muted"
                size="icon-sm"
                data-testid="sidebar-search"
                aria-label={t('sidebar.search', 'Search')}
                onClick={openThreadSearch}
              >
                <Search className="icon-base" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t('sidebar.search', 'Search')}</TooltipContent>
          </Tooltip>
          <ProjectScopeButton testId="sidebar-project-filter" />
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="muted"
                    size="icon-sm"
                    data-testid="sidebar-sort"
                    aria-label={t('sidebar.sort', 'Sort')}
                  >
                    <ArrowUpDown className="icon-base" />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{t('sidebar.sort', 'Sort')}</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>{t('sidebar.sortBy', 'Sort by')}</DropdownMenuLabel>
              {SORT_OPTIONS.map((option) => (
                <DropdownMenuCheckboxItem
                  key={option.value}
                  checked={sort === option.value}
                  onCheckedChange={() => setSort(option.value)}
                  data-testid={`sidebar-sort-${option.value}`}
                >
                  {t(option.labelKey, option.fallback)}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <div ref={setGridSizeSlot} className="contents" />
        </div>
      </div>
    </SidebarHeader>
  );
}
