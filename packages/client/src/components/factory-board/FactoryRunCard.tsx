/**
 * A run on the factory board (openspec factory-pipeline-board): its issue and
 * project, its state dot (a checkbox on hover, to pick runs for a bulk action),
 * where its change goes and, under the footer, the action buttons the server
 * offers (the column already says which step it is on). Opening it opens
 * the run's detail panel (openspec factory-run-detail). Not draggable: only the
 * server moves a run.
 */
import type { GitStatusInfo } from '@funny/shared';
import { implementingThreadOf } from '@funny/shared/contracts/factory';
import type { TFunction } from 'i18next';
import {
  Archive,
  Check,
  GitPullRequestClosed,
  MoreVertical,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Split,
  Square,
} from 'lucide-react';
import { type ComponentProps, memo, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { BOARD_CARD_TITLE_CLASS, BoardCard } from '@/components/board/BoardCard';
import { IssueChip } from '@/components/IssueChip';
import { KanbanCard } from '@/components/kanban/KanbanCard';
import { PRBadge } from '@/components/PRBadge';
import {
  type FactoryRunAction,
  type FactoryRunActionId,
  type FactoryRunReplacement,
  pullRequestNumber,
  useFactoryRunActions,
} from '@/components/thread/FactoryRunControls';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { LabelBadge, type LabelBadgeTone } from '@/components/ui/label-badge';
import { useGitStatusForThread } from '@/data/git-status/hooks';
import { useProjectGitHubRepoUrl } from '@/data/projects/hooks';
import type { FactoryQueueRun } from '@/lib/api/factory';
import { factoryRunCardTitle } from '@/lib/factory-run-labels';
import type { PRState } from '@/lib/git-icons';
import { useThreadById } from '@/lib/thread-selectors';
import { timeAgo } from '@/lib/thread-utils';

import { factoryRunActivityAt } from './board-columns';
import { FactoryRunBranchFlow } from './FactoryRunBranchFlow';
import { FactoryRunDependencyIcon } from './FactoryRunDependencyNote';
import { FactoryRunInfoChip } from './FactoryRunInfoChip';
import { FactoryRunProblemIcon } from './FactoryRunProblemIcon';
import { FactoryRunStatus, type FactoryRunSelectionProps } from './FactoryRunStatus';
import {
  factoryRunCardThreadLinks,
  FactoryRunLastThreadLink,
  FactoryRunThreadMenuItems,
} from './FactoryRunThreadLinks';
import { type FactoryRunDependencyLookup, NO_FACTORY_RUN_DEPENDENCIES } from './run-dependencies';
import { factoryRunThreadLinks } from './run-detail/thread-links';
import { useFactoryRunPrState } from './run-pr-state';
import { timeInCurrentStep } from './step-timings';
import { FactoryRunTimeInStep } from './StepTimeBadges';

/**
 * The issue's state as the run implies it: a merged run's pull request closes
 * its issue; any other run leaves it open.
 */
function factoryRunIssueClosed(run: Pick<FactoryQueueRun, 'state'>): boolean {
  return run.state === 'merged';
}

/**
 * The issue's GitHub address: beside its pull request when the run has one,
 * else in the project's repository; `undefined` when neither is known.
 */
export function factoryRunIssueUrl(
  prUrl: string | null,
  repoUrl: string | undefined,
  issueNumber: number,
): string | undefined {
  if (prUrl) {
    const fromPr = prUrl.replace(/\/pull\/\d+(?:\/.*)?$/, `/issues/${issueNumber}`);
    if (fromPr !== prUrl) return fromPr;
  }
  return repoUrl ? `${repoUrl.replace(/\/+$/, '')}/issues/${issueNumber}` : undefined;
}

/**
 * The run's issue number on the card footer, beside the PR; nothing for runs
 * without an issue.
 */
function FactoryRunIssueChip({
  run,
}: {
  run: Pick<FactoryQueueRun, 'id' | 'issueNumber' | 'prUrl' | 'projectId' | 'state'>;
}) {
  // Without a pull request yet, the issue's address comes from the project's remote.
  const repoUrl = useProjectGitHubRepoUrl(run.prUrl ? null : run.projectId);
  if (run.issueNumber === null) return null;
  return (
    <IssueChip
      projectId={run.projectId}
      number={run.issueNumber}
      closed={factoryRunIssueClosed(run)}
      githubUrl={factoryRunIssueUrl(run.prUrl, repoUrl, run.issueNumber)}
      data-testid={`factory-board-issue-${run.id}`}
    />
  );
}

/** The thread a card opens: the implementing one, else the run's latest. */
export function factoryRunCardThread(
  run: Pick<FactoryQueueRun, 'threadIds' | 'stepOptions'>,
): string | undefined {
  return implementingThreadOf(run) ?? run.threadIds.at(-1);
}

/** The thread whose pin a card without its own thread shows: the last one the run started (a working triage). */
function factoryRunStatusThread(
  run: Pick<FactoryQueueRun, 'triage' | 'stepOptions' | 'reviews' | 'roleThreads'>,
): string | undefined {
  return factoryRunThreadLinks(run).at(-1)?.threadId;
}

interface Props extends FactoryRunSelectionProps {
  run: FactoryQueueRun;
  projectName: string | undefined;
  now: number;
  /** Opens the run's detail panel. */
  onSelect: (run: FactoryQueueRun) => void;
  /** How the listed runs hold each other back. */
  dependencies?: FactoryRunDependencyLookup;
  /** The newer run of the same issue that replaced this one, if any. */
  replacedBy?: FactoryRunReplacement | null;
  /**
   * The phases board's stage chip. A card with one is the phases board's
   * compact card: no title, the issue number first on the footer, then this chip.
   */
  stageChip?: string;
  stageChipTone?: LabelBadgeTone;
}

/** The phases board's stage chip, first on the footer line. */
function RunStageChip({
  run,
  text,
  tone,
}: {
  run: FactoryQueueRun;
  text: string | undefined;
  tone: LabelBadgeTone | undefined;
}) {
  if (!text) return null;
  return (
    // The one chip that gives way on a narrow card: it ends in "…", the rest keep their size.
    <LabelBadge
      tone={tone ?? 'neutral'}
      className="min-w-0 shrink"
      data-testid={`factory-phases-step-${run.id}`}
    >
      <span className="truncate">{text}</span>
    </LabelBadge>
  );
}

/**
 * The thread's git status with the run's pull request filled in, so the card's
 * powerline shows the PR as the kanban does even before the branch lookup has it.
 */
function withRunPullRequest(
  gitStatus: GitStatusInfo | undefined,
  run: Pick<FactoryQueueRun, 'prUrl' | 'state'>,
  threadId: string,
  prState: PRState,
): GitStatusInfo | undefined {
  if (!run.prUrl) return gitStatus;
  // The branch lookup may still hold the PR as open after it was merged or
  // closed; a merged or closed state the run knows wins over it.
  if (gitStatus?.prNumber) return prState === 'OPEN' ? gitStatus : { ...gitStatus, prState };
  const prNumber = Number(run.prUrl.match(/\/pull\/(\d+)/)?.[1]);
  if (!prNumber) return gitStatus;
  return {
    ...(gitStatus ?? {
      threadId,
      branchKey: '',
      state: 'clean',
      dirtyFileCount: 0,
      unpushedCommitCount: 0,
      unpulledCommitCount: 0,
      hasRemoteBranch: true,
      isMergedIntoBase: false,
      linesAdded: 0,
      linesDeleted: 0,
    }),
    prNumber,
    prUrl: run.prUrl,
    prState,
  };
}

const ACTION_ICON: Record<FactoryRunActionId, typeof Check> = {
  'approve-merge': Check,
  'close-replaced-pr': GitPullRequestClosed,
  'lint-cleanup': Sparkles,
  'lint-cleanup-off': Sparkles,
  'mark-done': Archive,
  hold: Pause,
  release: Play,
  split: Split,
  retry: RotateCcw,
  stop: Square,
};

/** The run's actions a card shows as buttons under its footer; the rest stay in its menu. */
const CARD_BUTTON_ACTIONS: ReadonlySet<FactoryRunActionId> = new Set(['approve-merge']);

/**
 * The card's action buttons, under its footer, when the server offers one of
 * them for the run now (`controls`, read through the run's actions).
 */
function FactoryRunCardButtons({
  run,
  actions,
}: {
  run: FactoryQueueRun;
  actions: readonly FactoryRunAction[];
}) {
  const shown = actions.filter((action) => CARD_BUTTON_ACTIONS.has(action.id));
  if (shown.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {shown.map((action) => {
        const Icon = ACTION_ICON[action.id];
        return (
          <Button
            key={action.id}
            variant="secondary"
            size="xs"
            data-testid={`factory-board-button-${action.id}-${run.id}`}
            onClick={(event) => {
              event.stopPropagation();
              action.run();
            }}
          >
            <Icon className="icon-xs" />
            {action.label}
          </Button>
        );
      })}
    </div>
  );
}

/** What the factory adds under a card's title: where the change goes. */
function FactoryRunCardBody({ run }: { run: FactoryQueueRun }) {
  return (
    // `base ← head`, a warning when the server found a problem (issue #618).
    <div className="flex min-w-0 empty:hidden">
      <FactoryRunBranchFlow run={run} />
    </div>
  );
}

/** The run's actions as items of a card's three-dot menu. */
function factoryRunMenuItems(run: FactoryQueueRun, actions: FactoryRunAction[]): ReactNode {
  if (actions.length === 0) return null;
  return actions.map((action) => {
    const Icon = ACTION_ICON[action.id];
    return (
      <DropdownMenuItem
        key={action.id}
        data-testid={`factory-board-${action.id}-${run.id}`}
        onClick={(event) => {
          event.stopPropagation();
          action.run();
        }}
      >
        <Icon className="icon-sm" />
        {action.label}
      </DropdownMenuItem>
    );
  });
}

/** The three-dot menu of a card that is not a thread's (a run still queued). */
function FactoryRunMenu({
  run,
  items,
  onOpenChange,
}: {
  run: FactoryQueueRun;
  items: ReactNode;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="muted"
          size="icon-xs"
          tabIndex={-1}
          data-testid={`factory-board-more-${run.id}`}
          onClick={(event) => event.stopPropagation()}
        >
          <MoreVertical className="icon-sm" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="bottom">
        {items}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The card's time: the run's own (when it ended, was admitted or sent), the one
 * its column sorts by, never the thread's; none when the info chip's tooltip
 * shows the time in the step.
 */
function runCardTime(t: TFunction, run: FactoryQueueRun, now: number, stepTime: ReactNode) {
  return stepTime ? null : timeAgo(factoryRunActivityAt(run), t, now);
}

/** A queued run's title: the issue. */
function QueuedRunTitle({ run }: { run: FactoryQueueRun }) {
  const { t } = useTranslation();
  return (
    <span className={BOARD_CARD_TITLE_CLASS} data-testid={`factory-board-open-${run.id}`}>
      {factoryRunCardTitle(t, run)}
    </span>
  );
}

/**
 * The card's title and the ends of its footer line. A compact card (the
 * phases board's, the one with a stage chip) has no title and puts the issue chip first, before the stage
 * chip; any other card keeps the issue beside what the run waits on.
 */
function runCardParts({
  run,
  stageText,
  stageChipTone,
  dependencies,
  onSelect,
  buttons,
}: {
  run: FactoryQueueRun;
  stageText: string | undefined;
  stageChipTone: LabelBadgeTone | undefined;
  dependencies: FactoryRunDependencyLookup;
  onSelect: Props['onSelect'];
  /** The run's action buttons, under the footer line. */
  buttons: ReactNode;
}) {
  const compact = stageText !== undefined;
  const branches = <FactoryRunCardBody run={run} />;
  const issue = <FactoryRunIssueChip run={run} />;
  // What the run waits on or holds up: an icon on the footer line, the note in its tooltip.
  const dependencyIcon = (
    <FactoryRunDependencyIcon
      run={run}
      dependencies={dependencies}
      onSelect={onSelect}
      testIdPrefix={`factory-board-deps-${run.id}`}
    />
  );
  const footerStart = (
    <>
      {compact && issue}
      <RunStageChip run={run} text={stageText} tone={stageChipTone} />
      <FactoryRunProblemIcon run={run} />
    </>
  );
  const footerEnd = (
    <>
      {!compact && issue}
      {dependencyIcon}
    </>
  );
  return {
    footerStart,
    footerEnd,
    title: compact ? null : <QueuedRunTitle run={run} />,
    hideTitle: compact,
    // A compact card shows its branches under the footer line, above the buttons.
    body: compact ? null : branches,
    below: compact ? (
      <>
        {branches}
        {buttons}
      </>
    ) : (
      buttons
    ),
  };
}

/** A queued run's pull request chip; nothing without one. */
function QueuedRunPrBadge({ run }: { run: FactoryQueueRun }) {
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

/** The card of a run with no thread yet (still queued): the issue as its title. */
function QueuedFactoryRunCard({
  run,
  projectName,
  now,
  testId,
  stepTime,
  menuItems,
  status,
  children,
  footerEnd,
  buttons,
  footerStart,
  title,
  onOpen,
}: {
  run: FactoryQueueRun;
  projectName: string | undefined;
  now: number;
  testId: string;
  stepTime: ReactNode;
  menuItems: ReactNode;
  status: ReactNode;
  children: ReactNode;
  /** The footer's last items: the issue chip (unless `footerStart` has it) and the dependency icon. */
  footerEnd: ReactNode;
  buttons: ReactNode;
  /** The footer's first items: the stage chip (phases board) and the problem icon. */
  footerStart: ReactNode;
  /** The issue as the card's title; null on the phases board. */
  title: ReactNode;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <BoardCard
      testId={testId}
      draggable={false}
      onOpen={onOpen}
      status={status}
      title={title}
      footer={
        <>
          {footerStart}
          <FactoryRunInfoChip
            projectName={projectName}
            stepTime={stepTime}
            testId={`factory-board-info-${run.id}`}
          />
          <FactoryRunLastThreadLink run={run} />
          {footerEnd}
          {/* A run with no thread has no git status to carry its pull request. */}
          <QueuedRunPrBadge run={run} />
        </>
      }
      // The step time is in the info chip's tooltip, in place of the card's age.
      time={runCardTime(t, run, now, stepTime)}
      below={buttons}
      actionsOpen={menuOpen}
      actions={
        menuItems ? (
          <FactoryRunMenu run={run} items={menuItems} onOpenChange={setMenuOpen} />
        ) : undefined
      }
    >
      {children}
    </BoardCard>
  );
}

/** The run's threads, at the bottom of the card's menu under its actions; null with none. */
function runThreadMenuItems(run: Props['run']) {
  return factoryRunCardThreadLinks(run).length > 0 ? <FactoryRunThreadMenuItems run={run} /> : null;
}

/** A card's actions, then the run's threads; null when there is neither. */
function withThreadItems(menuItems: ReactNode, threadItems: ReactNode): ReactNode {
  if (!menuItems && !threadItems) return null;
  return (
    <>
      {menuItems}
      {threadItems}
    </>
  );
}

/**
 * The card's git status without the uncommitted changes: the info chip's
 * tooltip carries them, so the footer stays one short line.
 */
function withoutDirtyChanges(gitStatus: GitStatusInfo | undefined): GitStatusInfo | undefined {
  if (!gitStatus || gitStatus.dirtyFileCount === 0) return gitStatus;
  return { ...gitStatus, dirtyFileCount: 0, linesAdded: 0, linesDeleted: 0 };
}

/** A run with a thread: the thread's kanban card, with the run's chips, links and menu. */
function ThreadFactoryRunCard({
  run,
  thread,
  projectName,
  now,
  gitStatus,
  testId,
  stepTime,
  menuItems,
  threadItems,
  status,
  footerEnd,
  buttons,
  footerStart,
  hideTitle,
  onOpen,
  children,
}: {
  run: Props['run'];
  thread: ComponentProps<typeof KanbanCard>['thread'];
  projectName: Props['projectName'];
  now: number;
  gitStatus: ComponentProps<typeof KanbanCard>['gitStatus'];
  testId: string;
  stepTime: ReactNode;
  menuItems: ReactNode;
  threadItems: ReactNode;
  status: ReactNode;
  footerEnd: ReactNode;
  buttons: ReactNode;
  /** The footer's first items: the stage chip (phases board) and the problem icon. */
  footerStart: ReactNode;
  hideTitle: boolean;
  onOpen: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <KanbanCard
      thread={thread}
      projectInfo={projectName ? { name: projectName } : undefined}
      stage={thread.stage ?? 'in_progress'}
      gitStatus={withoutDirtyChanges(gitStatus)}
      onOpen={onOpen}
      draggable={false}
      testId={testId}
      menuItems={menuItems}
      menuEndItems={threadItems}
      below={buttons}
      // The run's own time (when it ended, was admitted or sent), the one its
      // column sorts by, never the thread's: a run merges long after its
      // implementing thread finished.
      time={runCardTime(t, run, now, stepTime)}
      title={factoryRunCardTitle(t, run, thread.title)}
      hideTitle={hideTitle}
      status={status}
      // No powerline: each of the run's threads has its own worktree and diff,
      // so the card links the threads (under its chips) instead of one branch.
      footerLead={
        <>
          {footerStart}
          <FactoryRunInfoChip
            projectName={projectName}
            stepTime={stepTime}
            diff={gitStatus}
            testId={`factory-board-info-${run.id}`}
          />
          <FactoryRunLastThreadLink run={run} />
          {footerEnd}
        </>
      }
    >
      {children}
    </KanbanCard>
  );
}

/** The time in the step, in the info chip's tooltip, in place of the card's age. */
function runStepTime(run: Props['run'], now: Props['now']) {
  return timeInCurrentStep(run) && run.currentStep ? (
    <FactoryRunTimeInStep run={run} now={now} />
  ) : undefined;
}

/**
 * A run with a thread is the thread's own kanban card (title, footer with
 * links to the run's threads, PR and time, menu) with the run's chips under the title; a run
 * with no thread yet (still queued) is the same card frame with the issue as
 * its title.
 */
export const FactoryRunCard = memo(function FactoryRunCard({
  run,
  projectName,
  now,
  onSelect,
  dependencies = NO_FACTORY_RUN_DEPENDENCIES,
  replacedBy,
  selected,
  selecting,
  onToggleSelected,
  stageChip: stageText,
  stageChipTone,
}: Props) {
  const threadId = factoryRunCardThread(run);
  const thread = useThreadById(threadId);
  // A triage still working has no card thread yet (`threadIds` is empty until a
  // flow step starts one), so the status shows the run's last thread's live pin.
  const statusThread = useThreadById(threadId ?? factoryRunStatusThread(run));
  const gitStatus = useGitStatusForThread(thread);
  const prState = useFactoryRunPrState(run);
  const open = () => onSelect(run);
  const testId = `factory-board-card-${run.id}`;
  const { actions, dialog } = useFactoryRunActions(run.projectId, run, {
    by: replacedBy,
    prState,
  });
  const menuItems = factoryRunMenuItems(run, actions);
  const threadItems = runThreadMenuItems(run);
  const stepTime = runStepTime(run, now);
  const status = (
    <FactoryRunStatus
      run={run}
      thread={thread ?? statusThread}
      selected={selected}
      selecting={selecting}
      onToggleSelected={onToggleSelected}
    />
  );
  const { footerStart, footerEnd, title, hideTitle, body, below } = runCardParts({
    run,
    stageText,
    stageChipTone,
    dependencies,
    onSelect,
    buttons: <FactoryRunCardButtons run={run} actions={actions} />,
  });

  // The action dialogs sit beside the card, never inside it: a portal's React
  // events bubble through the component tree, so a click in a dialog would
  // reach the card's onClick and open the run's side panel.
  if (!thread) {
    return (
      <>
        <QueuedFactoryRunCard
          run={run}
          projectName={projectName}
          now={now}
          testId={testId}
          stepTime={stepTime}
          menuItems={withThreadItems(menuItems, threadItems)}
          status={status}
          footerEnd={footerEnd}
          buttons={below}
          footerStart={footerStart}
          title={title}
          onOpen={open}
        >
          {body}
        </QueuedFactoryRunCard>
        {dialog}
      </>
    );
  }

  return (
    <>
      <ThreadFactoryRunCard
        run={run}
        thread={thread}
        projectName={projectName}
        now={now}
        gitStatus={withRunPullRequest(gitStatus, run, thread.id, prState)}
        testId={testId}
        stepTime={stepTime}
        menuItems={menuItems}
        threadItems={threadItems}
        status={status}
        footerEnd={footerEnd}
        buttons={below}
        footerStart={footerStart}
        hideTitle={hideTitle}
        onOpen={open}
      >
        {body}
      </ThreadFactoryRunCard>
      {dialog}
    </>
  );
});
