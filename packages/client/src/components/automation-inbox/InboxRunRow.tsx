import type { AutomationRunIssue, InboxItem, RunTriageStatus } from '@funny/shared';
import { Check, Play, RotateCcw, X } from 'lucide-react';
import { type MouseEvent, type RefObject, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { useRunAgain } from '@/components/automation-recovery/use-run-recovery';
import { useFactoryBoardColumnTitles } from '@/components/factory-board/column-titles';
import { IssueChip } from '@/components/IssueChip';
import {
  ROW_END,
  ROW_MAIN,
  ROW_TITLE,
  rowClass,
  RowHoverActions,
  RowRestSlot,
  TITLE_LINE_HEIGHT,
} from '@/components/sidebar/row-parts';
import { RowStatusDot } from '@/components/thread/ThreadStatusPin';
import { HighlightText } from '@/components/ui/highlight-text';
import { LabelBadge } from '@/components/ui/label-badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { TriCheckbox } from '@/components/ui/tri-checkbox';
import { triageRun } from '@/data/automations/actions';
import { useGitHubItem } from '@/data/pull-requests/hooks';
import { timeAgo } from '@/lib/thread-utils';
import { cn } from '@/lib/utils';
import { isThreadUnread, useThreadReadStore } from '@/stores/thread-read-store';

import { issuesByStage } from './issue-stage';
import { runStateLabel } from './RunStateDot';
import { type RunShownState, useRunShownState } from './use-run-state';

/** When the run arrived: day and minute (the year too when it is not this
 *  one), so two runs a few minutes apart read differently. */
function formatArrival(when: string, locale: string): string {
  const date = new Date(when);
  const options: Intl.DateTimeFormatOptions = {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  };
  if (date.getFullYear() !== new Date().getFullYear()) options.year = 'numeric';
  return date.toLocaleString(locale, options);
}

/** Run a failed run again, and open the run that answers it. */
function RunAgainButton({ item: { run, automation } }: { item: InboxItem }) {
  const { t } = useTranslation();
  const { starting, again } = useRunAgain();
  return (
    <TooltipIconButton
      variant="muted"
      tooltip={t('automationRecovery.runAgain')}
      disabled={starting}
      data-testid={`inbox-row-again-${run.id}`}
      onClick={(e: MouseEvent) => {
        e.stopPropagation();
        void again(run.id, automation);
      }}
    >
      <Play className="icon-sm" />
    </TooltipIconButton>
  );
}

/** The quick actions a run offers on hover: running a failed one again, and triage by its status. */
function RowActions({ item }: { item: InboxItem }) {
  const { t } = useTranslation();
  const { id: runId, triageStatus: status } = item.run;
  const act = (next: RunTriageStatus) => (e: MouseEvent) => {
    e.stopPropagation();
    void triageRun(runId, next);
  };
  return (
    <>
      {item.run.status === 'failed' && <RunAgainButton item={item} />}
      {status !== 'reviewed' && (
        <TooltipIconButton
          variant="muted"
          tooltip={t('automationInbox.markReviewed')}
          data-testid={`inbox-row-review-${runId}`}
          onClick={act('reviewed')}
        >
          <Check className="icon-sm" />
        </TooltipIconButton>
      )}
      {status !== 'dismissed' && (
        <TooltipIconButton
          variant="muted"
          tooltip={t('automationInbox.dismiss')}
          data-testid={`inbox-row-dismiss-${runId}`}
          onClick={act('dismissed')}
        >
          <X className="icon-sm" />
        </TooltipIconButton>
      )}
      {status !== 'pending' && (
        <TooltipIconButton
          variant="muted"
          tooltip={t('automationInbox.moveToPending')}
          data-testid={`inbox-row-pending-${runId}`}
          onClick={act('pending')}
        >
          <RotateCcw className="icon-sm" />
        </TooltipIconButton>
      )}
    </>
  );
}

type RowStatus = 'running' | 'waiting' | 'failed' | 'unread';

/**
 * What the row shows in place of its time, as a thread row does
 * (`useThreadStatusRest`): a run that works, waits
 * for the user or failed, or one that ended and
 * whose thread was not opened since. None for a run that was read.
 */
function useRunRowStatus({ thread }: InboxItem, state: RunShownState): RowStatus | null {
  const unread = useThreadReadStore(
    (s) => !!thread && isThreadUnread(s.readAt, thread.id, thread.completedAt),
  );
  if (state === 'waiting' || state === 'failed') return state;
  if (state === 'running' || state === 'checking') return 'running';
  return unread ? 'unread' : null;
}

/** The row's status, or how long ago the run arrived. */
function RunRest({
  run,
  state,
  status,
  descriptionId,
  now,
}: {
  run: InboxItem['run'];
  state: RunShownState;
  status: RowStatus | null;
  descriptionId: string;
  now: number;
}) {
  const { t } = useTranslation();
  const when = run.completedAt ?? run.startedAt;
  const time = when ? timeAgo(when, t, now) : '';
  const label = status === 'unread' ? t('thread.status.unread', 'Unread') : runStateLabel(t, state);
  return (
    <RowRestSlot
      glyph={status && <RowStatusDot status={status} />}
      text={`${label} · ${time}`}
      descriptionId={descriptionId}
      time={time}
      testId={`inbox-row-rest-${run.id}`}
    />
  );
}

/**
 * An issue the run opened, as the chip every issue has. GitHub is asked whether
 * it is open, except for one whose run merged: its pull request closed it.
 */
function RunIssueChip({
  issue: { number, url, factory },
  projectId,
}: {
  issue: AutomationRunIssue;
  projectId: string;
}) {
  const merged = factory?.state === 'merged';
  const item = useGitHubItem(projectId, number, !merged);
  return (
    // Over the row's button, which covers the row.
    <span className="relative z-1 flex">
      <IssueChip
        projectId={projectId}
        number={number}
        closed={item ? item.state !== 'open' : merged}
        githubUrl={url}
        // No icon until its state is known.
        showStateIcon={merged || !!item}
        data-testid={`inbox-row-issue-${number}`}
      />
    </span>
  );
}

/** That the run failed, and the issues it opened with where they are in the factory. */
function RunTags({
  run: { id, issues },
  projectId,
  failed,
}: {
  run: InboxItem['run'];
  projectId: string;
  failed: boolean;
}) {
  const { t } = useTranslation();
  const titles = useFactoryBoardColumnTitles();
  if (!failed && !issues) return null;
  return (
    <div className="flex min-w-0 flex-wrap gap-x-2 gap-y-1" data-testid={`inbox-row-tags-${id}`}>
      {failed && <LabelBadge tone="danger">{t('automationInbox.error', 'Error')}</LabelBadge>}
      {issuesByStage(t, titles, issues ?? []).map((group) => (
        <div
          key={group.stage?.label ?? ''}
          className="flex min-w-0 flex-wrap items-center gap-1"
          data-testid={`inbox-row-issues-${id}`}
        >
          {group.issues.map((issue) => (
            <RunIssueChip key={issue.number} issue={issue} projectId={projectId} />
          ))}
          {group.stage && <LabelBadge tone={group.stage.tone}>{group.stage.label}</LabelBadge>}
        </div>
      ))}
    </div>
  );
}

/** The row's name, which opens the run, with the full details in its tooltip. */
function RowMain({
  item,
  state,
  search,
  rowRef,
  describedBy,
  onOpen,
}: {
  item: InboxItem;
  state: RunShownState;
  search: string;
  rowRef: RefObject<HTMLDivElement | null>;
  /** The element that says the row's status, when it shows one. */
  describedBy: string | undefined;
  onOpen: (item: InboxItem) => void;
}) {
  const { t, i18n } = useTranslation();
  const { run, automation } = item;
  const when = run.completedAt ?? run.startedAt;
  const details = [runStateLabel(t, state), when && formatArrival(when, i18n.language)]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className={cn(ROW_MAIN, 'relative')}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-describedby={describedBy}
            data-testid={`inbox-row-open-${run.id}`}
            onClick={() => onOpen(item)}
            // It covers the tags too: they cannot be inside it, since an issue is a button.
            className={cn(
              'cursor-pointer truncate text-left after:absolute after:inset-0',
              ROW_TITLE,
            )}
          >
            <HighlightText text={automation.name} query={search} />
          </button>
        </TooltipTrigger>
        {/* Beside the row, as a thread row's card: it covers no other row. */}
        <TooltipContent anchor={rowRef} side="right">
          <p>{automation.name}</p>
          <p>{details}</p>
        </TooltipContent>
      </Tooltip>
      <RunTags run={run} projectId={automation.projectId} failed={state === 'failed'} />
    </div>
  );
}

