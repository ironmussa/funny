/**
 * EXPERIMENT: a run on the phases board. Its column says the phase, so the
 * card keeps only what the column does not. On top, one line: the run's state,
 * its project's icon, its issue, the stage when the column does not say it, the pull request and
 * how long it has been where it is (the menu on hover). Then the issue's title,
 * up to two lines, the link to the run's last thread (its live status). A
 * stopped run (the Stopped column) adds a line with Needs you or what it waits for, and
 * where and why it stopped, with an icon whose tooltip tells the whole reason,
 * and a run that waits on other issues or holds them up adds a line that names
 * them; the action that moves the run on (approve, retry, release) goes last.
 * The rest of the card opens the run's panel; the run's other threads are in
 * the menu, its branches in the panel.
 */
import { Folder } from 'lucide-react';
import { memo, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PlaceIcon } from '@/components/PlaceIcon';
import { PRBadge } from '@/components/PRBadge';
import {
  type FactoryRunReplacement,
  useFactoryRunActions,
} from '@/components/thread/FactoryRunControls';
import { ActionRunsChip } from '@/components/thread/ThreadActionRunsIndicator';
import { LabelBadge, type LabelBadgeTone } from '@/components/ui/label-badge';
import { colorFromName } from '@/components/ui/project-chip';
import { useBranchActiveRuns } from '@/data/github-actions/hooks';
import { useProjectById } from '@/data/projects/hooks';
import type { FactoryQueueRun } from '@/lib/api/factory';
import {
  ENDED_FACTORY_STATES,
  factoryRunCardTitle,
  factoryRunStateLabel,
  isFactoryRunAwaitingMergeApproval,
} from '@/lib/factory-run-labels';
import { pullRequestNumber } from '@/lib/pull-request-url';
import { useThreadById } from '@/lib/thread-selectors';
import { cn } from '@/lib/utils';

import { FactoryTimeAgo } from './factory-now';
import { useFactoryPhaseTitles } from './factory-phase-titles';
import {
  FactoryRunCardButtons,
  factoryRunCardThread,
  FactoryRunMenu,
  factoryRunMenuItems,
  factoryRunStatusThread,
  runThreadMenuItems,
  withThreadItems,
} from './FactoryRunCard';
import { FactoryRunDependencyNote } from './FactoryRunDependencyNote';
import { FactoryRunIssueChip } from './FactoryRunIssueChip';
import { FactoryRunStopIcon } from './FactoryRunProblemIcon';
import { FactoryRunStatus, type FactoryRunSelectionProps } from './FactoryRunStatus';
import { FactoryRunTitleLink } from './FactoryRunThreadLinks';
import { type FactoryRunDependencyLookup, NO_FACTORY_RUN_DEPENDENCIES } from './run-dependencies';
import {
  type FactoryRunAttention,
  type FactoryRunPlacement,
  factoryPhaseCardShowsStage,
  factoryRunStateSince,
} from './run-phases';
import { useFactoryRunPrState } from './run-pr-state';
import { factoryRunStateChip } from './run-state-chip';

/** The label of a stopped run (in the Stopped column): whether it needs you or waits. */
const ATTENTION_TONE = {
  needs_you: 'danger',
  waiting: 'warning',
} as const satisfies Record<Exclude<FactoryRunAttention, 'moving'>, LabelBadgeTone>;

function PhaseAttentionChip({ run, place }: { run: FactoryQueueRun; place: FactoryRunPlacement }) {
  const { t } = useTranslation();
  const titles = useFactoryPhaseTitles();
  if (place.attention === 'moving') return null;
  return (
    <LabelBadge
      tone={ATTENTION_TONE[place.attention]}
      className="shrink-0"
      data-testid={`factory-phases-attention-${run.id}`}
    >
      {/* A run that waits says for what: on hold, or the run it is stacked on. */}
      {place.attention === 'waiting'
        ? factoryRunStateChip(t, run).label
        : titles.attention[place.attention]}
    </LabelBadge>
  );
}

interface Props extends FactoryRunSelectionProps {
  run: FactoryQueueRun;
  place: FactoryRunPlacement;
  projectName: string;
  /** Opens the run's detail panel. */
  onSelect: (run: FactoryQueueRun) => void;
  /** How the listed runs hold each other back. */
  dependencies?: FactoryRunDependencyLookup;
  /** The newer run of the same issue that replaced this one, if any. */
  replacedBy?: FactoryRunReplacement | null;
}

