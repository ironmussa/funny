/**
 * The factory view (`/factory`): every run of the caller's issue factories,
 * across projects, that has not ended or ended in the last two weeks — ordered
 * as waiting for the member, in progress, in the queue, failed and ended
 * (merged or stopped). Laid out like the
 * global search view (search bar and a status filter on top, one row per run
 * with its thread's status icon); a row opens the run's last agent thread, and
 * carries the run's controls (PR, retry, stop). The board layout (openspec
 * factory-pipeline-board) shows the same filtered runs in stage columns, and
 * the analytics layout the factory's health and integration figures.
 */
import { encodeFactoryRunReason } from '@funny/shared/contracts/factory';
import { type FactoryQueueLane, implementingThreadOf } from '@funny/shared/contracts/factory';
import type { TFunction } from 'i18next';
import { Clock, Factory, PanelRight, Play, RefreshCw } from 'lucide-react';
import { memo, useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { FilterDropdown } from '@/components/all-threads/FilterDropdown';
import { useFactoryViewParams } from '@/components/factory-board/factory-view-params';
import { FactoryAnalytics } from '@/components/factory-board/FactoryAnalytics';
import { FactoryBoard } from '@/components/factory-board/FactoryBoard';
import {
  FactoryBulkActions,
  useFactoryRunSelection,
} from '@/components/factory-board/FactoryBulkActions';
import { FactoryIncidentBanners } from '@/components/factory-board/FactoryHealthHeader';
import { FactoryPhasesBoard } from '@/components/factory-board/FactoryPhasesBoard';
import { FactoryQueueActions } from '@/components/factory-board/FactoryQueueActions';
import { FactoryStepperList } from '@/components/factory-board/FactoryStepperList';
import {
  FactoryActiveToggle,
  FactoryBoardColumnsMenu,
  FactoryLaneFilter,
  FactoryLayoutToggle,
} from '@/components/factory-board/FactoryViewToggles';
import { factoryRunDependencies } from '@/components/factory-board/run-dependencies';
import { FactoryRunDetail } from '@/components/factory-board/run-detail/FactoryRunDetail';
import { useSelectedFactoryRun } from '@/components/factory-board/use-selected-factory-run';
import { RunFactoryFlowDialog } from '@/components/factory-flows/RunFactoryFlowDialog';
import { NewProjectButton } from '@/components/project-scope/NewProjectButton';
import { ProjectScopeButton } from '@/components/project-scope/ProjectScopeButton';
import { FactoryRunControls } from '@/components/thread/FactoryRunControls';
import { ThreadStatusPin } from '@/components/thread/ThreadStatusPin';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SearchBar } from '@/components/ui/search-bar';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { ThreadSearchButton, ViewHeaderBar } from '@/components/view-header/ViewToolbars';
import { refreshFactoryBoardNow } from '@/data/factory/actions';
import { useFactoryQueueLanes, useFactoryQueueRuns } from '@/data/factory/hooks';
import { useProjects } from '@/data/projects/hooks';
import { useLeftViewPath } from '@/hooks/use-left-view';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import type { FactoryQueueRun, FactoryRun } from '@/lib/api/factory';
import {
  factoryLaneKey,
  type FactoryLaneOption,
  factoryLaneOptions,
  factoryRunStateLabel,
  factoryRunStateVariant,
  factoryRunReasonText,
  factoryWaitReasonText,
  isFactoryRunWaitingForRunner,
  filterFactoryRuns,
  factoryRunTitle,
  factoryRunRef,
} from '@/lib/factory-run-labels';
import { useThreadById } from '@/lib/thread-selectors';
import { timeAgo } from '@/lib/thread-utils';
import { getThreadRoute } from '@/lib/thread-variant';
import { buildPath } from '@/lib/url';
import { cn } from '@/lib/utils';
import type { FactoryViewLayout } from '@/stores/factory-view-store';

interface RowProps {
  run: FactoryQueueRun;
  projectName: string | undefined;
  now: number;
  /** Opens the run's detail panel. */
  onSelect: (run: FactoryQueueRun) => void;
}

