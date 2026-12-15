/**
 * EXPERIMENT (compare with FactoryBoard): a Stopped column, then five phase
 * columns, Queue · Build · Verify · Land · Done. Stopped holds every run that
 * needs a person (on top, with the important icon) or waits, whatever phase it
 * stopped in: its card (`FactoryPhaseCard`) says the stage and why. The phases
 * hold the runs that move; one of several stages (Build, Verify) filters its
 * runs by stage from its header. Each list keeps its own order, what asks for
 * attention on top (`layoutFactoryPhaseColumns`).
 */
import { CircleAlert } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { FactoryRunReplacement } from '@/components/thread/FactoryRunControls';
import { Button } from '@/components/ui/button';
import { LabelBadge } from '@/components/ui/label-badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { FactoryQueueRun } from '@/lib/api/factory';
import { cn } from '@/lib/utils';

import { factoryRunReplacements } from './board-columns';
import { useFactoryPhaseTitles } from './factory-phase-titles';
import { FactoryPhaseCard } from './FactoryPhaseCard';
import type { FactoryRunDependencyLookup } from './run-dependencies';
import {
  FACTORY_RUN_PHASES,
  type FactoryRunPhase,
  type FactoryRunPlacement,
  type FactoryRunStage,
  type FactoryStoppedRuns,
  layoutFactoryPhaseColumns,
  stagesOfPhase,
} from './run-phases';

/** Cards a list shows before its "show more". */
const CELL_PAGE = 12;

interface Props {
  runs: FactoryQueueRun[];
  projectNameById: ReadonlyMap<string, string>;
  now: number;
  onSelect: (run: FactoryQueueRun) => void;
  dependencies?: FactoryRunDependencyLookup;
  selectedIds?: ReadonlySet<string>;
  onToggleSelected?: (runId: string) => void;
}

/** A phase's stage filters, under its header: none on means every stage. */
function StageFilters({
  phase,
  counts,
  active,
  onToggle,
}: {
  phase: FactoryRunPhase;
  counts: ReadonlyMap<FactoryRunStage, number>;
  active: ReadonlySet<FactoryRunStage>;
  onToggle: (stage: FactoryRunStage) => void;
}) {
  const titles = useFactoryPhaseTitles();
  return (
    <div className="flex flex-wrap gap-1" data-testid={`factory-phases-filters-${phase}`}>
      {stagesOfPhase(phase).map((stage) => (
        <LabelBadge
          key={stage}
          tone="neutral"
          interactive
          active={active.has(stage)}
          role="button"
          tabIndex={0}
          aria-pressed={active.has(stage)}
          onClick={() => onToggle(stage)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onToggle(stage);
            }
          }}
          data-testid={`factory-phases-filter-${phase}-${stage}`}
        >
          {titles.stage[stage]} ({counts.get(stage) ?? 0})
        </LabelBadge>
      ))}
    </div>
  );
}

type CardListProps = Omit<Props, 'runs'> & {
  /** The test id's key: a phase, or a group of the Stopped column. */
  testKey: string;
  cards: FactoryQueueRun[];
  placement: ReadonlyMap<string, FactoryRunPlacement>;
  replacements: ReadonlyMap<string, FactoryRunReplacement>;
};

/** A list of cards and its "show more"; the column around it scrolls. */
function CardList({ testKey, cards, placement, replacements, ...rest }: CardListProps) {
  const { t } = useTranslation();
  const [limit, setLimit] = useState(CELL_PAGE);
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid={`factory-phases-list-${testKey}`}>
      {cards.slice(0, limit).map((run) => (
        <FactoryPhaseCard
          key={run.id}
          run={run}
          place={placement.get(run.id)!}
          now={rest.now}
          onSelect={rest.onSelect}
          replacedBy={replacements.get(run.id)}
          selected={rest.selectedIds?.has(run.id) ?? false}
          selecting={(rest.selectedIds?.size ?? 0) > 0}
          onToggleSelected={rest.onToggleSelected}
        />
      ))}
      {cards.length > limit && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setLimit((value) => value + CELL_PAGE)}
          data-testid={`factory-phases-more-${testKey}`}
        >
          {t('factoryPhases.showMore', 'Show {{count}} more', { count: cards.length - limit })}
        </Button>
      )}
    </div>
  );
}

const STOPPED_GROUPS = ['needs_you', 'waiting'] as const;

/**
 * The Stopped column's body: Needs you (with the important icon) above
 * Waiting, each the longest there first; an empty group is not shown.
 */
function StoppedColumn({
  stopped,
  ...rest
}: Omit<CardListProps, 'testKey' | 'cards'> & { stopped: FactoryStoppedRuns<FactoryQueueRun> }) {
  const titles = useFactoryPhaseTitles();
  return (
    <div
      className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto p-2"
      data-testid="factory-phases-column-stopped"
    >
      {STOPPED_GROUPS.map((group) =>
        stopped[group].length === 0 ? null : (
          <section
            key={group}
            className="flex flex-col gap-2"
            data-testid={`factory-phases-group-${group}`}
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="flex w-fit items-center gap-1 px-1 text-xs font-medium whitespace-nowrap">
                  {group === 'needs_you' && (
                    <CircleAlert
                      className="icon-sm text-status-warning shrink-0"
                      aria-hidden
                      data-testid="factory-phases-needs-you-icon"
                    />
                  )}
                  {titles.attention[group]}
                  <span className="text-muted-foreground font-normal tabular-nums">
                    ({stopped[group].length})
                  </span>
                </span>
              </TooltipTrigger>
              <TooltipContent side="right">{titles.attentionDetail[group]}</TooltipContent>
            </Tooltip>
            <CardList testKey={group} cards={stopped[group]} {...rest} />
          </section>
        ),
      )}
    </div>
  );
}

