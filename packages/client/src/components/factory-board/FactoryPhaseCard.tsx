/**
 * EXPERIMENT: a run on the phases board. Its column says the phase, so the
 * card keeps only what the column does not: the issue's title on one line,
 * then its number, the stage when the column does not say it, the pull request
 * and how long it has been where it is. A stopped run (the Stopped column) adds
 * a line with Needs you or Waiting and where and why it stopped. The action
 * buttons (approve and merge) go last. The footer links the run's last thread
 * (its live status); the rest of the run's actions and its threads are in the menu, the branches and the threads' details in the run's
 * panel.
 */
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { BoardCard } from '@/components/board/BoardCard';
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
import { FactoryRunLastThreadLink } from './FactoryRunThreadLinks';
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
  return (
    <>
      <BoardCard
        testId={`factory-board-card-${run.id}`}
        // Compact, like a calendar's event: less padding and room between the lines.
        className="gap-1 px-2.5 py-2"
        draggable={false}
        onOpen={() => onSelect(run)}
        status={
          <FactoryRunStatus
            run={run}
            thread={thread}
            selected={selected}
            selecting={selecting}
            onToggleSelected={onToggleSelected}
          />
        }
        title={
          <span
            // Smaller than the boards' titles, up to two lines, in the foreground color for contrast.
            className="text-foreground text-compact line-clamp-2 leading-snug font-medium"
            data-testid={`factory-board-open-${run.id}`}
          >
            {factoryRunCardTitle(t, run, thread?.title)}
          </span>
        }
        footer={
          <>
            <FactoryRunIssueChip run={run} />
            {place.attention === 'moving' && <PhaseStageChip run={run} place={place} />}
            {/* The run's last thread: where its live status is. */}
            <FactoryRunLastThreadLink run={run} />
            <PhasePrBadge run={run} />
          </>
        }
        time={timeAgo(factoryRunStateSince(run), t, now)}
        below={
          <>
            <StoppedChips run={run} place={place} />
            <FactoryRunCardButtons run={run} actions={actions} />
          </>
        }
        actionsOpen={menuOpen}
        actions={
          menuItems ? (
            <FactoryRunMenu run={run} items={menuItems} onOpenChange={setMenuOpen} />
          ) : undefined
        }
      />
      {/* Beside the card, never inside: a portal's clicks would bubble to the card. */}
      {dialog}
    </>
  );
});