/** The row's second line: why it waits, why it failed, or the step it is on. */
function runDetail(t: TFunction, run: FactoryQueueRun): string | null {
  if (run.state === 'requested' && run.waitReason) return factoryWaitReasonText(t, run.waitReason);
  if (isFactoryRunWaitingForRunner(run) && run.reason) return factoryRunReasonText(t, run.reason);
  return run.state === 'failed'
    ? run.reason && encodeFactoryRunReason(run.reason)
    : run.currentStep;
}

const FactoryRunRow = memo(function FactoryRunRow({ run, projectName, now, onSelect }: RowProps) {
  const { t } = useTranslation();
  const navigate = useStableNavigate();
  const lastThreadId = implementingThreadOf(run);
  const thread = useThreadById(lastThreadId);
  const title = factoryRunTitle(t, run, thread?.title);
  const detail = runDetail(t, run);
  const besideQueue = useLeftViewPath();
  const open = () => {
    if (!lastThreadId) return;
    const route = getThreadRoute({ id: lastThreadId, projectId: run.projectId, isScratch: false });
    navigate(besideQueue(buildPath(route)));
  };

  return (
    <li
      className="group/row text-muted-foreground hover:bg-accent/50 hover:text-foreground flex items-center gap-1.5 rounded-md py-1.5 pr-3 pl-2"
      data-testid={`factory-view-run-${run.id}`}
    >
      {/* `status-glyph-dots`: like a sidebar thread row, a dot theme (Minimal) shows dots here. */}
      <span className="status-glyph-dots flex w-4 shrink-0 justify-center self-start pt-0.5">
        {thread ? (
          <ThreadStatusPin thread={thread} hoverGroup="row" showStatusTooltip />
        ) : (
          <Clock className="icon-sm text-muted-foreground" />
        )}
      </span>
      <button
        type="button"
        className={cn(
          'flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left',
          !lastThreadId && 'cursor-default',
        )}
        disabled={!lastThreadId}
        onClick={open}
        data-testid={`factory-view-open-${run.id}`}
      >
        <span className="text-foreground w-full truncate text-sm">{title}</span>
        <span className="text-muted-foreground flex w-full min-w-0 items-center gap-1.5 text-xs">
          {projectName && <span className="shrink-0">{projectName}</span>}
          <span className="shrink-0">/</span>
          <span className="shrink-0">{factoryRunRef(t, run)}</span>
          <Badge size="xs" variant={factoryRunStateVariant(run.state)} className="shrink-0">
            {factoryRunStateLabel(t, run.state)}
          </Badge>
          {detail && <span className="truncate">{detail}</span>}
        </span>
      </button>
      <span className="flex shrink-0 items-center gap-1">
        <FactoryRunControls
          projectId={run.projectId}
          run={run}
          testId={(button) => `factory-view-${button}-${run.id}`}
        />
        <TooltipIconButton
          size="icon-xs"
          variant="ghost"
          tooltip={t('factoryView.details', 'Run details')}
          aria-label={t('factoryView.details', 'Run details')}
          onClick={() => onSelect(run)}
          data-testid={`factory-view-details-${run.id}`}
        >
          <PanelRight className="icon-sm" />
        </TooltipIconButton>
      </span>
      <span className="text-muted-foreground text-2xs w-10 shrink-0 text-right">
        {timeAgo(run.admittedAt ?? run.startedAt, t, now)}
      </span>
    </li>
  );
});

/** The run states, in the order the status filter lists them. */
const STATE_ORDER: readonly FactoryRun['state'][] = [
  'waiting_human',
  'needs_info',
  'needs_spec',
  'requested',
  'queued',
  'triaging',
  'working',
  'pr_open',
  'waiting_ci',
  'fixing',
  'reviewing',
  'merging',
  'failed',
  'merged',
  'no_change',
  'done',
  'stopped',
];