/** The stage, and why the run stopped when it is not moving; nothing where the column says it. */
function PhaseStageChip({ run, place }: { run: FactoryQueueRun; place: FactoryRunPlacement }) {
  const { t } = useTranslation();
  const titles = useFactoryPhaseTitles();
  if (!factoryPhaseCardShowsStage(place)) return null;
  const stage = titles.stage[place.stage];
  // A run held for a merge approval says why: its label already says that it needs you.
  const why = isFactoryRunAwaitingMergeApproval(run)
    ? t('factory.risk.high', 'High risk')
    : factoryRunStateLabel(t, run.state);
  // A run that needs you says why; one that waits says only where (its label says for what).
  const text = place.attention === 'needs_you' ? `${stage} · ${why}` : stage;
  return (
    <LabelBadge tone="neutral" className="shrink-0" data-testid={`factory-phases-step-${run.id}`}>
      {text}
    </LabelBadge>
  );
}

/**
 * A stopped run's own line, under the number: Needs you or Waiting, then where
 * it stopped and why. They wrap on a narrow card, so none is cut short.
 */
function StoppedChips({ run, place }: { run: FactoryQueueRun; place: FactoryRunPlacement }) {
  if (place.attention === 'moving') return null;
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5"
      data-testid={`factory-phases-stopped-${run.id}`}
    >
      <FactoryRunStopIcon run={run} tone={ATTENTION_TONE[place.attention]} />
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
 * The GitHub Actions runs the run waits for, on its branch or on the merge
 * queue's own branch for its pull request: a thread row's chip, whose popover
 * also says what the run waits for.
 */
function PhaseCiChip({ run }: { run: FactoryQueueRun }) {
  const { t } = useTranslation();
  const prNumber = run.prUrl ? pullRequestNumber(run.prUrl) : null;
  const follows = prNumber !== null && !ENDED_FACTORY_STATES.has(run.state);
  const runs = useBranchActiveRuns(run.projectId, run.headBranch, follows, prNumber ?? undefined);
  return <ActionRunsChip id={run.id} runs={runs} note={factoryRunStateChip(t, run).label} />;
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
  time: ReactNode;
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
  projectName,
  onSelect,
  dependencies = NO_FACTORY_RUN_DEPENDENCIES,
  replacedBy,
  selected,
  selecting,
  onToggleSelected,
}: Props) {
  const { t } = useTranslation();
  const project = useProjectById(run.projectId);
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
        // Compact, like a calendar's event (Notion Calendar's spacing).
        className="group/card bg-card flex cursor-pointer flex-col gap-0.5 rounded-md border px-2 py-1.5"
        onClick={open}
        onKeyDown={(event) => {
          if (event.target === event.currentTarget && event.key === 'Enter') open();
        }}
        data-testid={`factory-board-card-${run.id}`}
      >
        {/* The top line: the run's state (a checkbox on hover), project, issue, stage, PR and time. */}
        <div
          className="flex min-w-0 items-center gap-1.5"
          data-testid={`factory-board-card-${run.id}-footer`}
        >
          <span className="status-glyph-dots flex shrink-0">
            <FactoryRunStatus
              run={run}
              thread={thread}
              size="sm"
              selected={selected}
              selecting={selecting}
              onToggleSelected={onToggleSelected}
            />
          </span>
          <PlaceIcon
            testId={`factory-phases-project-${run.id}`}
            icon={Folder}
            label={projectName}
            color={project?.color || colorFromName(projectName)}
          />
          {/* On a narrow card the chips wrap to a second line, never shrink or run into the time. */}
          <div className="text-muted-foreground flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
            <FactoryRunIssueChip run={run} projectId={run.projectId} />
            {place.attention === 'moving' && <PhaseStageChip run={run} place={place} />}
            <PhasePrBadge run={run} />
            <PhaseCiChip run={run} />
          </div>
          <TimeOrMenu
            time={<FactoryTimeAgo at={factoryRunStateSince(run)} />}
            menuOpen={menuOpen}
            menu={
              menuItems ? (
                <FactoryRunMenu run={run} items={menuItems} onOpenChange={setMenuOpen} />
              ) : null
            }
          />
        </div>
        {/* The title, small, up to two lines, in the foreground color for contrast: the link to the run's last thread. */}
        <FactoryRunTitleLink
          run={run}
          className="text-foreground text-2xs leading-tight font-medium"
        >
          {factoryRunCardTitle(t, run, thread?.title)}
        </FactoryRunTitleLink>
        <StoppedChips run={run} place={place} />
        <FactoryRunDependencyNote
          compact
          run={run}
          dependencies={dependencies}
          onSelect={onSelect}
          testIdPrefix={`factory-phases-deps-${run.id}`}
        />
        <FactoryRunCardButtons run={run} actions={actions} stopped={place.attention !== 'moving'} />
      </div>
      {/* Beside the card, never inside: a portal's clicks would bubble to the card. */}
      {dialog}
    </>
  );
});
