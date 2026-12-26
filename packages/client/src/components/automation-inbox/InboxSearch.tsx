import { Search } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { FilterDropdown } from '@/components/all-threads/FilterDropdown';
import { Button } from '@/components/ui/button';
import { FilterButton } from '@/components/ui/filter-button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { SearchBar } from '@/components/ui/search-bar';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';

import { RunStateDot, runStateLabel } from './RunStateDot';
import { INBOX_RUN_STATES, INBOX_STATUSES, type InboxFilters } from './use-inbox-filters';

interface FilterOption {
  value: string;
  label: string;
  icon?: ReactNode;
}

/** One thing the runs can be filtered by, with its values. */
interface FilterGroup {
  testId: string;
  label: string;
  options: FilterOption[];
  selected: Set<string>;
  toggle: (value: string) => void;
  counts: Record<string, number>;
}

/** The filters the popup offers. */
function useFilterGroups(filters: InboxFilters) {
  const { t } = useTranslation();
  const groups: FilterGroup[] = [
    {
      testId: 'inbox-status',
      label: t('automationInbox.review'),
      options: INBOX_STATUSES.map((status) => ({
        value: status,
        label: t(`automationInbox.status.${status}`),
      })),
      selected: new Set(filters.status ? [filters.status] : []),
      toggle: filters.toggleStatus,
      counts: filters.statusCounts,
    },
    {
      testId: 'inbox-run-state',
      label: t('automationInbox.runState.label'),
      options: INBOX_RUN_STATES.map((state) => ({
        value: state,
        label: runStateLabel(t, state),
        icon: <RunStateDot state={state} />,
      })),
      selected: filters.runStateFilter,
      toggle: filters.toggleRunState,
      counts: filters.runStateCounts,
    },
    {
      testId: 'inbox-findings',
      label: t('automationInbox.findings'),
      options: [
        { value: 'with', label: t('automationInbox.hasFindings') },
        { value: 'without', label: t('automationInbox.noFindings') },
      ],
      selected: filters.findingsFilter,
      toggle: filters.toggleFindings,
      counts: filters.findingsCounts,
    },
  ];
  // As many as the user has, so in a menu with its own search.
  const automation: FilterGroup = {
    testId: 'inbox-automation',
    label: t('automationInbox.automation'),
    options: filters.automations,
    selected: filters.automationFilter,
    toggle: filters.toggleAutomation,
    counts: filters.automationCounts,
  };
  return { groups, automation };
}

/**
 * The inbox's search: a header button and its popup, which holds the text field
 * and the filters. The inbox's own list shows the runs it finds. Closing the popup
 * keeps the search, and the button stays highlighted while it narrows the list.
 */
export function InboxSearch({ filters }: { filters: InboxFilters }) {
  const { t } = useTranslation();
  const { groups, automation } = useFilterGroups(filters);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <TooltipIconButton
          variant={filters.narrowed ? 'filter-active' : 'muted-menu'}
          size="icon-sm"
          tooltip={t('automationInbox.search')}
          aria-label={t('automationInbox.search')}
          aria-pressed={filters.narrowed}
          data-testid="inbox-search-open"
        >
          <Search className="icon-base" />
        </TooltipIconButton>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        padding="md"
        className="w-80"
        aria-label={t('automationInbox.search')}
        data-testid="inbox-search"
      >
        <div className="flex flex-col gap-3">
          <SearchBar
            query={filters.search}
            onQueryChange={filters.setSearch}
            totalMatches={filters.filtered.length}
            resultLabel={filters.narrowed ? String(filters.filtered.length) : ''}
            placeholder={t('automationInbox.search')}
            testIdPrefix="inbox-search"
            variant="outline"
          />
          {groups.map((group) => (
            <FilterRow key={group.testId} label={group.label}>
              <FilterPills group={group} />
            </FilterRow>
          ))}
          {automation.options.length > 1 && (
            <FilterRow label={automation.label}>
              <FilterDropdown
                testId="inbox-automation-filter"
                label={automation.label}
                options={automation.options}
                selected={automation.selected}
                onToggle={automation.toggle}
                counts={automation.counts}
                search={{ placeholder: t('automationInbox.searchAutomation') }}
              />
            </FilterRow>
          )}
          {filters.narrowed && (
            <Button
              variant="muted"
              size="xs"
              className="self-end"
              data-testid="inbox-clear-filters"
              onClick={filters.reset}
            >
              {t('allThreads.clearFilters')}
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function FilterRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-1.5">
      <span className="text-muted-foreground text-xs">{label}</span>
      <div className="flex flex-wrap gap-1">{children}</div>
    </div>
  );
}

/** A group's values side by side, each with how many runs have it. */
function FilterPills({ group }: { group: FilterGroup }) {
  return group.options.map((option) => {
    const active = group.selected.has(option.value);
    return (
      <FilterButton
        key={option.value}
        active={active}
        aria-pressed={active}
        data-testid={`${group.testId}-${option.value}`}
        onClick={() => group.toggle(option.value)}
      >
        {option.icon}
        {option.label}
        <span className="tabular-nums opacity-60">{group.counts[option.value] ?? 0}</span>
      </FilterButton>
    );
  });
}
