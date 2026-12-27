import type { Activity } from '@funny/shared';
import { RotateCcw, Undo2, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { LoadMoreSentinel } from '@/components/LoadMoreSentinel';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { type ActivityTarget, activityTargetLabelKey } from '@/lib/activity-target';
import { timeAgo } from '@/lib/thread-utils';

import { PanelRow, RowAction, type PanelRowStatus } from './PanelRow';

/**
 * The Activity tab of the sidebar footer panel (track-background-activities):
 * the user's clones, worktree setups and git workflows, and what funny did on
 * its own (track-funny-actions). A row shows its status icon, title and time,
 * plus the error or current step when there is one; a finished row's effects
 * are in the title's hover text. A click opens what the row is about, where
 * there is something to open (`lib/activity-target.ts`). Rows come ordered
 * (running first, then finished newest first) from `useActivities`.
 */

export interface ActivityListProps {
  activities: Activity[];
  progress: Record<string, number>;
  /** The user's runner is not connected: running rows may never report again. */
  runnerOffline: boolean;
  now: number;
  /** What a click on the row opens; null for a row that is not clickable. */
  targetOf?: (activity: Activity) => ActivityTarget | null;
  onOpen?: (target: ActivityTarget) => void;
  canRetry: (activity: Activity) => boolean;
  onRetry: (activity: Activity) => void;
  /** Whether the row offers Restore (an undo snapshot it can still put back). */
  canRestore?: (activity: Activity) => boolean;
  onRestore?: (activity: Activity) => void;
  onDismiss: (activity: Activity) => void;
  onClearFinished: () => void;
}

/** An activity's state as the row's icon shows it. */
function rowStatus(status: Activity['status']): PanelRowStatus {
  if (status === 'running' || status === 'succeeded' || status === 'failed') return status;
  return 'stopped';
}

/** The second line of a row: the error, why it stopped, or the current step. */
function activityDetail(
  activity: Activity,
  percent: number | undefined,
  offline: boolean,
  t: (key: string) => string,
): string | null {
  if (activity.status === 'failed') return activity.error;
  if (activity.status === 'interrupted') return t('activity.interrupted');
  if (offline) return t('activity.runnerOffline');
  if (activity.status !== 'running') return null;
  const parts = [activity.step, percent !== undefined ? `${percent}%` : null].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/**
 * The effects of a row, one line per distinct effect and target; repeats (two
 * terminals named zsh) are counted.
 */
function groupEffects(effects: NonNullable<Activity['effects']>) {
  const groups = new Map<string, { effect: string; target: string; count: number }>();
  for (const { effect, target } of effects) {
    const key = `${effect}:${target}`;
    const group = groups.get(key);
    if (group) group.count += 1;
    else groups.set(key, { effect, target, count: 1 });
  }
  return [...groups.entries()];
}

/**
 * The row's hover text: its full title, what it removed, stopped or changed,
 * and what a click opens. The row itself shows only the title and the time.
 */
function rowHoverText(
  activity: Activity,
  target: ActivityTarget | null,
  t: (key: string) => string,
): string {
  const finished = activity.status !== 'running';
  const effects = groupEffects((finished && activity.effects) || []).map(
    ([, { effect, target: name, count }]) =>
      `${t(`activity.effects.${effect}`)}: ${name}${count > 1 ? ` ×${count}` : ''}`,
  );
  return [activity.title, ...effects, ...(target ? [t(activityTargetLabelKey(target))] : [])].join(
    '\n',
  );
}

/** Retry, restore and dismiss for one row. */
function RowActions({
  activityId,
  canRetry,
  onRetry,
  canRestore,
  onRestore,
  dismissable,
  onDismiss,
}: {
  activityId: string;
  canRetry: boolean;
  onRetry: () => void;
  canRestore: boolean;
  onRestore: () => void;
  dismissable: boolean;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {canRetry ? (
        <RowAction
          label={t('activity.retry')}
          testId={`activity-item-retry-${activityId}`}
          icon={RotateCcw}
          onClick={onRetry}
        />
      ) : null}
      {canRestore ? (
        <RowAction
          label={t('activity.restore')}
          testId={`activity-item-restore-${activityId}`}
          icon={Undo2}
          onClick={onRestore}
        />
      ) : null}
      {dismissable ? (
        <RowAction
          label={t('activity.dismiss')}
          testId={`activity-item-dismiss-${activityId}`}
          icon={X}
          onClick={onDismiss}
        />
      ) : null}
    </>
  );
}

function ActivityRow({
  activity,
  percent,
  runnerOffline,
  now,
  target,
  onOpen,
  canRetry,
  onRetry,
  canRestore,
  onRestore,
  onDismiss,
}: {
  activity: Activity;
  percent: number | undefined;
  runnerOffline: boolean;
  now: number;
  target: ActivityTarget | null;
  onOpen: (target: ActivityTarget) => void;
  canRetry: boolean;
  onRetry: () => void;
  canRestore: boolean;
  onRestore: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const running = activity.status === 'running';
  const offline = running && runnerOffline;
  // A running row is dismissable only when its runner is gone.
  const dismissable = !running || offline;
  const detail = activityDetail(activity, percent, offline, t);
  const when = timeAgo(activity.endedAt ?? activity.startedAt, t, now);

  return (
    <PanelRow
      testId={`activity-item-${activity.id}`}
      dataStatus={activity.status}
      status={rowStatus(activity.status)}
      statusLabel={activity.status}
      title={activity.title}
      hover={rowHoverText(activity, target, t)}
      titleTestId={`activity-item-title-${activity.id}`}
      when={when}
      detail={detail}
      detailTestId={`activity-item-detail-${activity.id}`}
      onOpen={target ? () => onOpen(target) : undefined}
      openTestId={`activity-item-open-${activity.id}`}
      actions={
        <RowActions
          activityId={activity.id}
          canRetry={canRetry}
          onRetry={onRetry}
          canRestore={canRestore}
          onRestore={onRestore}
          dismissable={dismissable}
          onDismiss={onDismiss}
        />
      }
    />
  );
}

const noTarget = () => null;
const cannotRestore = () => false;

/**
 * Rows drawn when the panel opens, and per scroll page after that. A user
 * keeps up to 500 activities, each row with its tooltips, and the panel's
 * clock redraws them every second: drawing them all made the panel take
 * seconds to open.
 */
export const ACTIVITY_PAGE_SIZE = 30;
const ignore = () => {};

export function ActivityList({
  activities,
  progress,
  runnerOffline,
  now,
  targetOf = noTarget,
  onOpen = ignore,
  canRetry,
  onRetry,
  canRestore = cannotRestore,
  onRestore = ignore,
  onDismiss,
  onClearFinished,
}: ActivityListProps) {
  const { t } = useTranslation();
  const hasFinished = activities.some((a) => a.status !== 'running');
  const [visibleCount, setVisibleCount] = useState(ACTIVITY_PAGE_SIZE);
  const visible = activities.slice(0, visibleCount);

  if (activities.length === 0) {
    return (
      <EmptyState
        fill={false}
        inset="sm"
        title={t('activity.empty')}
        testId="activity-panel-empty"
      />
    );
  }

  return (
    <div className="flex flex-col gap-0.5" data-testid="activity-panel-list">
      {visible.map((activity) => (
        <ActivityRow
          key={activity.id}
          activity={activity}
          percent={progress[activity.id]}
          runnerOffline={runnerOffline}
          now={now}
          target={targetOf(activity)}
          onOpen={onOpen}
          canRetry={canRetry(activity)}
          onRetry={() => onRetry(activity)}
          canRestore={canRestore(activity)}
          onRestore={() => onRestore(activity)}
          onDismiss={() => onDismiss(activity)}
        />
      ))}
      <LoadMoreSentinel
        hasMore={activities.length > visibleCount}
        itemCount={visible.length}
        onLoadMore={() => setVisibleCount((count) => count + ACTIVITY_PAGE_SIZE)}
        testId="activity-panel-load-more"
      />
      {hasFinished ? (
        <Button
          variant="ghost-divided"
          className="mt-1 w-full"
          data-testid="activity-panel-clear-finished"
          onClick={onClearFinished}
        >
          {t('activity.clearFinished')}
        </Button>
      ) : null}
    </div>
  );
}