/** The list under the toolbar: loading, empty, or one row per run. */
function FactoryQueueBody({
  runs,
  projectNameById,
  now,
  onSelect,
}: {
  runs: FactoryQueueRun[] | undefined;
  projectNameById: ReadonlyMap<string, string>;
  now: number;
  onSelect: (run: FactoryQueueRun) => void;
}) {
  const { t } = useTranslation();
  if (!runs) return <LoadingState testId="factory-view-loading" />;
  if (runs.length === 0) {
    return (
      <EmptyState
        icon={Factory}
        title={t('factoryView.empty', 'Nothing in the factory')}
        description={t(
          'factoryView.emptyDescription',
          'Issues sent to a project factory show here while they wait and run.',
        )}
        testId="factory-view-empty"
      />
    );
  }
  return (
    <ScrollArea className="min-h-0 flex-1">
      <ul className="flex flex-col gap-0.5 p-2" data-testid="factory-view-list">
        {runs.map((run) => (
          <FactoryRunRow
            key={run.id}
            run={run}
            projectName={projectNameById.get(run.projectId)}
            now={now}
            onSelect={onSelect}
          />
        ))}
      </ul>
    </ScrollArea>
  );
}

/** Reads the board's runs and lanes again now; spins while the read runs. */
function FactoryRefreshButton() {
  const { t } = useTranslation();
  const [refreshing, setRefreshing] = useState(false);
  const label = t('factory.refreshBoard', 'Refresh');
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="muted"
          size="icon-sm"
          aria-label={label}
          disabled={refreshing}
          data-testid="factory-view-refresh"
          onClick={() => {
            setRefreshing(true);
            void refreshFactoryBoardNow().finally(() => setRefreshing(false));
          }}
        >
          <Spinner icon={RefreshCw} size="base" spinning={refreshing} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

function FactoryQueueHeader({
  projects,
}: {
  projects: ReadonlyArray<{ id: string; name: string }>;
}) {
  const { t } = useTranslation();
  const [running, setRunning] = useState(false);
  const runFlowLabel = t('factory.runFlowTooltip', 'Start one run of a flow in a project');
  return (
    <>
      <ViewHeaderBar
        testId="factory-view-header"
        create={
          <>
            <NewProjectButton testId="factory-view-new-project" />
            {projects.length > 0 && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="muted"
                    size="icon-sm"
                    aria-label={t('factory.runFlow.title', 'Run a flow')}
                    onClick={() => setRunning(true)}
                    data-testid="factory-view-run-flow"
                  >
                    <Play className="icon-base" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">{runFlowLabel}</TooltipContent>
              </Tooltip>
            )}
          </>
        }
        view={
          <>
            <FactoryRefreshButton />
            <ThreadSearchButton testId="factory-view-search" />
            <ProjectScopeButton testId="factory-view-project-scope" />
          </>
        }
      />
      {running && <RunFactoryFlowDialog open onOpenChange={setRunning} projects={projects} />}
    </>
  );
}

/** The set with `value` added, or removed when it was in it. */
function toggled(selected: ReadonlySet<string>, value: string): Set<string> {
  const next = new Set(selected);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

function ClearFilters({ shown, onClear }: { shown: boolean; onClear: () => void }) {
  const { t } = useTranslation();
  if (!shown) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="muted-strong"
          size="xs"
          data-testid="factory-view-clear-filters"
          onClick={onClear}
        >
          {t('allThreads.clearFilters')}
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {t('factoryView.clearFiltersTooltip', 'Remove the state and lane filters')}
      </TooltipContent>
    </Tooltip>
  );
}

/** How many runs each state, project and lane has, and the project/lane options. */
function useFactoryQueueCounts(
  runs: FactoryQueueRun[] | undefined,
  lanes: FactoryQueueLane[] | undefined,
  projectNameById: ReadonlyMap<string, string>,
  selectedProjectIds: ReadonlySet<string>,
) {
  return useMemo(() => {
    const stateCounts: Record<string, number> = {};
    const projectCounts: Record<string, number> = {};
    const laneCounts: Record<string, number> = {};
    for (const run of runs ?? []) {
      stateCounts[run.state] = (stateCounts[run.state] ?? 0) + 1;
      projectCounts[run.projectId] = (projectCounts[run.projectId] ?? 0) + 1;
      const laneKey = factoryLaneKey(run.projectId, run.lane);
      laneCounts[laneKey] = (laneCounts[laneKey] ?? 0) + 1;
    }
    // A picked project stays an option even without runs: the pick comes
    // from the project scope, and the dropdown is where it is undone.
    const projectIds = new Set([...Object.keys(projectCounts), ...selectedProjectIds]);
    const projectOptions = [...projectIds]
      .map((id) => ({ value: id, label: projectNameById.get(id) ?? id }))
      .sort((a, b) => a.label.localeCompare(b.label));
    const laneOptions = factoryLaneOptions(lanes ?? [], runs ?? [], projectNameById);
    return { stateCounts, projectCounts, projectOptions, laneCounts, laneOptions };
  }, [runs, lanes, projectNameById, selectedProjectIds]);
}

