import { ArrowUpDown, FolderPlus, Grid2x2, MoreHorizontal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { useGridToolbarSlot } from '@/components/live-columns/grid-toolbar-slot';
import { GridSizeCells } from '@/components/live-columns/GridSizeCells';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { ActivitySort } from '@/data/threads/views';
import { buildPath } from '@/lib/url';
import { useActivitySortStore } from '@/stores/activity-sort-store';

const SORT_OPTIONS: ReadonlyArray<{ value: ActivitySort; labelKey: string; fallback: string }> = [
  { value: 'activity', labelKey: 'sidebar.sortByActivity', fallback: 'Last activity' },
  { value: 'created', labelKey: 'sidebar.sortByCreated', fallback: 'Created' },
  { value: 'title', labelKey: 'sidebar.sortByTitle', fallback: 'Title' },
];

function SortSubmenu() {
  const { t } = useTranslation();
  const sort = useActivitySortStore((s) => s.sort);
  const setSort = useActivitySortStore((s) => s.setSort);
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger data-testid="sidebar-sort">
        <ArrowUpDown />
        {t('sidebar.sortBy', 'Sort by')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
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
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** The grid view's size; nothing while no grid is shown. */
function GridSizeSubmenu() {
  const { t } = useTranslation();
  const size = useGridToolbarSlot((s) => s.size);
  if (!size) return null;
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger data-testid="sidebar-grid-size">
        <Grid2x2 />
        {t('sidebar.gridSize', 'Grid size: {{size}}', { size: `${size.cols}×${size.rows}` })}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <div className="p-2">
          <GridSizeCells {...size} inMenu />
        </div>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** What the thread list's header offers but is not used every day: sort, grid size, add project. */
export function ThreadListMenu() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const label = t('sidebar.more', 'More');
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="muted-menu"
              size="icon-sm"
              data-testid="sidebar-list-menu"
              aria-label={label}
            >
              <MoreHorizontal className="icon-base" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end">
        <SortSubmenu />
        <GridSizeSubmenu />
        <DropdownMenuSeparator />
        <DropdownMenuItem
          data-testid="sidebar-new-project"
          onClick={() => navigate(buildPath('/new'))}
        >
          <FolderPlus />
          {t('sidebar.addProject', 'Add project')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
