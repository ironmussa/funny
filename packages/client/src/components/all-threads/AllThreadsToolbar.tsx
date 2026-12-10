import type { GitSyncState, Project, ThreadStatus } from '@funny/shared';
import { Archive, ArrowDown, ArrowUp, Check } from 'lucide-react';
import {
  type Dispatch,
  type KeyboardEvent,
  type RefObject,
  type SetStateAction,
  useCallback,
  useRef,
} from 'react';
import { useTranslation } from 'react-i18next';

import { FilterDropdown } from '@/components/all-threads/FilterDropdown';
import { ProjectFilterPopover } from '@/components/all-threads/ProjectFilterPopover';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { SearchBar } from '@/components/ui/search-bar';
import { useDelayedFlag } from '@/hooks/use-delayed-flag';
import { getStatusLabels } from '@/lib/thread-utils';
import { cn } from '@/lib/utils';

type SortField = 'updated' | 'created';
type SortDir = 'desc' | 'asc';

interface Props {
  // search
  searchInputRef: RefObject<HTMLInputElement | null>;
  search: string;
  onSearchChange: (v: string) => void;
  caseSensitive: boolean;
  onCaseSensitiveChange: (v: boolean) => void;
  searchKeyDown: (e: KeyboardEvent) => void;
  filteredCount: number;
  totalCount: number;
  /** The server search for the text has not answered yet. */
  searching?: boolean;
  searchPlaceholder: string;

  // project filter
  projects: Project[];
  projectFilter: string | null;
  filteredProjectName?: string;
  projectFilterOpen: boolean;
  setProjectFilterOpen: (open: boolean) => void;
  onProjectFilterChange: (id: string | null) => void;

  // status / git / mode filters
  statusFilter: Set<string>;
  setStatusFilter: Dispatch<SetStateAction<Set<string>>>;
  gitFilter: Set<string>;
  setGitFilter: Dispatch<SetStateAction<Set<string>>>;
  modeFilter: Set<string>;
  setModeFilter: Dispatch<SetStateAction<Set<string>>>;
  typeFilter: Set<string>;
  onTypeToggle: (value: string) => void;
  typeCounts: Record<string, number>;
  originFilter: Set<string>;
  onOriginToggle: (value: string) => void;
  originCounts: Record<string, number>;
  /** The automations the filter offers (the ones with a run in the list, plus any selected). */
  automationOptions: { value: string; label: string; detail?: string }[];
  automationFilter: Set<string>;
  onAutomationToggle: (value: string) => void;
  automationCounts: Record<string, number>;
  statusCounts: Record<string, number>;
  gitCounts: Record<string, number>;
  /** The Git filter's menu opened: its counts need every thread's git status. */
  onGitFilterOpen?: () => void;
  threadStatuses: ThreadStatus[];
  gitStates: GitSyncState[];

  // sort
  sortField: SortField;
  setSortField: Dispatch<SetStateAction<SortField>>;
  sortDir: SortDir;
  setSortDir: Dispatch<SetStateAction<SortDir>>;

  // archived + reset
  showArchived: boolean;
  setShowArchived: Dispatch<SetStateAction<boolean>>;
  hasActiveFilters: boolean;
  onResetFilters: () => void;
  /** On the board, the project filter (in its header), the order and the archived toggle do not apply. */
  board?: boolean;
}

const toggleFilter = (setter: Dispatch<SetStateAction<Set<string>>>) => (value: string) => {
  setter((prev) => {
    const next = new Set(prev);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    return next;
  });
};

/** How long the server search may take before the search bar shows a spinner. */
const SEARCHING_SPINNER_DELAY_MS = 300;

