/**
 * EXPERIMENT (compare with FactoryBoard): five phase columns, Queue · Build ·
 * Verify · Land · Done, by three attention rows, Needs you · Moving · Waiting.
 * A blocked run stays in the phase it stopped in; its card (`FactoryPhaseCard`)
 * says the exact stage and why it stopped. A phase of several stages (Build,
 * Verify) filters its runs by stage from its header. Each cell keeps its own
 * order, what asks for attention on top (`layoutFactoryPhases`).
 */
import { CircleAlert } from 'lucide-react';
import { useState } from 'react';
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
  FACTORY_RUN_ATTENTIONS,
  FACTORY_RUN_PHASES,
  type FactoryRunAttention,
  type FactoryRunPhase,
  type FactoryRunPlacement,
  type FactoryRunStage,
  layoutFactoryPhases,
  stagesOfPhase,
} from './run-phases';

/** Cards a cell shows before its "show more". */
const CELL_PAGE = 12;

const ROW_TONE: Record<FactoryRunAttention, string> = {
  needs_you: 'border-l-status-warning',
  moving: 'border-l-primary/40',
  waiting: 'border-l-muted-foreground/40 bg-muted/30',
};

/**
 * How a row takes the board's height: Needs you and Waiting show their cards
 * (up to 40% each, then they scroll), Moving gets the rest. An empty row keeps
 * only its label.
 */
function rowSize(row: FactoryRunAttention, empty: boolean): string {
  if (row === 'moving') return 'min-h-32 flex-1 basis-0';
  return empty ? 'shrink-0' : 'shrink-0 max-h-[40%]';
}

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

