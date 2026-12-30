/**
 * The status glyph of a factory board card: a dot in the run's state color
 * (the thread's own pin while its agent or the factory is still working on
 * it), or a muted gray dot once the run is finished. It turns into a checkbox
 * on hover, or on every card once one is selected, so several runs can be
 * picked for a bulk action.
 */
import type { Thread } from '@funny/shared';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { type GlyphSize, ThreadStatusPin } from '@/components/thread/ThreadStatusPin';
import { Checkbox } from '@/components/ui/checkbox';
import type { LabelBadgeTone } from '@/components/ui/label-badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { FactoryQueueRun } from '@/lib/api/factory';
import { ENDED_FACTORY_STATES } from '@/lib/factory-run-labels';
import { keepKeysInside } from '@/lib/keep-keys-inside';
import { cn } from '@/lib/utils';

import { factoryBoardColumn } from './board-columns';
import { factoryRunStateChip } from './run-state-chip';

const DOT_CLASS: Record<LabelBadgeTone, string> = {
  success: 'bg-status-success',
  danger: 'bg-status-error',
  warning: 'bg-status-warning',
  info: 'bg-status-info',
  neutral: 'bg-muted-foreground',
};

/** States where the run waits on a person: its state says more than the thread's. */
const WAITS_ON_PERSON: ReadonlySet<FactoryQueueRun['state']> = new Set([
  'waiting_human',
  'needs_info',
  'needs_spec',
  'failed',
]);

/** Whether the card shows the thread's live pin (spinner while working) rather than the run's dot. */
function showsThreadPin(run: FactoryQueueRun, thread: Thread | undefined): thread is Thread {
  // Stacked on a run that has not merged: nothing works on it, unless its agent does.
  if (run.activeWait?.kind === 'blocker' && thread?.status !== 'running') return false;
  return Boolean(thread) && !ENDED_FACTORY_STATES.has(run.state) && !WAITS_ON_PERSON.has(run.state);
}

/** A dot in the run's state color (or neutral gray when finished), its state on hover. */
function FactoryRunStateDot({
  run,
  size,
  muted = false,
}: {
  run: FactoryQueueRun;
  size: GlyphSize;
  muted?: boolean;
}) {
  const { t } = useTranslation();
  const state = factoryRunStateChip(t, run);
  const color = muted ? DOT_CLASS.neutral : DOT_CLASS[state.tone];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="flex size-3.5 items-center justify-center">
          <span
            className={cn('block rounded-full', size === 'sm' ? 'size-1.5' : 'size-2', color)}
            data-testid={`factory-board-dot-${run.id}`}
            data-state={run.state}
          />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{state.label}</TooltipContent>
    </Tooltip>
  );
}

export interface FactoryRunSelectionProps {
  /** Whether this card is selected. */
  selected?: boolean;
  /** Whether any card is selected: every card then shows its checkbox. */
  selecting?: boolean;
  /** Selects or unselects the run; absent, the card has no checkbox. */
  onToggleSelected?: (runId: string) => void;
}

/** The card's status slot: the glyph, swapped for a checkbox on hover or while selecting. */
export function FactoryRunStatus({
  run,
  thread,
  selected = false,
  selecting = false,
  onToggleSelected,
  size = 'default',
}: {
  run: FactoryQueueRun;
  thread: Thread | undefined;
  /** `sm`: as the status of a thread's row in the sidebar. */
  size?: GlyphSize;
} & FactoryRunSelectionProps) {
  const { t } = useTranslation();
  // A finished run shows a muted gray dot: its chip (Merged, Stopped) says how it ended.
  const finished = factoryBoardColumn(run.state) === 'done';
  const glyph: ReactNode = finished ? (
    <FactoryRunStateDot run={run} size={size} muted />
  ) : showsThreadPin(run, thread) ? (
    <ThreadStatusPin thread={thread} hoverGroup="card" size={size} />
  ) : (
    <FactoryRunStateDot run={run} size={size} />
  );
  if (!onToggleSelected) return glyph;
  const showBox = selected || selecting;
  return (
    <span className="relative inline-flex size-4 shrink-0">
      <span
        className={cn(
          'absolute inset-0 flex items-center justify-center',
          showBox ? 'hidden' : 'group-hover/card:hidden',
        )}
      >
        {glyph}
      </span>
      <span
        className={cn(
          'absolute inset-0 items-center justify-center',
          showBox ? 'flex' : 'hidden group-hover/card:flex',
        )}
      >
        <Checkbox
          checked={selected}
          aria-label={t('factoryBoard.selection.select', 'Select run')}
          data-testid={`factory-board-select-${run.id}`}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={keepKeysInside}
          onCheckedChange={() => onToggleSelected(run.id)}
        />
      </span>
    </span>
  );
}