interface ToolbarProps {
  search: string;
  onSearchChange: (search: string) => void;
  caseSensitive: boolean;
  onCaseSensitiveChange: (caseSensitive: boolean) => void;
  stateFilter: Set<string>;
  onStateFilterChange: (states: Set<string>) => void;
  projectFilter: Set<string>;
  onProjectFilterChange: (projectIds: Set<string>) => void;
  laneFilter: Set<string>;
  onLaneFilterChange: (lanes: Set<string>) => void;
  onClearFilters: () => void;
  /** The projects that have runs, by name. */
  projectOptions: { value: string; label: string }[];
  projectCounts: Record<string, number>;
  /** The lane filter's options: one per project and lane (D10). */
  laneOptions: FactoryLaneOption[];
  laneCounts: Record<string, number>;
  /** How many runs the filters keep, of how many. */
  shown: number;
  total: number;
  stateCounts: Record<string, number>;
  activeOnly: boolean;
  onActiveOnlyChange: (activeOnly: boolean) => void;
  layout: FactoryViewLayout;
  onLayoutChange: (layout: FactoryViewLayout) => void;
  /** Every listed run, unfiltered: what the queue controls act on. */
  runs: readonly FactoryQueueRun[];
}

function FactoryQueueSearch({
  search,
  onSearchChange,
  caseSensitive,
  onCaseSensitiveChange,
  shown,
  total,
}: Pick<
  ToolbarProps,
  'search' | 'onSearchChange' | 'caseSensitive' | 'onCaseSensitiveChange' | 'shown' | 'total'
>) {
  const { t } = useTranslation();
  const searching = search.trim() !== '';
  return (
    <SearchBar
      query={search}
      onQueryChange={onSearchChange}
      totalMatches={shown}
      resultLabel={searching ? `${shown}/${total}` : ''}
      caseSensitive={caseSensitive}
      onCaseSensitiveChange={onCaseSensitiveChange}
      onClose={search ? () => onSearchChange('') : undefined}
      autoFocus={false}
      placeholder={t('factoryView.searchPlaceholder', 'Filter by issue, project, lane or step')}
      testIdPrefix="factory-view-search"
      variant="outline"
      className="h-7 w-72 shrink-0"
    />
  );
}

function FactoryQueueFilters({
  stateFilter,
  onStateFilterChange,
  laneFilter,
  onLaneFilterChange,
  laneOptions,
  laneCounts,
  stateCounts,
}: Pick<
  ToolbarProps,
  | 'stateFilter'
  | 'onStateFilterChange'
  | 'laneFilter'
  | 'onLaneFilterChange'
  | 'laneOptions'
  | 'laneCounts'
  | 'stateCounts'
>) {
  const { t } = useTranslation();
  return (
    <>
      <FilterDropdown
        testId="factory-view-status-filter"
        label={t('allThreads.filterStatus')}
        options={STATE_ORDER.map((state) => ({
          value: state,
          label: factoryRunStateLabel(t, state),
        }))}
        selected={stateFilter}
        onToggle={(state) => onStateFilterChange(toggled(stateFilter, state))}
        counts={stateCounts}
      />
      <FactoryLaneFilter
        lanes={laneOptions}
        selected={laneFilter}
        onToggle={(lane) => onLaneFilterChange(toggled(laneFilter, lane))}
        counts={laneCounts}
      />
    </>
  );
}