function PhaseCell({
  attention,
  phase,
  cards,
  placement,
  replacements,
  ...rest
}: Omit<Props, 'runs'> & {
  attention: FactoryRunAttention;
  phase: FactoryRunPhase;
  cards: FactoryQueueRun[];
  placement: ReadonlyMap<string, FactoryRunPlacement>;
  replacements: ReadonlyMap<string, FactoryRunReplacement>;
}) {
  const { t } = useTranslation();
  const [limit, setLimit] = useState(CELL_PAGE);
  const visible = cards.slice(0, limit);
  return (
    <div
      className="flex min-h-0 min-w-0 flex-col gap-2 overflow-y-auto p-2"
      data-testid={`factory-phases-cell-${attention}-${phase}`}
    >
      {visible.map((run) => (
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
          data-testid={`factory-phases-more-${attention}-${phase}`}
        >
          {t('factoryPhases.showMore', 'Show {{count}} more', { count: cards.length - limit })}
        </Button>
      )}
    </div>
  );
}

/**
 * The label column and the five phase columns, sharing the board's width so
 * all of them fit; below 14rem a column, the board scrolls sideways instead.
 */
const GRID_COLUMNS = 'grid grid-cols-[9rem_repeat(5,minmax(14rem,1fr))] gap-x-2';

const NO_STAGES: ReadonlySet<FactoryRunStage> = new Set();

type PhaseRow<R> = Record<FactoryRunPhase, R[]>;

/** The grid with each phase narrowed to its chosen stages; a phase with none chosen keeps all. */
function filterGridByStage<R extends FactoryQueueRun>(
  grid: Record<FactoryRunAttention, PhaseRow<R>>,
  placement: ReadonlyMap<string, FactoryRunPlacement>,
  filter: Partial<Record<FactoryRunPhase, ReadonlySet<FactoryRunStage>>>,
): Record<FactoryRunAttention, PhaseRow<R>> {
  const cell = (row: PhaseRow<R>, phase: FactoryRunPhase): R[] => {
    const chosen = filter[phase];
    if (!chosen || chosen.size === 0) return row[phase];
    return row[phase].filter((run) => chosen.has(placement.get(run.id)!.stage));
  };
  const narrow = (row: PhaseRow<R>): PhaseRow<R> => ({
    queue: cell(row, 'queue'),
    build: cell(row, 'build'),
    verify: cell(row, 'verify'),
    land: cell(row, 'land'),
    done: cell(row, 'done'),
  });
  return {
    needs_you: narrow(grid.needs_you),
    moving: narrow(grid.moving),
    waiting: narrow(grid.waiting),
  };
}

export function FactoryPhasesBoard({ runs, ...rest }: Props) {
  const titles = useFactoryPhaseTitles();
  const { grid: fullGrid, placement } = layoutFactoryPhases(runs);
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
    for (const row of FACTORY_RUN_ATTENTIONS) {
      for (const run of fullGrid[row][phase]) {
        const stage = placement.get(run.id)!.stage;
        counts.set(stage, (counts.get(stage) ?? 0) + 1);
      }
    }
    return counts;
  };
  const grid = filterGridByStage(fullGrid, placement, stageFilter);
  const replacements = factoryRunReplacements(runs);
  const phaseTotal = (phase: FactoryRunPhase) =>
    FACTORY_RUN_ATTENTIONS.reduce((sum, row) => sum + grid[row][phase].length, 0);
  const rowTotal = (row: FactoryRunAttention) =>
    FACTORY_RUN_PHASES.reduce((sum, phase) => sum + grid[row][phase].length, 0);
  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-x-auto overflow-y-hidden p-3"
      data-testid="factory-phases-board"
    >
      {/* The three rows always fit the height: each cell scrolls its own cards. */}
      <div className="flex min-h-0 min-w-[82rem] flex-1 flex-col">
        {/* Header row (the transparent left border lines it up with the rows') */}
        {/* The header and the label column share a tone apart from the cards' cells. */}
        <div
          className={cn(
            GRID_COLUMNS,
            'bg-secondary/40 shrink-0 rounded-t-md border-b border-l-4 border-l-transparent',
          )}
        >
          <div />
          {FACTORY_RUN_PHASES.map((phase) => (
            <Tooltip key={phase}>
              <TooltipTrigger asChild>
                <div
                  className="flex flex-col gap-1.5 px-2 py-2"
                  data-testid={`factory-phases-header-${phase}`}
                >
                  <div className="flex items-baseline gap-2 text-sm font-medium">
                    {titles.phase[phase]}
                    <span className="text-muted-foreground text-xs tabular-nums">
                      ({phaseTotal(phase)})
                    </span>
                  </div>
                  {stagesOfPhase(phase).length > 1 && (
                    <StageFilters
                      phase={phase}
                      counts={stageCounts(phase)}
                      active={stageFilter[phase] ?? NO_STAGES}
                      onToggle={(stage) => toggleStage(phase, stage)}
                    />
                  )}
                </div>
              </TooltipTrigger>
              <TooltipContent>{titles.phaseDetail[phase]}</TooltipContent>
            </Tooltip>
          ))}
        </div>
        {/* One row per attention */}
        {FACTORY_RUN_ATTENTIONS.map((row) => {
          const empty = rowTotal(row) === 0;
          // Needs you is there only when a run needs a person.
          if (row === 'needs_you' && empty) return null;
          return (
            <div
              key={row}
              className={cn(
                GRID_COLUMNS,
                'grid-rows-[minmax(0,1fr)] overflow-hidden border-b border-l-4',
                rowSize(row, empty),
                ROW_TONE[row],
              )}
              data-testid={`factory-phases-row-${row}`}
            >
              <div className="bg-secondary/40 flex flex-col gap-0.5 border-r px-2 py-2">
                {/* What the row means is in the title's tooltip. */}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span
                      className="flex w-fit items-center gap-1 text-sm font-medium whitespace-nowrap"
                      data-testid={`factory-phases-row-title-${row}`}
                    >
                      {row === 'needs_you' && (
                        <CircleAlert
                          className="icon-sm text-status-warning shrink-0"
                          aria-hidden
                          data-testid="factory-phases-needs-you-icon"
                        />
                      )}
                      {titles.attention[row]}
                      <span className="text-muted-foreground text-xs font-normal tabular-nums">
                        ({rowTotal(row)})
                      </span>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="right">{titles.attentionDetail[row]}</TooltipContent>
                </Tooltip>
              </div>
              {FACTORY_RUN_PHASES.map((phase) => (
                <PhaseCell
                  key={phase}
                  attention={row}
                  phase={phase}
                  cards={grid[row][phase]}
                  placement={placement}
                  replacements={replacements}
                  {...rest}
                />
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
