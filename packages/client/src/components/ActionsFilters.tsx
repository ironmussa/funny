import type { ActionRun } from '@funny/shared';
import { CircleDot, Workflow, X, Zap, User } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { BranchFilterPicker } from '@/components/BranchFilterPicker';
import { FilterMultiSelect, type MultiSelectOption } from '@/components/ui/filter-multi-select';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select';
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
      className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto *:shrink-0"
      data-testid="actions-filter-bar"
    >
      <BranchFilterPicker
        projectId={projectId}
        value={branch}
        onChange={onBranchChange}
        currentBranch={currentBranch}
        testId="actions-filter-branch"
      />
      <Select
        value={filters.status}
        // SAFETY: value comes from this Select, whose items are only the STATUSES.
        onValueChange={(value) => set({ status: value as ActionRunStatusFilter })}
      >
        <SelectTrigger size="xs" className="w-auto" data-testid="actions-filter-status">
          <CircleDot className="icon-xs opacity-70" />
          <span>{statusLabels[filters.status]}</span>
        </SelectTrigger>
        <SelectContent>
          {STATUSES.map((status) => (
            <SelectItem
              key={status}
              value={status}
              textSize="xs"
              data-testid={`actions-filter-status-${status}`}
            >
              {statusLabels[status]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FilterMultiSelect
        icon={<Workflow className="icon-xs opacity-70" />}
        label={t('review.actions.filter.workflow', 'Workflow')}
        options={optionsOf(runs.map((run) => run.name))}
        selected={filters.workflows}
        onChange={(workflows) => set({ workflows })}
        searchPlaceholder={t('review.actions.filter.searchWorkflows', 'Search workflows…')}
        emptyText={t('review.actions.filter.noWorkflows', 'No workflows')}
        testId="actions-filter-workflow"
      />
      <FilterMultiSelect
        icon={<Zap className="icon-xs opacity-70" />}
        label={t('review.actions.filter.event', 'Event')}
        options={optionsOf(runs.map((run) => run.event))}
        selected={filters.events}
        onChange={(events) => set({ events })}
        searchPlaceholder={t('review.actions.filter.searchEvents', 'Search events…')}
        emptyText={t('review.actions.filter.noEvents', 'No events')}
        testId="actions-filter-event"
      />
      <FilterMultiSelect
        icon={<User className="icon-xs opacity-70" />}
        label={t('review.actions.filter.actor', 'Actor')}
        options={actorOptions(runs)}
        selected={filters.actors}
        onChange={(actors) => set({ actors })}
        searchPlaceholder={t('review.actions.filter.searchActors', 'Search users…')}
        emptyText={t('review.actions.filter.noActors', 'No users')}
        testId="actions-filter-actor"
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
