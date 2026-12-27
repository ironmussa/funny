/**
 * EXPERIMENT (compare with FactoryBoard): a Stopped column, then five phase
 * columns, Queue · Build · Verify · Land · Done. Stopped holds every run that
 * needs a person or waits, whatever phase it stopped in: its card
 * (`FactoryPhaseCard`) is labelled Needs you or Waiting and says the stage and
 * why. The phases hold the runs that move. Stopped filters by Needs you and
 * Waiting, a phase of several stages (Build, Verify) by stage, from its header. Every
 * column shows the latest first, by the time its cards show (`compareFactoryRunsLatestFirst`).
 */
import { type ReactNode, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { FactoryRunReplacement } from '@/components/thread/FactoryRunControls';
import { Button } from '@/components/ui/button';
import { LabelBadge } from '@/components/ui/label-badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { FactoryQueueRun } from '@/lib/api/factory';
import { cn } from '@/lib/utils';

import { factoryRunReplacements } from './board-columns';
import { FactoryNowContext } from './factory-now';
import { useFactoryPhaseTitles } from './factory-phase-titles';
import { FactoryPhaseCard } from './FactoryPhaseCard';
import type { FactoryRunDependencyLookup } from './run-dependencies';
import {
  FACTORY_RUN_PHASES,
  type FactoryRunPhase,
  type FactoryRunPlacement,
  type FactoryRunStage,
  compareFactoryRunsLatestFirst,
  layoutFactoryPhaseColumns,
  stagesOfPhase,
} from './run-phases';

/** Cards a list shows before its "show more". */
const CELL_PAGE = 50;

interface Props {
  runs: FactoryQueueRun[];
  projectNameById: ReadonlyMap<string, string>;
  now: number;
  onSelect: (run: FactoryQueueRun) => void;
  dependencies?: FactoryRunDependencyLookup;
  selectedIds?: ReadonlySet<string>;
  onToggleSelected?: (runId: string) => void;
}

/** A column's filter chips, beside its title: none on means all of them. */
function FilterChips<K extends string>({
  testKey,
  options,
  active,
  onToggle,
}: {
  testKey: string;
  options: readonly { id: K; label: string; count: number }[];
  active: ReadonlySet<K>;
  onToggle: (id: K) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1" data-testid={`factory-phases-filters-${testKey}`}>
      {options.map(({ id, label, count }) => (
        <LabelBadge
          key={id}
          tone="neutral"
          interactive
          active={active.has(id)}
          role="button"
          tabIndex={0}
          aria-pressed={active.has(id)}
          onClick={() => onToggle(id)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onToggle(id);
            }
          }}
          data-testid={`factory-phases-filter-${testKey}-${id}`}
        >
          {label} ({count})
        </LabelBadge>
      ))}
    </div>
  );
}

/** A set with `id` added, or removed when it was there. */
function toggled<K>(set: ReadonlySet<K> | undefined, id: K): Set<K> {
  const next = new Set(set);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

type CardListProps = Omit<Props, 'runs'> & {
  /** The test id's key: a phase, or `stopped`. */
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
    <div className="flex min-w-0 flex-col gap-1.5" data-testid={`factory-phases-list-${testKey}`}>
      {cards.slice(0, limit).map((run) => (
        <FactoryPhaseCard
          key={run.id}
          run={run}
          place={placement.get(run.id)!}
          projectName={rest.projectNameById.get(run.projectId) ?? run.projectId}
          onSelect={rest.onSelect}
          dependencies={rest.dependencies}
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
type StoppedGroup = (typeof STOPPED_GROUPS)[number];
const NO_GROUPS: ReadonlySet<StoppedGroup> = new Set();

/** A column's header: its title and count (its meaning in the tooltip), then its filters beside them. */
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
      // The filters beside the title; under it only when they do not fit.
      className="bg-secondary/40 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-t-lg px-3 py-2"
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
  // Kept while the runs are: the cards are memoized on their place and replacement.
  const {
    stopped,
    phases: allPhases,
    placement,
  } = useMemo(() => layoutFactoryPhaseColumns(runs), [runs]);
  const [stageFilter, setStageFilter] = useState<
    Partial<Record<FactoryRunPhase, ReadonlySet<FactoryRunStage>>>
  >({});
  const toggleStage = (phase: FactoryRunPhase, stage: FactoryRunStage) =>
    setStageFilter((current) => ({ ...current, [phase]: toggled(current[phase], stage) }));
  const [stoppedFilter, setStoppedFilter] = useState<ReadonlySet<StoppedGroup>>(NO_GROUPS);
  // Needs you and Waiting together, the latest first; a filter keeps the groups it names.
  const stoppedCards = STOPPED_GROUPS.flatMap((group) =>
    stoppedFilter.size === 0 || stoppedFilter.has(group) ? stopped[group] : [],
  ).sort(compareFactoryRunsLatestFirst);
  const stageCounts = (phase: FactoryRunPhase) => {
    const counts = new Map<FactoryRunStage, number>();
    for (const run of allPhases[phase]) {
      const stage = placement.get(run.id)!.stage;
      counts.set(stage, (counts.get(stage) ?? 0) + 1);
    }
    return counts;
  };
  const phases = filterPhasesByStage(allPhases, placement, stageFilter);
  const replacements = useMemo(() => factoryRunReplacements(runs), [runs]);
  const listProps = { placement, replacements, ...rest };
  return (
    <FactoryNowContext value={rest.now}>
      <div
        className="flex min-h-0 flex-1 flex-col overflow-x-auto overflow-y-hidden p-3"
        data-testid="factory-phases-board"
      >
        <div className={cn(GRID, 'min-h-0 min-w-[86rem] flex-1')}>
          <ColumnHeader
            id="stopped"
            title={titles.stopped}
            detail={titles.stoppedDetail}
            count={stoppedCards.length}
          >
            <FilterChips
              testKey="stopped"
              options={STOPPED_GROUPS.map((group) => ({
                id: group,
                label: titles.attention[group],
                count: stopped[group].length,
              }))}
              active={stoppedFilter}
              onToggle={(group) => setStoppedFilter((current) => toggled(current, group))}
            />
          </ColumnHeader>
          {FACTORY_RUN_PHASES.map((phase) => (
            <ColumnHeader
              key={phase}
              id={phase}
              title={titles.phase[phase]}
              detail={titles.phaseDetail[phase]}
              count={phases[phase].length}
            >
              {stagesOfPhase(phase).length > 1 && (
                <FilterChips
                  testKey={phase}
                  options={stagesOfPhase(phase).map((stage) => ({
                    id: stage,
                    label: titles.stage[stage],
                    count: stageCounts(phase).get(stage) ?? 0,
                  }))}
                  active={stageFilter[phase] ?? NO_STAGES}
                  onToggle={(stage) => toggleStage(phase, stage)}
                />
              )}
            </ColumnHeader>
          ))}
          <div className={cn(BODY, 'p-2')} data-testid="factory-phases-column-stopped">
            <CardList testKey="stopped" cards={stoppedCards} {...listProps} />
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
    </FactoryNowContext>
  );
}
