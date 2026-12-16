import type { FactoryQueueLane } from '@funny/shared/contracts/factory';
/**
 * The factory view's board layout (openspec factory-pipeline-board): one
 * column per pipeline stage, each run placed by its state. Read-only: a run
 * changes column only when the server changes its state.
 */
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { BoardColumn } from '@/components/board/BoardColumn';
import { LoadMoreSentinel } from '@/components/LoadMoreSentinel';
import type { FactoryRunReplacement } from '@/components/thread/FactoryRunControls';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useFactorySettings } from '@/data/factory/hooks';
import type { FactoryQueueRun } from '@/lib/api/factory';
import { useFactoryViewStore } from '@/stores/factory-view-store';

import {
  FACTORY_BOARD_COLUMNS,
  type FactoryBoardColumnId,
  factoryLaneDeliveryCards,
  type FactoryLaneDeliveryCard,
  factoryRunReplacements,
  layoutFactoryBoard,
} from './board-columns';
import { FactoryNowContext } from './factory-now';
import { FactoryRunCard } from './FactoryRunCard';
import { LaneDeliveryCard } from './LaneDeliveryCard';
import type { FactoryRunDependencyLookup } from './run-dependencies';
import { stageMedians } from './step-timings';
import { StageMedian } from './StepTimeBadges';

/** No lane, and no lane card: stable defaults. */
const NO_LANES: FactoryQueueLane[] = [];
const NO_LANE_CARDS: FactoryLaneDeliveryCard<FactoryQueueRun, FactoryQueueLane>[] = [];

/** Cards a column adds each time its end scrolls into view. */
const PAGE = 50;

/** The flow node whose limit a column shows (the built-in flows' ids). */
const LIMIT_NODE: Partial<Record<FactoryBoardColumnId, string>> = {
  implementing: 'implement',
  review: 'review',
};

/** The project's limit for a column, when the view shows one project. */
function StageLimit({
  projectId,
  column,
  count,
}: {
  projectId: string;
  column: FactoryBoardColumnId;
  count: number;
}) {
  const { t } = useTranslation();
  const settings = useFactorySettings(projectId);
  if (!settings) return null;
  if (column === 'merge') {
    return (
      <span className="text-muted-foreground text-xs" data-testid={`factory-board-limit-${column}`}>
        {t('factoryBoard.limit.merge', '1 at a time per repository')}
      </span>
    );
  }
  const node = LIMIT_NODE[column];
  if (!node) return null;
  const limit = settings.stageLimits[node] ?? settings.maxConcurrent;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="text-muted-foreground text-xs"
          data-testid={`factory-board-limit-${column}`}
        >
          {count}/{limit}
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {node in settings.stageLimits
          ? t('factoryBoard.limit.stage', 'Stage limit of "{{node}}"', { node })
          : t('factoryBoard.limit.max', "The factory's maximum concurrent runs")}
      </TooltipContent>
    </Tooltip>
  );
}

/** The Done column's title: it folds the column away. */
function DoneTitle({
  title,
  collapsed,
  onToggle,
}: {
  title: string;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="flex items-center gap-1"
          onClick={onToggle}
          aria-expanded={!collapsed}
          data-testid="factory-board-done-toggle"
        >
          <Chevron className="icon-xs" />
          {title}
        </button>
      </TooltipTrigger>
      <TooltipContent>
        {collapsed
          ? t('factoryBoard.doneExpand', 'Expand the Done column')
          : t('factoryBoard.doneCollapse', 'Collapse the Done column')}
      </TooltipContent>
    </Tooltip>
  );
}

interface ColumnProps {
  id: FactoryBoardColumnId;
  title: string;
  cards: FactoryQueueRun[];
  projectNameById: ReadonlyMap<string, string>;
  singleProjectId: string | null;
  /** The median time in this stage over the last week, when measured. */
  medianMs: number | undefined;
  /** Opens the run's detail panel. */
  onSelect: (run: FactoryQueueRun) => void;
  dependencies?: FactoryRunDependencyLookup;
  /** The newer run of the same issue that replaced each replaced run. */
  replacements: ReadonlyMap<string, FactoryRunReplacement>;
  /** The runs picked for a bulk action. */
  selectedIds?: ReadonlySet<string>;
  /** Picks or unpicks a run; absent, the cards have no checkbox. */
  onToggleSelected?: (runId: string) => void;
  /** Delivery only: one card per lane in delivery, before the runs. */
  laneCards?: FactoryLaneDeliveryCard<FactoryQueueRun, FactoryQueueLane>[];
}

/** What a column header shows after its count: the stage's median and its limit. */
function StageHeaderExtra({
  id,
  count,
  medianMs,
  singleProjectId,
}: Pick<ColumnProps, 'id' | 'medianMs' | 'singleProjectId'> & {
  count: number;
}) {
  const limitProject = id === 'merge' || id in LIMIT_NODE ? singleProjectId : null;
  return (
    <>
      <StageMedian column={id} medianMs={medianMs} />
      {limitProject && <StageLimit projectId={limitProject} column={id} count={count} />}
    </>
  );
}

