import type { ActionRun } from '@funny/shared';
import { CircleDot, Workflow, X, Zap, User } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { BranchFilterPicker } from '@/components/BranchFilterPicker';
import { FilterMenu, type MultiSelectOption } from '@/components/ui/filter-menu';
import {
  EMPTY_ACTION_RUN_FILTERS,
  hasActiveActionRunFilters,
  type ActionRunFilters,
  type ActionRunStatusFilter,
} from '@/lib/github-actions';

const STATUSES: ActionRunStatusFilter[] = ['all', 'failed', 'success', 'running'];

/** The distinct values of a field across the loaded runs, sorted, as filter options. */
function optionsOf(values: (string | undefined)[]): MultiSelectOption[] {
  return [...new Set(values.filter((v): v is string => !!v))]
    .sort((a, b) => a.localeCompare(b))
    .map((value) => ({ value, label: value }));
}

function actorOptions(runs: readonly ActionRun[]): MultiSelectOption[] {
  const byLogin = new Map<string, MultiSelectOption>();
  for (const run of runs) {
    if (run.actor && !byLogin.has(run.actor.login)) {
      byLogin.set(run.actor.login, {
        value: run.actor.login,
        label: run.actor.login,
        avatarUrl: run.actor.avatar_url,
      });
    }
  }
  return [...byLogin.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * The Actions tab's filters, laid out like the History filters: the branch
 * (any of the project's, searchable, or every branch; asked of GitHub), the run state, and the workflows,
 * triggers and people found in the loaded runs.
 */
export function ActionsFilters({
  runs,
  projectId,
  branch,
  currentBranch,
  onBranchChange,
  filters,
  onFiltersChange,
}: {
  /** The loaded runs, which the workflow / trigger / person options come from. */
  runs: readonly ActionRun[];
  /** The project whose branches the picker lists. */
  projectId: string;
  /** The branch whose runs are listed; `null` is every branch. */
  branch: string | null;
  /** The pane's branch, listed first. */
  currentBranch?: string;
  onBranchChange: (branch: string | null) => void;
  filters: ActionRunFilters;
  onFiltersChange: (filters: ActionRunFilters) => void;
}) {
  const { t } = useTranslation();
  const statusLabels: Record<ActionRunStatusFilter, string> = {
    all: t('review.actions.filter.allRuns', 'All runs'),
    failed: t('review.actions.filter.failed', 'Failed'),
    success: t('review.actions.filter.success', 'Succeeded'),
    running: t('review.actions.filter.running', 'In progress'),
  };
  const set = (patch: Partial<ActionRunFilters>) => onFiltersChange({ ...filters, ...patch });

  return (
    <div
      // Only the filters scroll sideways; refresh, the GitHub link and the count stay in view.
      className="flex min-w-0 items-center gap-1.5 overflow-x-auto overflow-y-hidden *:shrink-0"
      data-testid="actions-filter-bar"
    >
      <BranchFilterPicker
        projectId={projectId}
        value={branch}
        onChange={onBranchChange}
        currentBranch={currentBranch}
        testId="actions-filter-branch"
      />
      <FilterMenu
        testId="actions-filters"
        sections={[
          {
            kind: 'single',
            testId: 'actions-filter-status',
            icon: <CircleDot className="icon-xs" />,
            label: t('review.actions.filter.state', 'State'),
            value: filters.status,
            defaultValue: 'all',
            choices: STATUSES.map((status) => ({
              value: status,
              label: statusLabels[status],
              testId: `actions-filter-status-${status}`,
            })),
            onChange: (value) => {
              const status = STATUSES.find((s) => s === value);
              if (status) set({ status });
            },
          },
          {
            kind: 'multi',
            testId: 'actions-filter-workflow',
            icon: <Workflow className="icon-xs" />,
            label: t('review.actions.filter.workflow', 'Workflow'),
            anyLabel: t('filters.all', 'All'),
            options: optionsOf(runs.map((run) => run.name)),
            selected: filters.workflows,
            onChange: (workflows) => set({ workflows }),
            searchPlaceholder: t('review.actions.filter.searchWorkflows', 'Search workflows…'),
            emptyText: t('review.actions.filter.noWorkflows', 'No workflows'),
          },
          {
            kind: 'multi',
            testId: 'actions-filter-event',
            icon: <Zap className="icon-xs" />,
            label: t('review.actions.filter.event', 'Event'),
            anyLabel: t('filters.any', 'Any'),
            options: optionsOf(runs.map((run) => run.event)),
            selected: filters.events,
            onChange: (events) => set({ events }),
            searchPlaceholder: t('review.actions.filter.searchEvents', 'Search events…'),
            emptyText: t('review.actions.filter.noEvents', 'No events'),
          },
          {
            kind: 'multi',
            testId: 'actions-filter-actor',
            icon: <User className="icon-xs" />,
            label: t('review.actions.filter.actor', 'Actor'),
            anyLabel: t('filters.anyone', 'Anyone'),
            options: actorOptions(runs),
            selected: filters.actors,
            onChange: (actors) => set({ actors }),
            searchPlaceholder: t('review.actions.filter.searchActors', 'Search users…'),
            emptyText: t('review.actions.filter.noActors', 'No users'),
          },
        ]}
      />
      {hasActiveActionRunFilters(filters) && (
        <button
          type="button"
          onClick={() => onFiltersChange(EMPTY_ACTION_RUN_FILTERS)}
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs transition-colors"
          data-testid="actions-filter-clear"
        >
          <X className="icon-xs" />
          {t('review.pullRequests.filter.clear', 'Clear')}
        </button>
      )}
    </div>
  );
}
