import type { PRFilterOptions, PRSortKey } from '@funny/shared';
import { CircleDot, Tag, User, UserCheck, Eye, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import {
  FilterMenu,
  SortMenu,
  type FilterSection,
  type MultiSelectOption,
} from '@/components/ui/filter-menu';
import { cn } from '@/lib/utils';

/** The full set of PR filter/sort state owned by the parent. */
export interface PRFilterState {
  sort: PRSortKey;
  labels: string[];
  authors: string[];
  assignees: string[];
  reviewers: string[];
}

export const EMPTY_PR_FILTERS: PRFilterState = {
  sort: 'newest',
  labels: [],
  authors: [],
  assignees: [],
  reviewers: [],
};

/** True when any label/author/assignee/reviewer filter is active (sort excluded). */
export function hasActivePRFilters(f: PRFilterState): boolean {
  return (
    f.labels.length > 0 || f.authors.length > 0 || f.assignees.length > 0 || f.reviewers.length > 0
  );
}

const SORT_KEYS: PRSortKey[] = [
  'newest',
  'oldest',
  'recently-updated',
  'least-recently-updated',
  'most-commented',
];

/** Open/closed/all state filter — mirrors the GitHub `state` query param. */
type PRStateFilter = 'open' | 'closed' | 'all';

const STATE_KEYS: PRStateFilter[] = ['open', 'closed', 'all'];

interface PRFilterBarProps {
  value: PRFilterState;
  onChange: (next: PRFilterState) => void;
  options: PRFilterOptions | null;
  optionsLoading?: boolean;
  /** Open/closed/all state. */
  state: PRStateFilter;
  onStateChange: (next: PRStateFilter) => void;
  /** Hide the state dropdown (e.g. in branch-focus mode where state is forced). */
  showState?: boolean;
  /** Include the default tab-level separator/padding when rendered as a standalone row. */
  showBorder?: boolean;
  className?: string;
}

export function PRFilterBar({
  value,
  onChange,
  options,
  optionsLoading,
  state,
  onStateChange,
  showState = true,
  showBorder = true,
  className,
}: PRFilterBarProps) {
  const { t } = useTranslation();

  const stateLabel = (s: PRStateFilter): string =>
    ({
      open: t('review.pullRequests.open', 'Open'),
      closed: t('review.pullRequests.closed', 'Closed'),
      all: t('review.pullRequests.all', 'All'),
    })[s];

  const sortLabel = (key: PRSortKey): string =>
    ({
      newest: t('review.pullRequests.sort.newest', 'Newest'),
      oldest: t('review.pullRequests.sort.oldest', 'Oldest'),
      'recently-updated': t('review.pullRequests.sort.recentlyUpdated', 'Recently updated'),
      'least-recently-updated': t(
        'review.pullRequests.sort.leastRecentlyUpdated',
        'Least recently updated',
      ),
      'most-commented': t('review.pullRequests.sort.mostCommented', 'Most commented'),
    })[key];

  const labelOptions: MultiSelectOption[] = (options?.labels ?? []).map((l) => ({
    value: l.name,
    label: l.name,
    color: l.color,
  }));
  const userOptions: MultiSelectOption[] = (options?.users ?? []).map((u) => ({
    value: u.login,
    label: u.login,
    avatarUrl: u.avatar_url,
  }));

  const usersDisabled = optionsLoading || userOptions.length === 0;
  const anyActive = hasActivePRFilters(value);
  const searchUsers = t('review.pullRequests.filter.searchUsers', 'Search users…');
  const noUsers = t('review.pullRequests.filter.noUsers', 'No users');
  const anyone = t('filters.anyone', 'Anyone');

  const userSection = (
    testId: string,
    icon: ReactNode,
    label: string,
    key: 'authors' | 'assignees' | 'reviewers',
  ): FilterSection => ({
    kind: 'multi',
    testId,
    icon,
    label,
    anyLabel: anyone,
    options: userOptions,
    selected: value[key],
    onChange: (next) => onChange({ ...value, [key]: next }),
    searchPlaceholder: searchUsers,
    emptyText: noUsers,
    disabled: usersDisabled,
  });

  const sections: FilterSection[] = [
    ...(showState
      ? [
          {
            kind: 'single',
            testId: 'prs-state-trigger',
            icon: <CircleDot className="icon-xs" />,
            label: t('review.pullRequests.filter.state', 'State'),
            value: state,
            // The list opens on open pull requests.
            defaultValue: 'open',
            choices: STATE_KEYS.map((s) => ({
              value: s,
              label: stateLabel(s),
              testId: `prs-filter-${s}`,
            })),
            onChange: (next) => {
              const picked = STATE_KEYS.find((s) => s === next);
              if (picked) onStateChange(picked);
            },
          } satisfies FilterSection,
        ]
      : []),
    {
      kind: 'multi',
      testId: 'prs-filter-labels',
      icon: <Tag className="icon-xs" />,
      label: t('review.pullRequests.filter.labels', 'Labels'),
      anyLabel: t('filters.any', 'Any'),
      options: labelOptions,
      selected: value.labels,
      onChange: (labels) => onChange({ ...value, labels }),
      searchPlaceholder: t('review.pullRequests.filter.searchLabels', 'Search labels…'),
      emptyText: t('review.pullRequests.filter.noLabels', 'No labels'),
      disabled: optionsLoading || labelOptions.length === 0,
    },
    userSection(
      'prs-filter-author',
      <User className="icon-xs" />,
      t('review.pullRequests.filter.author', 'Author'),
      'authors',
    ),
    userSection(
      'prs-filter-assignee',
      <UserCheck className="icon-xs" />,
      t('review.pullRequests.filter.assignee', 'Assignee'),
      'assignees',
    ),
    userSection(
      'prs-filter-reviewer',
      <Eye className="icon-xs" />,
      t('review.pullRequests.filter.reviewer', 'Reviewer'),
      'reviewers',
    ),
  ];

  return (
    <div
      className={cn(
        // One line that scrolls sideways when the pane is narrow, like the History filters.
        'flex items-center gap-1.5 overflow-x-auto overflow-y-hidden *:shrink-0',
        showBorder && 'border-sidebar-border border-b px-2 py-1.5',
        className,
      )}
      data-testid="prs-filter-bar"
    >
      <SortMenu
        testId="prs-sort-trigger"
        value={value.sort}
        choices={SORT_KEYS.map((key) => ({
          value: key,
          label: sortLabel(key),
          testId: `prs-sort-${key}`,
        }))}
        onChange={(next) => {
          const sort = SORT_KEYS.find((key) => key === next);
          if (sort) onChange({ ...value, sort });
        }}
      />
      <FilterMenu testId="prs-filters" sections={sections} />

      {anyActive && (
        <button
          type="button"
          onClick={() =>
            onChange({ ...value, labels: [], authors: [], assignees: [], reviewers: [] })
          }
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs transition-colors"
          data-testid="prs-filter-clear"
        >
          <X className="icon-xs" />
          {t('review.pullRequests.filter.clear', 'Clear')}
        </button>
      )}
    </div>
  );
}
