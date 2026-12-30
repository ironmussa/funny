import type { InboxItem, RunTriageStatus } from '@funny/shared';
import { Check, RotateCcw, X } from 'lucide-react';
import { type MouseEvent, type RefObject, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { useFactoryBoardColumnTitles } from '@/components/factory-board/column-titles';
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
import { timeAgo } from '@/lib/thread-utils';
import { cn } from '@/lib/utils';
import { isThreadUnread, useThreadReadStore } from '@/stores/thread-read-store';

import { issuesByRelevance, type IssueStage, issueStage } from './issue-stage';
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

/** The quick triage actions a run offers on hover, by its current status. */
function RowActions({ runId, status }: { runId: string; status: RunTriageStatus }) {
  const { t } = useTranslation();
  const act = (next: RunTriageStatus) => (e: MouseEvent) => {
    e.stopPropagation();
    void triageRun(runId, next);
  };
  return (
    <>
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

/** That the run failed, or the issues it opened and where they are in the factory. */
function RunTags({
  runId,
  failed,
  issueCount,
  stage,
}: {
  runId: string;
  failed: boolean;
  issueCount: number;
  /** Of the issue to tell about first. */
  stage: IssueStage | undefined;
}) {
  const { t } = useTranslation();
  if (!failed && !stage) return null;
  return (
    <span className="flex min-w-0 flex-wrap gap-1" data-testid={`inbox-row-tags-${runId}`}>
      {failed && <LabelBadge tone="danger">{t('automationInbox.error', 'Error')}</LabelBadge>}
      {stage && (
        <>
          <LabelBadge tone="neutral">
            {t('automationInbox.issueCount', { count: issueCount })}
          </LabelBadge>
          <LabelBadge tone={stage.tone}>{stage.label}</LabelBadge>
        </>
      )}
    </span>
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
  const titles = useFactoryBoardColumnTitles();
  const issues = issuesByRelevance(run.issues ?? []).map((issue) => ({
    number: issue.number,
    stage: issueStage(t, titles, issue),
  }));
  const when = run.completedAt ?? run.startedAt;
  const name = (
    <span className={cn('truncate', ROW_TITLE)}>
      <HighlightText text={automation.name} query={search} />
    </span>
  );
  const details = [runStateLabel(t, state), when && formatArrival(when, i18n.language)]
    .filter(Boolean)
    .join(' · ');

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-describedby={describedBy}
          data-testid={`inbox-row-open-${run.id}`}
          onClick={() => onOpen(item)}
          className={cn(ROW_MAIN, 'cursor-pointer')}
        >
          {name}
          <RunTags
            runId={run.id}
            failed={state === 'failed'}
            issueCount={issues.length}
            stage={issues[0]?.stage}
          />
        </button>
      </TooltipTrigger>
      {/* Beside the row, as a thread row's card: it covers no other row. */}
      <TooltipContent anchor={rowRef} side="right">
        <p>{automation.name}</p>
        <p>{details}</p>
        {issues.map(({ number, stage }) => (
          <p key={number}>{`#${number} · ${stage.label}`}</p>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * One automation run in the inbox, with the look of a thread row
 * (`sidebar/row-parts`): the automation's name and its status or how long ago it arrived,
 * which gives way to the triage actions on hover, over the tags of an error or
 * of the issues it opened. Its tooltip has the full name, the state, the exact
 * time and where each issue is. Clicking the row opens the run's thread,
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
            <RowActions runId={run.id} status={run.triageStatus} />
          </RowHoverActions>
        )}
      </div>
    </div>
  );
}
