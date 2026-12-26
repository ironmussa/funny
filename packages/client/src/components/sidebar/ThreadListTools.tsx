import { Grid2x2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useGridSizeControl } from '@/components/live-columns/grid-size-control';
import { GridSizeCells } from '@/components/live-columns/GridSizeCells';
import { HeaderSortMenu, HeaderToolMenu } from '@/components/view-header/HeaderTools';
import { ThreadSearchButton } from '@/components/view-header/ViewToolbars';
import type { ActivitySort } from '@/data/threads/views';
import { useActivitySortStore } from '@/stores/activity-sort-store';

const SORT_OPTIONS: ReadonlyArray<{ value: ActivitySort; labelKey: string; fallback: string }> = [
  { value: 'activity', labelKey: 'sidebar.sortByActivity', fallback: 'Last activity' },
  { value: 'created', labelKey: 'sidebar.sortByCreated', fallback: 'Created' },
  { value: 'title', labelKey: 'sidebar.sortByTitle', fallback: 'Title' },
];

function SortMenu() {
  const { t } = useTranslation();
  const sort = useActivitySortStore((s) => s.sort);
  const setSort = useActivitySortStore((s) => s.setSort);
  return (
    <HeaderSortMenu
      options={SORT_OPTIONS.map(({ value, labelKey, fallback }) => ({
        value,
        label: t(labelKey, fallback),
      }))}
      sort={sort}
      onSort={setSort}
      testId="sidebar-sort"
    />
  );
}

/** The grid view's size; nothing while no grid is shown. */
function GridSizeMenu() {
  const { t } = useTranslation();
  const size = useGridSizeControl((s) => s.size);
  if (!size) return null;
  return (
    <HeaderToolMenu
      icon={Grid2x2}
      label={t('sidebar.gridSize', 'Grid size: {{size}}', { size: `${size.cols}×${size.rows}` })}
      testId="sidebar-grid-size"
    >
      <div className="p-2">
        <GridSizeCells {...size} />
      </div>
    </HeaderToolMenu>
  );
}

/** The tools of the thread list's header: search, sort and the grid's size. */
export function ThreadListTools() {
  return (
    <>
      <ThreadSearchButton testId="sidebar-search" />
      <SortMenu />
      <GridSizeMenu />
    </>
  );
}
