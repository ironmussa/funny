import { Settings } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { HeaderSortMenu, HeaderTool } from '@/components/view-header/HeaderTools';
import { ViewHeaderBar } from '@/components/view-header/ViewToolbars';
import { useInboxSortStore } from '@/stores/inbox-sort-store';

import { InboxSearch } from './InboxSearch';
import { InboxBulkActions, InboxSelectAll } from './InboxSelectionControls';
import type { InboxFilters } from './use-inbox-filters';
import type { InboxSelection } from './use-inbox-selection';

/**
 * Top of the inbox, as the thread list's: room for the button that hides it
 * (`PaneToggles`), and its tools on the right (search, sort, the automations).
 */
export function InboxHeader({
  filters,
  onManage,
}: {
  filters: InboxFilters;
  onManage: () => void;
}) {
  const { t } = useTranslation();
  const sort = useInboxSortStore((s) => s.sort);
  const setSort = useInboxSortStore((s) => s.setSort);

  return (
    <ViewHeaderBar
      testId="inbox-header"
      view={
        <>
          <InboxSearch filters={filters} />
          <HeaderSortMenu
            options={[
              { value: 'newest', label: t('automationInbox.sort.newest') },
              { value: 'oldest', label: t('automationInbox.sort.oldest') },
              { value: 'automation', label: t('automationInbox.sort.automation') },
            ]}
            sort={sort}
            onSort={setSort}
            testId="inbox-sort"
          />
          <HeaderTool
            icon={Settings}
            label={t('automationInbox.manage')}
            testId="inbox-manage-automations"
            onClick={onManage}
          />
        </>
      }
    />
  );
}

/**
 * The line above the runs: the select-all checkbox, over the rows' ones, and the
 * bulk actions once some are selected. Its height is fixed, so selecting a run
 * never moves the list. Nothing with no run.
 */
export function InboxSelectionLine({ selection }: { selection: InboxSelection }) {
  if (selection.visibleCount === 0) return null;
  return (
    <div
      className="flex h-9 shrink-0 items-center justify-between gap-2 pr-2 pl-4"
      data-testid="inbox-selection-line"
    >
      <InboxSelectAll selection={selection} />
      {selection.selected.length > 0 && <InboxBulkActions selection={selection} />}
    </div>
  );
}
