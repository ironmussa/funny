/**
 * EXPERIMENT (compare with FactoryBoard): one row per run with a mini stepper
 * of the pipeline's stages, its current step and how long it has been there,
 * and whether it needs a person. Needs-you first, then the longest stuck. On
 * top, a funnel strip counts the runs per stage (red where some need a
 * person) and filters the list by stage on click.
 */
import { ChevronRight } from 'lucide-react';
import { Fragment, memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { LoadMoreSentinel } from '@/components/LoadMoreSentinel';
import { LabelBadge, type LabelBadgeTone } from '@/components/ui/label-badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { FactoryQueueRun } from '@/lib/api/factory';
import { factoryRunCardTitle, factoryRunRef } from '@/lib/factory-run-labels';
import { cn } from '@/lib/utils';

import { FactoryNowContext, useFactoryNow } from './factory-now';
import { useFactoryPhaseTitles } from './factory-phase-titles';
import {
  countFactoryRunStages,
  FACTORY_RUN_STAGES,
  type FactoryRunAttention,
  type FactoryRunPlacement,
  type FactoryRunStage,
  type FactoryStageCount,
  factoryRunIdleMs,
  placeFactoryRunPhases,
  sortFactoryRunsByAttention,
} from './run-phases';
import { factoryRunStateChip } from './run-state-chip';
import { formatStepDuration } from './step-timings';

/** Rows the list adds each time its end scrolls into view. */
const PAGE = 60;

const ATTENTION_TONE: Record<FactoryRunAttention, LabelBadgeTone> = {
  needs_you: 'danger',
  moving: 'info',
  waiting: 'warning',
};

/** The current dot's color by attention. */
const CURRENT_DOT: Record<FactoryRunAttention, string> = {
  needs_you: 'bg-destructive ring-destructive/30',
  moving: 'bg-primary ring-primary/30 animate-pulse',
  waiting: 'bg-muted-foreground ring-muted-foreground/30',
};

function FunnelStage({
  count,
  title,
  active,
  onClick,
}: {
  count: FactoryStageCount;
  title: string;
  active: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  const tone =
    count.needsYou > 0
      ? 'border-destructive/60 bg-destructive/10 text-destructive'
      : count.waiting > 0
        ? 'border-muted-foreground/40 bg-muted/50'
        : 'border-border';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onClick}
          aria-pressed={active}
          className={cn(
            'flex min-w-20 flex-1 flex-col items-start rounded-md border px-2 py-1 text-left transition-colors',
            'hover:bg-accent/60',
            tone,
            active && 'ring-ring ring-2',
            count.total === 0 && 'opacity-50',
          )}
          data-testid={`factory-stepper-funnel-${count.stage}`}
        >
          <span className="text-xs">{title}</span>
          <span className="flex items-baseline gap-1.5">
            <span className="text-base font-semibold tabular-nums">{count.total}</span>
            {count.needsYou > 0 && (
              <span className="text-2xs tabular-nums">
                {t('factoryPhases.funnel.needsYou', '{{count}} need you', {
                  count: count.needsYou,
                })}
              </span>
            )}
            {count.waiting > 0 && (
              <span className="text-2xs tabular-nums">
                {t('factoryPhases.funnel.waiting', '{{count}} waiting', { count: count.waiting })}
              </span>
            )}
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent>
        {t(
          'factoryPhases.funnel.tooltip',
          '{{total}} in {{stage}}: {{needsYou}} need you, {{waiting}} waiting. Click to filter.',
          {
            total: count.total,
            stage: title,
            needsYou: count.needsYou,
            waiting: count.waiting,
          },
        )}
      </TooltipContent>
    </Tooltip>
  );
}

function FactoryStageFunnel({
  counts,
  selected,
  onSelect,
}: {
  counts: FactoryStageCount[];
  selected: FactoryRunStage | null;
  onSelect: (stage: FactoryRunStage | null) => void;
}) {
  const titles = useFactoryPhaseTitles();
  return (
    <div
      className="flex items-stretch gap-1 border-b px-3 py-2"
      data-testid="factory-stepper-funnel"
    >
      {counts.map((count, index) => (
        <Fragment key={count.stage}>
          {index > 0 && (
            <ChevronRight className="icon-xs text-muted-foreground shrink-0 self-center" />
          )}
          <FunnelStage
            count={count}
            title={titles.stage[count.stage]}
            active={selected === count.stage}
            onClick={() => onSelect(selected === count.stage ? null : count.stage)}
          />
        </Fragment>
      ))}
    </div>
  );
}

type DotStatus = 'done' | 'current' | 'pending';

function dotStatus(index: number, place: FactoryRunPlacement): DotStatus {
  if (place.stage === 'done') return 'done';
  const current = FACTORY_RUN_STAGES.indexOf(place.stage);
  if (index < current) return 'done';
  return index === current ? 'current' : 'pending';
}

