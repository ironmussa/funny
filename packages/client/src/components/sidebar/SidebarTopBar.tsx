import { ArrowUpDown } from 'lucide-react';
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
import { ThreadSearchButton, ViewToolbars } from '@/components/view-header/ViewToolbars';
import type { ActivitySort } from '@/data/threads/views';
import { useActivitySortStore } from '@/stores/activity-sort-store';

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
 * and nothing collapses the thread list. The kanban and factory headers use
 * the same `ViewToolbars`.
 */
export function SidebarTopBar() {
  const { t } = useTranslation();
  const sort = useActivitySortStore((s) => s.sort);
  const setSort = useActivitySortStore((s) => s.setSort);
  const setGridToolbarSlot = useGridToolbarSlot((s) => s.setElement);
  const setGridSizeSlot = useGridToolbarSlot((s) => s.setSizeElement);

  return (
    <SidebarHeader>
      <ViewToolbars
        testIdPrefix="sidebar"
        create={
          <>
            <NewProjectButton testId="sidebar-new-project" />
            {/* The grid view's new column (rendered into the slot by `LiveColumnsView`). */}
            <div ref={setGridToolbarSlot} className="contents" />
          </>
        }
        view={
          <>
            <ThreadSearchButton testId="sidebar-search" />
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
            {/* The grid view's grid size (rendered into the slot by `LiveColumnsView`). */}
            <div ref={setGridSizeSlot} className="contents" />
          </>
        }
      />
    </SidebarHeader>
  );
}
