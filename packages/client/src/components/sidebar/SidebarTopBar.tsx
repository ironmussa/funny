import { ListFilter, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useGridToolbarSlot } from '@/components/live-columns/grid-toolbar-slot';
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
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { scopedViewPath } from '@/lib/project-scope';
import { buildPath } from '@/lib/url';
import { useActivitySortStore } from '@/stores/activity-sort-store';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';

const SORT_OPTIONS: ReadonlyArray<{ value: ActivitySort; labelKey: string; fallback: string }> = [
  { value: 'activity', labelKey: 'sidebar.sortByActivity', fallback: 'Last activity' },
  { value: 'created', labelKey: 'sidebar.sortByCreated', fallback: 'Created' },
  { value: 'title', labelKey: 'sidebar.sortByTitle', fallback: 'Title' },
];

/**
 * Top of the thread list: the grid view's controls (in the grid view), the
 * search shortcut and the sort of the Activity section. The project, the
 * organization, the views, the preferences and the user are in the global
 * sidebar (openspec `composed-views`), and nothing collapses the thread list.
 */
export function SidebarTopBar() {
  const { t } = useTranslation();
  const navigate = useStableNavigate();
  const sort = useActivitySortStore((s) => s.sort);
  const setSort = useActivitySortStore((s) => s.setSort);
  const setGridToolbarSlot = useGridToolbarSlot((s) => s.setElement);

  return (
    <SidebarHeader>
      <div className="flex items-center gap-0.5">
        {/* The grid view's controls (new column, grid size) are rendered here
            by `LiveColumnsView`; empty in every other view. */}
        <div ref={setGridToolbarSlot} className="mr-auto flex min-w-0 items-center" />

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="muted"
              size="icon-sm"
              data-testid="sidebar-search"
              aria-label={t('sidebar.search', 'Search')}
              onClick={() =>
                navigate(
                  buildPath(scopedViewPath('/list', useSidebarProjectStore.getState().projectIds)),
                )
              }
            >
              <Search className="icon-base" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t('sidebar.search', 'Search')}</TooltipContent>
        </Tooltip>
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
                  <ListFilter className="icon-base" />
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
      </div>
    </SidebarHeader>
  );
}