function FactoryQueueToolbar(props: ToolbarProps) {
  const { stateFilter, projectFilter, laneFilter } = props;
  return (
    <div className="border-border/50 flex items-center gap-2 border-b px-4 py-2">
      <FactoryQueueSearch {...props} />
      <div className="bg-border h-4 w-px" />
      <FactoryQueueFilters {...props} />
      <FactoryActiveToggle activeOnly={props.activeOnly} onChange={props.onActiveOnlyChange} />
      <ClearFilters
        shown={stateFilter.size > 0 || projectFilter.size > 0 || laneFilter.size > 0}
        onClear={props.onClearFilters}
      />
      <div className="ml-auto flex items-center gap-1">
        <FactoryQueueActions runs={props.runs} projectFilter={projectFilter} />
        {props.layout === 'board' && <FactoryBoardColumnsMenu />}
        <FactoryLayoutToggle layout={props.layout} onChange={props.onLayoutChange} />
      </div>
    </div>
  );
}

/** The view's filters (kept in the URL, so a filtered view can be linked) and the runs they keep. */
function useFactoryQueueFilters(
  runs: FactoryQueueRun[] | undefined,
  projectNameById: ReadonlyMap<string, string>,
) {
  const { filters, layout, update } = useFactoryViewParams();
  const { search, caseSensitive, states, projectIds, lanes, activeOnly } = filters;
  const { scopeProjectIds } = filters;
  // The project scope (global selector) narrows what the view lists; the
  // factory's own project filter applies within it and never moves the scope.
  const scopedRuns = useMemo(
    () =>
      runs &&
      (scopeProjectIds.size === 0
        ? runs
        : runs.filter((run) => scopeProjectIds.has(run.projectId))),
    [runs, scopeProjectIds],
  );
  const filtered = useMemo(
    () =>
      scopedRuns &&
      filterFactoryRuns(scopedRuns, {
        search,
        caseSensitive,
        states,
        projectIds,
        lanes,
        projectNameById,
        activeOnly,
      }),
    [scopedRuns, search, caseSensitive, states, projectIds, lanes, projectNameById, activeOnly],
  );
  const shownProjects = projectIds.size > 0 ? projectIds : scopeProjectIds;
  // The lanes whose cards the board shows: the same scope, project and lane filters as the runs.
  const keepLane = useCallback(
    (lane: FactoryQueueLane) =>
      (shownProjects.size === 0 || shownProjects.has(lane.projectId)) &&
      (lanes.size === 0 || lanes.has(factoryLaneKey(lane.projectId, lane.name))),
    [shownProjects, lanes],
  );
  const toolbar = useMemo(
    () => ({
      search,
      onSearchChange: (value: string) => update({ search: value }),
      caseSensitive,
      onCaseSensitiveChange: (value: boolean) => update({ caseSensitive: value }),
      stateFilter: states,
      onStateFilterChange: (value: Set<string>) => update({ states: value }),
      projectFilter: projectIds,
      onProjectFilterChange: (value: Set<string>) => update({ projectIds: value }),
      laneFilter: lanes,
      onLaneFilterChange: (value: Set<string>) => update({ lanes: value }),
      onClearFilters: () => update({ states: new Set(), projectIds: new Set(), lanes: new Set() }),
      activeOnly,
      onActiveOnlyChange: (value: boolean) => update({ activeOnly: value }),
      layout,
      onLayoutChange: (value: FactoryViewLayout) => update({ layout: value }),
    }),
    [search, caseSensitive, states, projectIds, lanes, activeOnly, layout, update],
  );
  return {
    filtered,
    keepLane,
    toolbar,
    layout,
    scopedRuns,
    projectIds,
    singleProjectId: shownProjects.size === 1 ? [...shownProjects][0]! : null,
    shown: filtered?.length ?? 0,
  };
}

/** The layouts that show runs on a board-like surface, with bulk selection. */
const BOARD_LAYOUTS: ReadonlySet<FactoryViewLayout> = new Set(['board', 'phases', 'stepper']);

type BoardAreaProps = {
  layout: FactoryViewLayout;
  runs: FactoryQueueRun[];
  projectNameById: ReadonlyMap<string, string>;
  now: number;
  singleProjectId: string | null;
  onSelect: (run: FactoryQueueRun) => void;
  dependencies: ReturnType<typeof factoryRunDependencies>;
  picked: ReturnType<typeof useFactoryRunSelection>;
  /** The lanes the board shows a card for when they are in delivery (openspec factory-delivery). */
  lanes: FactoryQueueLane[];
};

