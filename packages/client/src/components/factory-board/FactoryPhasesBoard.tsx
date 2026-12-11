/**
 * EXPERIMENT (compare with FactoryBoard): five phase columns, Queue · Build ·
 * Verify · Land · Done, by three attention rows, Needs you · Moving · Waiting.
 * A blocked run stays in the phase it stopped in; above its card, the exact
 * stage (and, when blocked, its state) says where.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { FactoryRunReplacement } from '@/components/thread/FactoryRunControls';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { FactoryQueueRun } from '@/lib/api/factory';
import { factoryRunStateLabel } from '@/lib/factory-run-labels';
import { cn } from '@/lib/utils';

import { factoryRunReplacements } from './board-columns';
import { useFactoryPhaseTitles } from './factory-phase-titles';
import { FactoryRunCard } from './FactoryRunCard';
import type { FactoryRunDependencyLookup } from './run-dependencies';
import {
  FACTORY_RUN_ATTENTIONS,
  FACTORY_RUN_PHASES,
  type FactoryRunAttention,
  type FactoryRunPhase,
  type FactoryRunPlacement,
  layoutFactoryPhases,
} from './run-phases';

/** Cards a cell shows before its "show more". */
const CELL_PAGE = 12;

const ROW_TONE: Record<FactoryRunAttention, string> = {
  needs_you: 'border-l-destructive bg-destructive/5',
  moving: 'border-l-primary/40',
  waiting: 'border-l-muted-foreground/40 bg-muted/30',
};

interface Props {
  runs: FactoryQueueRun[];
  projectNameById: ReadonlyMap<string, string>;
  now: number;
  onSelect: (run: FactoryQueueRun) => void;
  dependencies?: FactoryRunDependencyLookup;
  selectedIds?: ReadonlySet<string>;
  onToggleSelected?: (runId: string) => void;
}

function StepLabel({ run, place }: { run: FactoryQueueRun; place: FactoryRunPlacement }) {
  const { t } = useTranslation();
  const titles = useFactoryPhaseTitles();
  const blocked = place.attention !== 'moving';
  return (
    <div
      className={cn(
        'text-2xs flex items-center gap-1 px-1 font-medium uppercase tracking-wide',
        place.attention === 'needs_you' ? 'text-destructive' : 'text-muted-foreground',
      )}
      data-testid={`factory-phases-step-${run.id}`}
    >
      <span>{titles.stage[place.stage]}</span>
      {blocked && <span className="normal-case">· {factoryRunStateLabel(t, run.state)}</span>}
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
      className="flex min-w-0 flex-col gap-2 p-2"
      data-testid={`factory-phases-cell-${attention}-${phase}`}
    >
      {visible.map((run) => (
        <div key={run.id} className="flex flex-col gap-0.5">
          <StepLabel run={run} place={placement.get(run.id)!} />
          <FactoryRunCard
            run={run}
            projectName={rest.projectNameById.get(run.projectId)}
            now={rest.now}
            onSelect={rest.onSelect}
            dependencies={rest.dependencies}
            replacedBy={replacements.get(run.id)}
            selected={rest.selectedIds?.has(run.id) ?? false}
            selecting={(rest.selectedIds?.size ?? 0) > 0}
            onToggleSelected={rest.onToggleSelected}
          />
        </div>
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

export function FactoryPhasesBoard({ runs, ...rest }: Props) {
  const titles = useFactoryPhaseTitles();
  const { grid, placement } = layoutFactoryPhases(runs);
  const replacements = factoryRunReplacements(runs);
  const phaseTotal = (phase: FactoryRunPhase) =>
    FACTORY_RUN_ATTENTIONS.reduce((sum, row) => sum + grid[row][phase].length, 0);
  const rowTotal = (row: FactoryRunAttention) =>
    FACTORY_RUN_PHASES.reduce((sum, phase) => sum + grid[row][phase].length, 0);
  return (
    <div className="min-h-0 flex-1 overflow-auto p-3" data-testid="factory-phases-board">
      <div className="grid min-w-max grid-cols-[7rem_repeat(5,minmax(17rem,1fr))] gap-x-2">
        {/* Header row */}
        <div className="bg-background sticky top-0 z-10" />
        {FACTORY_RUN_PHASES.map((phase) => (
          <Tooltip key={phase}>
            <TooltipTrigger asChild>
              <div
                className="bg-background sticky top-0 z-10 flex items-baseline gap-2 border-b px-2 py-2 text-sm font-medium"
                data-testid={`factory-phases-header-${phase}`}
              >
                {titles.phase[phase]}
                <span className="text-muted-foreground text-xs tabular-nums">
                  {phaseTotal(phase)}
                </span>
              </div>
            </TooltipTrigger>
            <TooltipContent>{titles.phaseDetail[phase]}</TooltipContent>
          </Tooltip>
        ))}
        {/* One row per attention */}
        {FACTORY_RUN_ATTENTIONS.map((row) => {
          const empty = rowTotal(row) === 0;
          return (
            <div
              key={row}
              className={cn('col-span-6 grid grid-cols-subgrid border-b border-l-4', ROW_TONE[row])}
              data-testid={`factory-phases-row-${row}`}
            >
              <div className="flex flex-col gap-0.5 px-2 py-2">
                <span
                  className={cn(
                    'text-sm font-medium',
                    row === 'needs_you' && !empty && 'text-destructive',
                  )}
                >
                  {titles.attention[row]}
                </span>
                <span className="text-muted-foreground text-xs tabular-nums">{rowTotal(row)}</span>
                <span className="text-muted-foreground text-2xs">
                  {titles.attentionDetail[row]}
                </span>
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