/** A column's header: its title and count, its meaning in the tooltip, and what goes under them. */
function ColumnHeader({
  id,
  title,
  detail,
  count,
  children,
}: {
  id: string;
  title: string;
  detail: string;
  count: number;
  children?: ReactNode;
}) {
  return (
    <div
      className="bg-secondary/40 flex flex-col gap-1.5 rounded-t-lg px-3 py-2"
      data-testid={`factory-phases-header-${id}`}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <div className="flex w-fit items-baseline gap-1.5 text-sm font-medium">
            {title}
            <span className="text-muted-foreground text-xs font-normal tabular-nums">
              ({count})
            </span>
          </div>
        </TooltipTrigger>
        <TooltipContent>{detail}</TooltipContent>
      </Tooltip>
      {children}
    </div>
  );
}

/**
 * Six columns sharing the board's width (at least 14rem each, the board
 * scrolls sideways below that), a header row over bodies that each scroll.
 */
const GRID = 'grid grid-cols-[repeat(6,minmax(14rem,1fr))] grid-rows-[auto_minmax(0,1fr)] gap-x-2';

/** A column's body under its header: the column's tone, its own scroll. */
const BODY = 'bg-secondary/20 min-h-0 overflow-y-auto rounded-b-lg';

const NO_STAGES: ReadonlySet<FactoryRunStage> = new Set();

/** Each phase narrowed to its chosen stages; a phase with none chosen keeps all. */
function filterPhasesByStage<R extends FactoryQueueRun>(
  phases: Record<FactoryRunPhase, R[]>,
  placement: ReadonlyMap<string, FactoryRunPlacement>,
  filter: Partial<Record<FactoryRunPhase, ReadonlySet<FactoryRunStage>>>,
): Record<FactoryRunPhase, R[]> {
  const narrow = (phase: FactoryRunPhase): R[] => {
    const chosen = filter[phase];
    if (!chosen || chosen.size === 0) return phases[phase];
    return phases[phase].filter((run) => chosen.has(placement.get(run.id)!.stage));
  };
  return {
    queue: narrow('queue'),
    build: narrow('build'),
    verify: narrow('verify'),
    land: narrow('land'),
    done: narrow('done'),
  };
}

export function FactoryPhasesBoard({ runs, ...rest }: Props) {
  const titles = useFactoryPhaseTitles();
  const { stopped, phases: allPhases, placement } = layoutFactoryPhaseColumns(runs);
  const [stageFilter, setStageFilter] = useState<
    Partial<Record<FactoryRunPhase, ReadonlySet<FactoryRunStage>>>
  >({});
  const toggleStage = (phase: FactoryRunPhase, stage: FactoryRunStage) =>
    setStageFilter((current) => {
      const next = new Set(current[phase]);
      if (next.has(stage)) next.delete(stage);
      else next.add(stage);
      return { ...current, [phase]: next };
    });
  const stageCounts = (phase: FactoryRunPhase) => {
    const counts = new Map<FactoryRunStage, number>();
    for (const run of allPhases[phase]) {
      const stage = placement.get(run.id)!.stage;
      counts.set(stage, (counts.get(stage) ?? 0) + 1);
    }
    return counts;
  };
  const phases = filterPhasesByStage(allPhases, placement, stageFilter);
  const replacements = factoryRunReplacements(runs);
  const listProps = { placement, replacements, ...rest };
  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-x-auto overflow-y-hidden p-3"
      data-testid="factory-phases-board"
    >
      <div className={cn(GRID, 'min-h-0 min-w-[86rem] flex-1')}>
        <ColumnHeader
          id="stopped"
          title={titles.stopped}
          detail={titles.stoppedDetail}
          count={stopped.needs_you.length + stopped.waiting.length}
        />
        {FACTORY_RUN_PHASES.map((phase) => (
          <ColumnHeader
            key={phase}
            id={phase}
            title={titles.phase[phase]}
            detail={titles.phaseDetail[phase]}
            count={phases[phase].length}
          >
            {stagesOfPhase(phase).length > 1 && (
              <StageFilters
                phase={phase}
                counts={stageCounts(phase)}
                active={stageFilter[phase] ?? NO_STAGES}
                onToggle={(stage) => toggleStage(phase, stage)}
              />
            )}
          </ColumnHeader>
        ))}
        <div className={cn(BODY, 'flex flex-col')}>
          <StoppedColumn stopped={stopped} {...listProps} />
        </div>
        {FACTORY_RUN_PHASES.map((phase) => (
          <div
            key={phase}
            className={cn(BODY, 'p-2')}
            data-testid={`factory-phases-column-${phase}`}
          >
            <CardList testKey={phase} cards={phases[phase]} {...listProps} />
          </div>
        ))}
      </div>
    </div>
  );
}
