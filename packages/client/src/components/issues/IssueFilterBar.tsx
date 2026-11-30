import type { IssueFilterOptions, PRSortKey } from '@funny/shared';
import {
  CircleDot,
  KanbanSquare,
  Layers,
  Milestone,
  Search,
  Tag,
  User,
  UserCheck,
  X,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { FilterMenu, SortMenu, type MultiSelectOption } from '@/components/ui/filter-menu';
import { Input } from '@/components/ui/input';

export type IssueState = 'open' | 'closed';

/** The Issues panel's filters, as on GitHub's issue list. Values are what GitHub's search takes. */
export interface IssueFilterState {
  sort: PRSortKey;
  /** Whole words GitHub finds in the title, body or comments (sent on Enter). */
  search: string;
  authors: string[];
  labels: string[];
  /** `owner/number` of each project. */
  projects: string[];
  milestones: string[];
  assignees: string[];
  types: string[];
}

export const EMPTY_ISSUE_FILTERS: IssueFilterState = {
  sort: 'newest',
  search: '',
  authors: [],
  labels: [],
  projects: [],
  milestones: [],
  assignees: [],
  types: [],
};

const LIST_KEYS = ['authors', 'labels', 'projects', 'milestones', 'assignees', 'types'] as const;

/** True when any filter other than the sort is set. */
export function hasActiveIssueFilters(f: IssueFilterState): boolean {
  return f.search.trim() !== '' || LIST_KEYS.some((key) => f[key].length > 0);
}

const SORT_KEYS: PRSortKey[] = [
  'newest',
  'oldest',
  'recently-updated',
  'least-recently-updated',
  'most-commented',
];

const STATE_KEYS: IssueState[] = ['open', 'closed'];

/** GitHub's issue type color names → a theme status color for the dot. */
const TYPE_DOT_CLASS = new Map([
  ['RED', 'bg-status-error'],
  ['ORANGE', 'bg-status-warning'],
  ['YELLOW', 'bg-status-warning'],
  ['GREEN', 'bg-status-success'],
  ['BLUE', 'bg-status-info'],
  ['PURPLE', 'bg-status-violet'],
  ['PINK', 'bg-status-violet'],
]);

/** What the filters offer before the repository's options load. */
const NO_FILTER_OPTIONS: IssueFilterOptions = {
  labels: [],
  users: [],
  milestones: [],
  types: [],
  projects: [],
};

function useOptions(options: IssueFilterOptions | null) {
  const source = options ?? NO_FILTER_OPTIONS;
  const labels: MultiSelectOption[] = source.labels.map((l) => ({
    value: l.name,
    label: l.name,
    color: l.color,
  }));
  const users: MultiSelectOption[] = source.users.map((u) => ({
    value: u.login,
    label: u.login,
    avatarUrl: u.avatar_url,
  }));
  const projects: MultiSelectOption[] = source.projects.map((p) => ({
    value: `${p.owner}/${p.number}`,
    label: p.title,
  }));
  const milestones: MultiSelectOption[] = source.milestones.map((m) => ({
    value: m.title,
    label: m.title,
  }));
  // GitHub names issue type colors (`RED`), so the dot uses a theme class, not a hex.
  const types: MultiSelectOption[] = source.types.map((type) => ({
    value: type.name,
    label: type.name,
    dotClassName: TYPE_DOT_CLASS.get(type.color) ?? 'bg-muted-foreground',
  }));
  return { labels, users, projects, milestones, types };
}

interface IssueFilterBarProps {
  value: IssueFilterState;
  onChange: (next: IssueFilterState) => void;
  options: IssueFilterOptions | null;
  optionsLoading?: boolean;
  state: IssueState;
  onStateChange: (next: IssueState) => void;
  /** Shown before the filters: the select-all checkbox. */
  leading?: ReactNode;
  /** What is typed in the search box (filters the loaded issues; Enter sends it as `search`). */
  searchText: string;
  onSearchTextChange: (next: string) => void;
}

export function IssueFilterBar({
  value,
  onChange,
  options,
  optionsLoading,
  state,
  onStateChange,
  leading,
  searchText,
  onSearchTextChange,
}: IssueFilterBarProps) {
  const { t } = useTranslation();
  const opts = useOptions(options);
  /** The parts of a multi-value section that read and write one list of the filters. */
  const multi = (key: (typeof LIST_KEYS)[number], testId: string, icon: ReactNode) => ({
    kind: 'multi' as const,
    testId,
    icon,
    selected: value[key],
    onChange: (next: string[]) => onChange({ ...value, [key]: next }),
  });

  const stateLabel = (s: IssueState): string =>
    s === 'open' ? t('issues.open', 'Open') : t('issues.closed', 'Closed');
  const sortLabel = (key: PRSortKey): string =>
    ({
      newest: t('review.issues.sort.newest', 'Newest'),
      oldest: t('review.issues.sort.oldest', 'Oldest'),
      'recently-updated': t('review.issues.sort.recentlyUpdated', 'Recently updated'),
      'least-recently-updated': t(
        'review.issues.sort.leastRecentlyUpdated',
        'Least recently updated',
      ),
      'most-commented': t('review.issues.sort.mostCommented', 'Most commented'),
    })[key];

  const searchUsers = t('review.issues.filter.searchUsers', 'Search users…');
  const noUsers = t('review.issues.filter.noUsers', 'No users');
  const usersDisabled = optionsLoading || opts.users.length === 0;
  const anyone = t('filters.anyone', 'Anyone');
  const any = t('filters.any', 'Any');

  return (
    <div
      // Sits first on the tab's toolbar line and scrolls sideways when the pane is narrow.
      className="flex min-w-0 items-center gap-1.5 overflow-x-auto overflow-y-hidden *:shrink-0"
      data-testid="issues-filter-bar"
    >
      {leading}
      <IssueSearchInput
        text={searchText}
        onTextChange={onSearchTextChange}
        submitted={value.search}
        onSubmit={(search) => onChange({ ...value, search })}
      />
      <SortMenu
        testId="issues-sort-trigger"
        value={value.sort}
        choices={SORT_KEYS.map((key) => ({
          value: key,
          label: sortLabel(key),
          testId: `issues-sort-${key}`,
        }))}
        onChange={(next) => {
          const sort = SORT_KEYS.find((key) => key === next);
          if (sort) onChange({ ...value, sort });
        }}
      />
      <FilterMenu
        testId="issues-filters"
        sections={[
          {
            kind: 'single',
            testId: 'issues-state-trigger',
            icon: <CircleDot className="icon-xs" />,
            label: t('review.issues.filter.state', 'State'),
            value: state,
            defaultValue: 'open',
            choices: STATE_KEYS.map((s) => ({
              value: s,
              label: stateLabel(s),
              testId: `issues-filter-${s}`,
            })),
            onChange: (next) => {
              const picked = STATE_KEYS.find((s) => s === next);
              if (picked) onStateChange(picked);
            },
          },
          {
            ...multi('authors', 'issues-filter-author', <User className="icon-xs" />),
            label: t('review.issues.filter.author', 'Author'),
            anyLabel: anyone,
            options: opts.users,
            searchPlaceholder: searchUsers,
            emptyText: noUsers,
            disabled: usersDisabled,
          },
          {
            ...multi('labels', 'issues-filter-labels', <Tag className="icon-xs" />),
            label: t('review.issues.filter.labels', 'Labels'),
            anyLabel: any,
            options: opts.labels,
            searchPlaceholder: t('review.issues.filter.searchLabels', 'Search labels…'),
            emptyText: t('review.issues.filter.noLabels', 'No labels'),
            disabled: optionsLoading || opts.labels.length === 0,
          },
          {
            ...multi('assignees', 'issues-filter-assignees', <UserCheck className="icon-xs" />),
            label: t('review.issues.filter.assignees', 'Assignees'),
            anyLabel: anyone,
            options: opts.users,
            searchPlaceholder: searchUsers,
            emptyText: noUsers,
            disabled: usersDisabled,
          },
          {
            ...multi('types', 'issues-filter-types', <Layers className="icon-xs" />),
            label: t('review.issues.filter.types', 'Types'),
            anyLabel: any,
            options: opts.types,
            searchPlaceholder: t('review.issues.filter.searchTypes', 'Search types…'),
            emptyText: t('review.issues.filter.noTypes', 'No types'),
            disabled: optionsLoading || opts.types.length === 0,
          },
          {
            ...multi('milestones', 'issues-filter-milestones', <Milestone className="icon-xs" />),
            label: t('review.issues.filter.milestones', 'Milestones'),
            anyLabel: any,
            options: opts.milestones,
            searchPlaceholder: t('review.issues.filter.searchMilestones', 'Search milestones…'),
            emptyText: t('review.issues.filter.noMilestones', 'No milestones'),
            disabled: optionsLoading || opts.milestones.length === 0,
            separatorBefore: true,
          },
          {
            ...multi('projects', 'issues-filter-projects', <KanbanSquare className="icon-xs" />),
            label: t('review.issues.filter.projects', 'Projects'),
            anyLabel: t('filters.allProjects', 'All projects'),
            options: opts.projects,
            searchPlaceholder: t('review.issues.filter.searchProjects', 'Search projects…'),
            emptyText: t('review.issues.filter.noProjects', 'No projects'),
            disabled: optionsLoading || opts.projects.length === 0,
          },
        ]}
      />

      {(hasActiveIssueFilters(value) || searchText.trim() !== '') && (
        <Button
          variant="ghost"
          size="xs"
          onClick={() => {
            onSearchTextChange('');
            onChange({ ...EMPTY_ISSUE_FILTERS, sort: value.sort });
          }}
          data-testid="issues-filter-clear"
        >
          <X className="icon-xs" />
          {t('review.issues.filter.clear', 'Clear')}
        </Button>
      )}
    </div>
  );
}

/**
 * The search box. Typing filters the loaded issues at once, by any part of a
 * word (the tab does that with `text`); Enter asks GitHub for the words, so
 * every issue of the repository is searched. There a part of a word is found in titles only; the body and comments match whole words.
 */
function IssueSearchInput({
  text,
  onTextChange,
  submitted,
  onSubmit,
}: {
  text: string;
  onTextChange: (next: string) => void;
  /** The words GitHub was asked for (the `search` filter). */
  submitted: string;
  onSubmit: (search: string) => void;
}) {
  const { t } = useTranslation();
  const clear = () => {
    onTextChange('');
    if (submitted) onSubmit('');
  };
  return (
    <div className="border-input flex h-6 w-44 items-center gap-1.5 rounded-md border px-2">
      <Search className="icon-xs text-muted-foreground shrink-0" />
      <Input
        variant="bare"
        textSize="xs"
        value={text}
        onChange={(e) => onTextChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onSubmit(text.trim());
          } else if (e.key === 'Escape' && text) {
            e.preventDefault();
            clear();
          }
        }}
        placeholder={t('review.issues.searchPlaceholder', 'Search issues…')}
        aria-label={t('review.issues.searchPlaceholder', 'Search issues…')}
        title={t('review.issues.searchHint', 'Enter searches every issue on GitHub')}
        className="min-w-0 flex-1"
        data-testid="issues-search"
      />
      {text && (
        <button
          type="button"
          onClick={clear}
          aria-label={t('common.clear', 'Clear')}
          className="text-muted-foreground hover:text-foreground flex shrink-0"
          data-testid="issues-search-clear"
        >
          <X className="icon-xs" />
        </button>
      )}
    </div>
  );
}
