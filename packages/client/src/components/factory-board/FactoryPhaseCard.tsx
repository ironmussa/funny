/**
 * EXPERIMENT: a run on the phases board. Its column says the phase, so the
 * card keeps only what the column does not. On top, one line: the run's state,
 * its issue, the stage when the column does not say it, the pull request and
 * how long it has been where it is (the menu on hover). Then the issue's title,
 * up to two lines, the link to the run's last thread (its live status). A
 * stopped run (the Stopped column) adds a line with Needs you or On hold and
 * where and why it stopped; the action buttons (approve and merge) go last.
 * The rest of the card opens the run's panel; the run's other threads are in
 * the menu, its branches in the panel.
 */
import { memo, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PRBadge } from '@/components/PRBadge';
import {
  type FactoryRunReplacement,
  pullRequestNumber,
  useFactoryRunActions,
} from '@/components/thread/FactoryRunControls';
import { LabelBadge, type LabelBadgeTone } from '@/components/ui/label-badge';
import type { FactoryQueueRun } from '@/lib/api/factory';
import { factoryRunCardTitle, factoryRunStateLabel } from '@/lib/factory-run-labels';
import { useThreadById } from '@/lib/thread-selectors';
import { timeAgo } from '@/lib/thread-utils';
import { cn } from '@/lib/utils';

import { useFactoryPhaseTitles } from './factory-phase-titles';
import {
  FactoryRunCardButtons,
  factoryRunCardThread,
  FactoryRunIssueChip,
  FactoryRunMenu,
  factoryRunMenuItems,
  factoryRunStatusThread,
  runThreadMenuItems,
  withThreadItems,
} from './FactoryRunCard';
import { FactoryRunStatus, type FactoryRunSelectionProps } from './FactoryRunStatus';
import { FactoryRunTitleLink } from './FactoryRunThreadLinks';
import {
  type FactoryRunAttention,
  type FactoryRunPlacement,
  factoryPhaseCardShowsStage,
  factoryRunStateSince,
} from './run-phases';
import { useFactoryRunPrState } from './run-pr-state';

/** The label of a stopped run (in the Stopped column): whether it needs you or waits. */
const ATTENTION_TONE: Record<Exclude<FactoryRunAttention, 'moving'>, LabelBadgeTone> = {
  needs_you: 'danger',
  waiting: 'warning',
};

function PhaseAttentionChip({ run, place }: { run: FactoryQueueRun; place: FactoryRunPlacement }) {
  const titles = useFactoryPhaseTitles();
  if (place.attention === 'moving') return null;
  return (
    <LabelBadge
      tone={ATTENTION_TONE[place.attention]}
      className="shrink-0"
      data-testid={`factory-phases-attention-${run.id}`}
    >
      {titles.attention[place.attention]}
    </LabelBadge>
  );
}

interface Props extends FactoryRunSelectionProps {
  run: FactoryQueueRun;
  place: FactoryRunPlacement;
  now: number;
  /** Opens the run's detail panel. */
  onSelect: (run: FactoryQueueRun) => void;
  /** The newer run of the same issue that replaced this one, if any. */
  replacedBy?: FactoryRunReplacement | null;
}

/** The stage, and why the run stopped when it is not moving; nothing where the column says it. */
function PhaseStageChip({ run, place }: { run: FactoryQueueRun; place: FactoryRunPlacement }) {
  const { t } = useTranslation();
  const titles = useFactoryPhaseTitles();
  if (!factoryPhaseCardShowsStage(place)) return null;
  const stage = titles.stage[place.stage];
  // A run that needs you says why; one on hold says only where (its label says it is on hold).
  const text =
    place.attention === 'needs_you' ? `${stage} · ${factoryRunStateLabel(t, run.state)}` : stage;
  return (
    <LabelBadge
      tone="neutral"
      // The one chip that gives way on a narrow card.
      className="min-w-0 shrink"
      data-testid={`factory-phases-step-${run.id}`}
    >
      <span className="truncate">{text}</span>
    </LabelBadge>
  );
}

/**
 * A stopped run's own line, under the number: Needs you or Waiting, then where
 * it stopped and why. It has the card's whole width, so neither is cut short.
 */
function StoppedChips({ run, place }: { run: FactoryQueueRun; place: FactoryRunPlacement }) {
  if (place.attention === 'moving') return null;
  return (
    <div
      className="flex min-w-0 items-center gap-1.5"
      data-testid={`factory-phases-stopped-${run.id}`}
    >
      <PhaseAttentionChip run={run} place={place} />
      <PhaseStageChip run={run} place={place} />
    </div>
  );
}