function StepDot({
  stage,
  status,
  attention,
  first,
}: {
  stage: FactoryRunStage;
  status: DotStatus;
  attention: FactoryRunAttention;
  first: boolean;
}) {
  const titles = useFactoryPhaseTitles();
  return (
    <>
      {!first && (
        <span className={cn('h-px w-3', status === 'pending' ? 'bg-border' : 'bg-primary/60')} />
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            className={cn(
              'size-2.5 shrink-0 rounded-full',
              status === 'current' && cn('ring-2', CURRENT_DOT[attention]),
              status === 'done' && 'bg-primary/60',
              status === 'pending' && 'border-muted-foreground/40 border',
            )}
            aria-current={status === 'current' ? 'step' : undefined}
          />
        </TooltipTrigger>
        <TooltipContent>{titles.stage[stage]}</TooltipContent>
      </Tooltip>
    </>
  );
}

/** Seven dots, one per stage: done ones filled, the current one by attention, later ones hollow. */
function FactoryRunStepper({ runId, place }: { runId: string; place: FactoryRunPlacement }) {
  return (
    <div className="flex items-center" data-testid={`factory-stepper-steps-${runId}`}>
      {FACTORY_RUN_STAGES.map((stage, index) => (
        <StepDot
          key={stage}
          stage={stage}
          status={dotStatus(index, place)}
          attention={place.attention}
          first={index === 0}
        />
      ))}
    </div>
  );
}

/** Where the run is and for how long: stage (and flow step), state and idle time. */
function StepperRowStatus({ run, place }: { run: FactoryQueueRun; place: FactoryRunPlacement }) {
  const { t } = useTranslation();
  const now = useFactoryNow();
  const titles = useFactoryPhaseTitles();
  const step = place.stage === 'done' ? null : run.currentStep;
  return (
    <span className="flex min-w-0 flex-col items-end text-xs">
      <span
        className={cn(
          'truncate font-medium',
          place.attention === 'needs_you' && 'text-destructive',
        )}
      >
        {titles.stage[place.stage]}
        {step && <span className="text-muted-foreground font-mono font-normal"> · {step}</span>}
      </span>
      <span className="text-muted-foreground truncate">
        {factoryRunStateChip(t, run).label} · {formatStepDuration(factoryRunIdleMs(run, now))}
      </span>
    </span>
  );
}

const StepperRow = memo(function StepperRow({
  run,
  place,
  projectName,
  onSelect,
}: {
  run: FactoryQueueRun;
  place: FactoryRunPlacement;
  projectName: string | undefined;
  onSelect: (run: FactoryQueueRun) => void;
}) {
  const { t } = useTranslation();
  const titles = useFactoryPhaseTitles();
  // A finished run needs no badge: the stepper says it is done.
  const showBadge = place.attention !== 'moving' || place.stage !== 'done';
  const meta = [factoryRunRef(t, run), projectName, run.lane].filter(Boolean).join(' · ');
  return (
    <button
      type="button"
      onClick={() => onSelect(run)}
      className={cn(
        'hover:bg-accent/50 grid w-full grid-cols-[6.5rem_minmax(0,1fr)_auto_14rem] items-center gap-3 border-b px-3 py-2 text-left',
        place.attention === 'needs_you' && 'bg-destructive/5',
      )}
      data-testid={`factory-stepper-row-${run.id}`}
    >
      <span>
        {showBadge && (
          <LabelBadge tone={ATTENTION_TONE[place.attention]}>
            {titles.attention[place.attention]}
          </LabelBadge>
        )}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-sm">{factoryRunCardTitle(t, run)}</span>
        <span className="text-muted-foreground truncate text-xs">{meta}</span>
      </span>
      <FactoryRunStepper runId={run.id} place={place} />
      <StepperRowStatus run={run} place={place} />
    </button>
  );
});

interface Props {
  runs: FactoryQueueRun[];
  projectNameById: ReadonlyMap<string, string>;
  now: number;
  onSelect: (run: FactoryQueueRun) => void;
}

export function FactoryStepperList({ runs, projectNameById, now, onSelect }: Props) {
  const { t } = useTranslation();
  const [stage, setStage] = useState<FactoryRunStage | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const placement = useMemo(() => placeFactoryRunPhases(runs), [runs]);
  const counts = countFactoryRunStages(placement);
  const shown = sortFactoryRunsByAttention(
    stage ? runs.filter((run) => placement.get(run.id)!.stage === stage) : runs,
    placement,
  );
  const visible = shown.slice(0, limit);
  return (
    <FactoryNowContext value={now}>
      <div className="flex min-h-0 flex-1 flex-col" data-testid="factory-stepper-list">
        <FactoryStageFunnel counts={counts} selected={stage} onSelect={setStage} />
        <div className="min-h-0 flex-1 overflow-auto">
          {visible.length === 0 && (
            <p className="text-muted-foreground p-6 text-center text-sm">
              {t('factoryBoard.emptyColumn', 'No runs here')}
            </p>
          )}
          {visible.map((run) => (
            <StepperRow
              key={run.id}
              run={run}
              place={placement.get(run.id)!}
              projectName={projectNameById.get(run.projectId)}
              onSelect={onSelect}
            />
          ))}
          <LoadMoreSentinel
            hasMore={shown.length > limit}
            itemCount={visible.length}
            onLoadMore={() => setLimit((value) => value + PAGE)}
            testId="factory-stepper-more"
          />
        </div>
      </div>
    </FactoryNowContext>
  );
}