/** The board, or one of the experimental layouts compared against it (phases, stepper). */
function FactoryBoardArea({ layout, picked, singleProjectId, lanes, ...shared }: BoardAreaProps) {
  const selection = { selectedIds: picked.selectedIds, onToggleSelected: picked.toggle };
  let surface;
  switch (layout) {
    case 'stepper':
      surface = <FactoryStepperList {...shared} />;
      break;
    case 'phases':
      surface = <FactoryPhasesBoard {...shared} {...selection} />;
      break;
    default:
      surface = (
        <FactoryBoard {...shared} {...selection} lanes={lanes} singleProjectId={singleProjectId} />
      );
  }
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {surface}
      <FactoryBulkActions runs={picked.selectedRuns} onClear={picked.clear} />
    </div>
  );
}

/** What the view shows under its toolbar: the board or the list, and the open run's panel. */
function FactoryQueueContent({
  runs,
  lanes,
  filtered,
  layout,
  projectNameById,
  now,
  singleProjectId,
}: {
  runs: FactoryQueueRun[] | undefined;
  /** The lanes the board shows a card for when they are in delivery. */
  lanes: FactoryQueueLane[];
  filtered: FactoryQueueRun[] | undefined;
  layout: FactoryViewLayout;
  projectNameById: ReadonlyMap<string, string>;
  now: number;
  singleProjectId: string | null;
}) {
  const selection = useSelectedFactoryRun(runs);
  const dependencies = useMemo(() => factoryRunDependencies(runs ?? []), [runs]);
  const boardRuns = BOARD_LAYOUTS.has(layout) && (runs?.length ?? 0) > 0 ? filtered : undefined;
  const selectedProject = selection.run ? projectNameById.get(selection.run.projectId) : undefined;
  const picked = useFactoryRunSelection(boardRuns);
  return (
    <>
      {layout === 'analytics' ? (
        <FactoryAnalytics
          runs={runs}
          filtered={filtered}
          now={now}
          singleProjectId={singleProjectId}
          projectNameById={projectNameById}
        />
      ) : boardRuns ? (
        <FactoryBoardArea
          layout={layout}
          runs={boardRuns}
          lanes={lanes}
          projectNameById={projectNameById}
          now={now}
          singleProjectId={singleProjectId}
          onSelect={selection.select}
          dependencies={dependencies}
          picked={picked}
        />
      ) : (
        <FactoryQueueBody
          runs={filtered}
          projectNameById={projectNameById}
          now={now}
          onSelect={selection.select}
        />
      )}
      <FactoryRunDetail
        run={selection.run}
        projectName={selectedProject}
        onClose={selection.close}
        dependencies={dependencies}
        onSelect={selection.select}
      />
    </>
  );
}

export function FactoryQueueView() {
  const runs = useFactoryQueueRuns();
  const lanes = useFactoryQueueLanes();
  const projects = useProjects();
  const now = useMinuteTick();

  const projectNameById = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );
  const { filtered, keepLane, toolbar, layout, scopedRuns, projectIds, singleProjectId, shown } =
    useFactoryQueueFilters(runs, projectNameById);
  const boardLanes = useMemo(() => (lanes ?? []).filter(keepLane), [lanes, keepLane]);
  const counts = useFactoryQueueCounts(scopedRuns, lanes, projectNameById, projectIds);
  // The incident banners and the queue controls follow the project scope like
  // the runs do: no project picked is every project.
  const all = scopedRuns ?? [];

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col" data-testid="factory-view">
      <FactoryQueueHeader projects={projects} />
      <FactoryIncidentBanners runs={all} projectId={singleProjectId} />
      <FactoryQueueToolbar {...toolbar} {...counts} runs={all} shown={shown} total={all.length} />
      <FactoryQueueContent
        runs={runs}
        lanes={boardLanes}
        filtered={filtered}
        layout={layout}
        projectNameById={projectNameById}
        now={now}
        singleProjectId={singleProjectId}
      />
    </div>
  );
}