/**
 * One automation run in the inbox, with the look of a thread row
 * (`sidebar/row-parts`): the automation's name and its status or how long ago it arrived,
 * which gives way to the triage actions on hover, over the tags of an error or
 * of the issues it opened. Its tooltip has the full name, the state and the
 * exact time. An issue opens in funny's issue view. Clicking the row opens the run's thread,
 * or the run's own page when it started no agent (`InboxRunPage`).
 */
export function InboxRunRow({
  item,
  checked,
  selecting,
  active = false,
  search,
  now,
  onCheck,
  onOpen,
}: {
  item: InboxItem;
  checked: boolean;
  /** Some run is selected: every row shows its checkbox, not only the hovered one. */
  selecting: boolean;
  /** It is the run open beside the inbox. */
  active?: boolean;
  search: string;
  now: number;
  /** `shift`: extend the selection from the last checked row. */
  onCheck: (runId: string, shift: boolean) => void;
  onOpen: (item: InboxItem) => void;
}) {
  const { t } = useTranslation();
  const { run, automation } = item;
  const rowRef = useRef<HTMLDivElement>(null);
  const state = useRunShownState(run, item.thread);
  const status = useRunRowStatus(item, state);
  const descriptionId = useId();
  const rest = (
    <RunRest run={run} state={state} status={status} descriptionId={descriptionId} now={now} />
  );

  return (
    <div
      ref={rowRef}
      data-testid={`inbox-row-${run.id}`}
      className={cn(rowClass(active), checked && !active && 'bg-accent/60')}
      aria-current={active || undefined}
    >
      {/* Its place is always kept: showing the checkbox never moves the name. */}
      <div
        className={cn(
          'mt-1.5 flex shrink-0 items-center pl-2',
          TITLE_LINE_HEIGHT,
          !selecting &&
            'opacity-0 group-focus-within/thread:opacity-100 group-hover/thread:opacity-100 pointer-coarse:opacity-100',
        )}
      >
        <TriCheckbox
          state={checked ? 'checked' : 'unchecked'}
          aria-label={t('automationInbox.selectRun', { name: automation.name })}
          data-testid={`inbox-row-check-${run.id}`}
          onToggle={(e) => onCheck(run.id, e.shiftKey)}
        />
      </div>

      <RowMain
        item={item}
        state={state}
        search={search}
        rowRef={rowRef}
        describedBy={status ? descriptionId : undefined}
        onOpen={onOpen}
      />

      <div className={ROW_END}>
        {run.status === 'running' ? (
          // A running run has nothing to review yet.
          rest
        ) : (
          <RowHoverActions rest={rest} selected={active}>
            <RowActions item={item} />
          </RowHoverActions>
        )}
      </div>
    </div>
  );
}