function PhasePrBadge({ run }: { run: FactoryQueueRun }) {
  const prState = useFactoryRunPrState(run);
  const prNumber = run.prUrl ? pullRequestNumber(run.prUrl) : null;
  if (prNumber === null) return null;
  return (
    <PRBadge
      prNumber={prNumber}
      prState={prState}
      prUrl={run.prUrl ?? undefined}
      projectId={run.projectId}
      variant="chip"
      data-testid={`factory-board-pr-${run.id}`}
    />
  );
}

/**
 * The time at the end of the top line, which turns into the card's menu on
 * hover (the boards' cards do the same).
 */
function TimeOrMenu({
  time,
  menu,
  menuOpen,
}: {
  time: string;
  menu: ReactNode;
  menuOpen: boolean;
}) {
  return (
    // `-my-1.5`: the menu's button is taller than the line and must not grow it.
    <div className="-my-1.5 grid shrink-0 place-items-center justify-items-end">
      <span
        className={cn(
          'text-muted-foreground col-start-1 row-start-1 h-4 text-2xs leading-4',
          menu && 'group-hover/card:pointer-events-none group-hover/card:opacity-0',
          menuOpen && 'pointer-events-none opacity-0',
        )}
      >
        {time}
      </span>
      {menu && (
        <div
          className={cn(
            'col-start-1 row-start-1 flex items-center opacity-0 group-hover/card:opacity-100',
            menuOpen && 'opacity-100!',
          )}
        >
          {menu}
        </div>
      )}
    </div>
  );
}

export const FactoryPhaseCard = memo(function FactoryPhaseCard({
  run,
  place,
  now,
  onSelect,
  replacedBy,
  selected,
  selecting,
  onToggleSelected,
}: Props) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const thread = useThreadById(factoryRunCardThread(run) ?? factoryRunStatusThread(run));
  const prState = useFactoryRunPrState(run);
  const { actions, dialog } = useFactoryRunActions(run.projectId, run, {
    by: replacedBy,
    prState,
  });
  const menuItems = withThreadItems(factoryRunMenuItems(run, actions), runThreadMenuItems(run));
  const open = () => onSelect(run);
  return (
    <>
      <div
        role="link"
        tabIndex={0}
        // Compact, like a calendar's event.
        className="group/card bg-card flex cursor-pointer flex-col gap-1 rounded-md border px-2.5 py-2"
        onClick={open}
        onKeyDown={(event) => {
          if (event.target === event.currentTarget && event.key === 'Enter') open();
        }}
        data-testid={`factory-board-card-${run.id}`}
      >
        {/* The top line: the run's state (a checkbox on hover), its issue, stage, PR and time. */}
        <div
          className="flex min-w-0 items-center gap-1.5"
          data-testid={`factory-board-card-${run.id}-footer`}
        >
          <span className="status-glyph-dots flex shrink-0">
            <FactoryRunStatus
              run={run}
              thread={thread}
              selected={selected}
              selecting={selecting}
              onToggleSelected={onToggleSelected}
            />
          </span>
          <div className="text-muted-foreground flex min-w-0 flex-1 items-center gap-1.5 text-xs">
            <FactoryRunIssueChip run={run} />
            {place.attention === 'moving' && <PhaseStageChip run={run} place={place} />}
            <PhasePrBadge run={run} />
          </div>
          <TimeOrMenu
            time={timeAgo(factoryRunStateSince(run), t, now)}
            menuOpen={menuOpen}
            menu={
              menuItems ? (
                <FactoryRunMenu run={run} items={menuItems} onOpenChange={setMenuOpen} />
              ) : null
            }
          />
        </div>
        {/* The title, small, up to two lines, in the foreground color for contrast: the link to the run's last thread. */}
        {/* Set apart from the top line. */}
        <div className="pt-0.5">
          <FactoryRunTitleLink
            run={run}
            className="text-foreground text-2xs leading-snug font-medium"
          >
            {factoryRunCardTitle(t, run, thread?.title)}
          </FactoryRunTitleLink>
        </div>
        <StoppedChips run={run} place={place} />
        <FactoryRunCardButtons run={run} actions={actions} />
      </div>
      {/* Beside the card, never inside: a portal's clicks would bubble to the card. */}
      {dialog}
    </>
  );
});