export function AllThreadsToolbar(props: Props) {
  const { t } = useTranslation();
  const statusLabels = getStatusLabels(t);
  const {
    searchInputRef,
    search,
    onSearchChange,
    caseSensitive,
    onCaseSensitiveChange,
    searchKeyDown,
    filteredCount,
    totalCount,
    searching = false,
    searchPlaceholder,
    projects,
    projectFilter,
    filteredProjectName,
    projectFilterOpen,
    setProjectFilterOpen,
    onProjectFilterChange,
    statusFilter,
    setStatusFilter,
    gitFilter,
    setGitFilter,
    modeFilter,
    setModeFilter,
    typeFilter,
    onTypeToggle,
    typeCounts,
    originFilter,
    onOriginToggle,
    originCounts,
    automationOptions,
    automationFilter,
    onAutomationToggle,
    automationCounts,
    statusCounts,
    gitCounts,
    onGitFilterOpen,
    threadStatuses,
    gitStates,
    sortField,
    setSortField,
    sortDir,
    setSortDir,
    showArchived,
    setShowArchived,
    hasActiveFilters,
    onResetFilters,
    board = false,
  } = props;

  // A quick answer shows no spinner, only a wait longer than this.
  const showSearching = useDelayedFlag(searching, SEARCHING_SPINNER_DELAY_MS);

  return (
    <div className="border-border/50 flex flex-wrap items-center gap-2 border-b px-4 py-2">
      <SearchBar
        inputRef={searchInputRef}
        query={search}
        onQueryChange={onSearchChange}
        totalMatches={filteredCount}
        loading={showSearching}
        resultLabel={search.trim() ? `${filteredCount}/${totalCount}` : ''}
        caseSensitive={caseSensitive}
        onCaseSensitiveChange={onCaseSensitiveChange}
        onInputKeyDown={searchKeyDown}
        onClose={search ? () => onSearchChange('') : undefined}
        autoFocus={false}
        placeholder={searchPlaceholder}
        testIdPrefix="all-threads-search"
        variant="outline"
        className="h-7 w-72 shrink-0"
      />

      <div className="bg-border h-4 w-px" />

      {/* On the board, the projects are picked with the filter in its header. */}
      {!board && (
        <ProjectFilterPopover
          open={projectFilterOpen}
          onOpenChange={setProjectFilterOpen}
          projects={projects}
          projectFilter={projectFilter}
          filteredProjectName={filteredProjectName}
          onChange={onProjectFilterChange}
        />
      )}

      <FilterDropdown
        testId="all-threads-status-filter"
        label={t('allThreads.filterStatus')}
        options={threadStatuses.flatMap((status) =>
          (statusCounts[status] || 0) > 0 ? [{ value: status, label: statusLabels[status] }] : [],
        )}
        selected={statusFilter}
        onToggle={toggleFilter(setStatusFilter)}
        counts={statusCounts}
      />

      <FilterDropdown
        testId="all-threads-git-filter"
        label="Git"
        options={gitStates.flatMap((gitState) =>
          (gitCounts[gitState] || 0) > 0
            ? [{ value: gitState, label: t(`gitStatus.${gitState}`) }]
            : [],
        )}
        selected={gitFilter}
        onToggle={toggleFilter(setGitFilter)}
        counts={gitCounts}
        onOpen={onGitFilterOpen}
      />

      <FilterDropdown
        label={t('allThreads.filterMode')}
        options={[
          { value: 'local', label: t('thread.mode.local') },
          { value: 'worktree', label: t('thread.mode.worktree') },
        ]}
        selected={modeFilter}
        onToggle={toggleFilter(setModeFilter)}
      />

      <FilterDropdown
        testId="all-threads-type-filter"
        label={t('allThreads.filterType', { defaultValue: 'Type' })}
        options={[
          {
            value: 'scratch',
            label: t('sidebar.scratchTitle', { defaultValue: 'Quick Chats' }),
          },
          {
            value: 'normal',
            label: t('allThreads.typeNormal', { defaultValue: 'Project' }),
          },
        ]}
        selected={typeFilter}
        onToggle={onTypeToggle}
        counts={typeCounts}
      />

      <FilterDropdown
        testId="all-threads-origin-filter"
        label={t('allThreads.filterOrigin', { defaultValue: 'Origin' })}
        options={[
          {
            value: 'factory',
            label: t('allThreads.originFactory', { defaultValue: 'Factory' }),
          },
          {
            value: 'automation',
            label: t('allThreads.originAutomation', { defaultValue: 'Automation' }),
          },
          {
            value: 'user',
            label: t('allThreads.originUser', { defaultValue: 'User' }),
          },
        ]}
        selected={originFilter}
        onToggle={onOriginToggle}
        counts={originCounts}
      />

      {(automationOptions.length > 0 || automationFilter.size > 0) && (
        <FilterDropdown
          testId="all-threads-automation-filter"
          label={t('allThreads.filterAutomation', { defaultValue: 'Automation' })}
          options={automationOptions}
          selected={automationFilter}
          onToggle={onAutomationToggle}
          counts={automationCounts}
          search={{
            placeholder: t('allThreads.searchAutomations', {
              defaultValue: 'Search automations…',
            }),
          }}
        />
      )}

      {!board && (
        <>
          <div className="bg-border h-4 w-px" />

          <SortPopover
            sortField={sortField}
            setSortField={setSortField}
            sortDir={sortDir}
            setSortDir={setSortDir}
          />

          <button
            data-testid="all-threads-show-archived"
            onClick={() => setShowArchived(!showArchived)}
            className={cn(
              'inline-flex items-center gap-1 px-2 py-1 text-xs rounded-md border transition-colors whitespace-nowrap',
              showArchived
                ? 'bg-status-warning/10 border-status-warning/20 text-status-warning/80'
                : 'bg-transparent text-muted-foreground border-border hover:bg-accent/50 hover:text-foreground',
            )}
          >
            <Archive className="icon-xs" />
            {t('allThreads.showArchived')}
          </button>
        </>
      )}

      {hasActiveFilters && (
        <button
          data-testid="all-threads-clear-filters"
          onClick={onResetFilters}
          className="text-muted-foreground hover:text-foreground px-2 py-1 text-xs whitespace-nowrap transition-colors"
        >
          {t('allThreads.clearFilters')}
        </button>
      )}
    </div>
  );
}