/** One stage column: its cards a page at a time as it scrolls, its limit, and for Done the fold. */
function FactoryBoardStage({
  id,
  title,
  cards,
  projectNameById,
  singleProjectId,
  medianMs,
  onSelect,
  dependencies,
  replacements,
  selectedIds,
  onToggleSelected,
  laneCards = NO_LANE_CARDS,
}: ColumnProps) {
  const { t } = useTranslation();
  const [limit, setLimit] = useState(PAGE);
  const [doneCollapsed, setDoneCollapsed] = useState(false);
  const isDone = id === 'done';
  const collapsed = isDone && doneCollapsed;
  const visible = cards.slice(0, limit);
  const card = (run: FactoryQueueRun) => (
    <FactoryRunCard
      key={run.id}
      run={run}
      projectName={projectNameById.get(run.projectId)}
      onSelect={onSelect}
      dependencies={dependencies}
      replacedBy={replacements.get(run.id)}
      selected={selectedIds?.has(run.id) ?? false}
      selecting={(selectedIds?.size ?? 0) > 0}
      onToggleSelected={onToggleSelected}
    />
  );
  // A lane card counts once, whatever runs it holds (openspec factory-delivery).
  const count = cards.length + laneCards.length;
  const doneTitle = (
    <DoneTitle
      title={title}
      collapsed={collapsed}
      onToggle={() => setDoneCollapsed((value) => !value)}
    />
  );
  return (
    <BoardColumn
      testId={`factory-board-column-${id}`}
      title={isDone ? doneTitle : title}
      count={count}
      collapsed={collapsed}
      className={collapsed ? 'w-auto min-w-0 self-start' : undefined}
      emptyTitle={t('factoryBoard.emptyColumn', 'No runs here')}
      headerExtra={
        <StageHeaderExtra
          id={id}
          count={count}
          medianMs={medianMs}
          singleProjectId={singleProjectId}
        />
      }
    >
      {laneCards.map(({ lane, runs }) => (
        <LaneDeliveryCard
          key={`${lane.projectId}:${lane.name}`}
          lane={lane}
          runs={runs}
          projectName={projectNameById.get(lane.projectId)}
          renderRun={card}
        />
      ))}
      {visible.map(card)}
      <LoadMoreSentinel
        hasMore={cards.length > limit}
        itemCount={visible.length}
        onLoadMore={() => setLimit((value) => value + PAGE)}
        testId={`factory-board-more-${id}`}
        className="py-0"
      />
    </BoardColumn>
  );
}

interface Props {
  runs: FactoryQueueRun[];
  /**
   * The caller's lanes: a lane the server marks as in delivery gets a card in
   * Delivery holding its merged runs (openspec factory-delivery).
   */
  lanes?: FactoryQueueLane[];
  projectNameById: ReadonlyMap<string, string>;
  now: number;
  /** The one project the view is filtered to: its limits show in the headers. */
  singleProjectId: string | null;
  /** Opens the run's detail panel. */
  onSelect: (run: FactoryQueueRun) => void;
  /** How every listed run (not only the shown ones) holds the others back. */
  dependencies?: FactoryRunDependencyLookup;
  selectedIds?: ReadonlySet<string>;
  onToggleSelected?: (runId: string) => void;
}

/** Each board column's title, shared by the board and its column picker. */
export function useFactoryBoardColumnTitles(): Record<FactoryBoardColumnId, string> {
  const { t } = useTranslation();
  return {
    queue: t('factoryBoard.column.queue', 'Queue'),
    triage: t('factoryBoard.column.triage', 'Triage'),
    implementing: t('factoryBoard.column.implementing', 'Implementing'),
    pr: t('factoryBoard.column.pr', 'PR · Proof · CI'),
    review: t('factoryBoard.column.review', 'Review'),
    merge: t('factoryBoard.column.merge', 'Merging'),
    delivery: t('factoryBoard.column.delivery', 'Delivery'),
    needs_person: t('factoryBoard.column.needsPerson', 'Needs a person'),
    on_hold: t('factoryBoard.column.onHold', 'On hold'),
    done: t('factoryBoard.column.done', 'Done'),
  };
}

export function FactoryBoard({ runs, lanes = NO_LANES, now, ...rest }: Props) {
  const columns = layoutFactoryBoard(runs, lanes);
  const laneCards = factoryLaneDeliveryCards(runs, lanes);
  const medians = stageMedians(runs, now);
  const replacements = useMemo(() => factoryRunReplacements(runs), [runs]);
  const titles = useFactoryBoardColumnTitles();
  const hidden = useFactoryViewStore((state) => state.hiddenColumns);
  return (
    // The time labels read `now` here; the memoized cards do not take it (factory-now.tsx).
    <FactoryNowContext value={now}>
      <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-3" data-testid="factory-board">
        {FACTORY_BOARD_COLUMNS.filter((id) => !hidden.includes(id)).map((id) => (
          <FactoryBoardStage
            key={id}
            id={id}
            title={titles[id]}
            cards={columns[id]}
            medianMs={medians[id]}
            replacements={replacements}
            laneCards={id === 'delivery' ? laneCards : undefined}
            {...rest}
          />
        ))}
      </div>
    </FactoryNowContext>
  );
}