function SortPopover({
  sortField,
  setSortField,
  sortDir,
  setSortDir,
}: {
  sortField: SortField;
  setSortField: Dispatch<SetStateAction<SortField>>;
  sortDir: SortDir;
  setSortDir: Dispatch<SetStateAction<SortDir>>;
}) {
  const { t } = useTranslation();
  const listRef = useRef<HTMLDivElement>(null);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    const container = listRef.current;
    if (!container) return;

    const items = Array.from(
      container.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]'),
    );
    const idx = items.findIndex((item) => item === document.activeElement);

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(idx + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(idx - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1]?.focus();
    }
  }, []);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          data-testid="all-threads-sort"
          className="border-border text-muted-foreground hover:bg-accent/50 hover:text-foreground inline-flex items-center gap-1 rounded-md border bg-transparent px-2 py-1 text-xs whitespace-nowrap transition-colors"
        >
          {t('allThreads.sortLabel')}:{' '}
          {sortField === 'updated' ? t('allThreads.sortUpdated') : t('allThreads.sortCreated')}
          {sortDir === 'desc' ? <ArrowDown className="icon-xs" /> : <ArrowUp className="icon-xs" />}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        padding="xs"
        className="w-auto min-w-[140px]"
        onKeyDown={handleKeyDown}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          const first = listRef.current?.querySelector<HTMLElement>(
            '[role="menuitemradio"], [role="menuitem"]',
          );
          first?.focus();
        }}
      >
        <div ref={listRef} role="menu">
          <SortFieldOption
            field="updated"
            activeField={sortField}
            onSelect={() => setSortField('updated')}
            label={t('allThreads.sortUpdated')}
          />
          <SortFieldOption
            field="created"
            activeField={sortField}
            onSelect={() => setSortField('created')}
            label={t('allThreads.sortCreated')}
          />
          <div className="bg-border my-1 h-px" />
          <button
            role="menuitem"
            tabIndex={-1}
            data-testid="all-threads-sort-direction"
            onClick={() => setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
            className="hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors focus:outline-hidden"
          >
            {sortDir === 'desc' ? (
              <>
                <ArrowDown className="icon-xs" />
                {t('allThreads.sortDesc')}
              </>
            ) : (
              <>
                <ArrowUp className="icon-xs" />
                {t('allThreads.sortAsc')}
              </>
            )}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function SortFieldOption({
  field,
  activeField,
  onSelect,
  label,
}: {
  field: SortField;
  activeField: SortField;
  onSelect: () => void;
  label: string;
}) {
  const isActive = field === activeField;
  return (
    <button
      role="menuitemradio"
      aria-checked={isActive}
      tabIndex={-1}
      onClick={onSelect}
      className={cn(
        'flex items-center gap-2 w-full px-2 py-1.5 text-xs rounded-sm transition-colors text-left',
        'hover:bg-accent hover:text-accent-foreground',
        'focus:bg-accent focus:text-accent-foreground focus:outline-hidden',
      )}
    >
      <span
        className={cn(
          'flex h-3.5 w-3.5 items-center justify-center rounded-full border',
          isActive
            ? 'bg-primary border-primary text-primary-foreground'
            : 'border-muted-foreground/30',
        )}
      >
        {isActive && <Check className="icon-2xs" />}
      </span>
      {label}
    </button>
  );
}
