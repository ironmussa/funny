import type { Activity, Job, Watcher, WatcherStatus } from '@funny/shared';
import type { TFunction } from 'i18next';
import { Activity as ActivityIcon, Square } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { LoadMoreSentinel } from '@/components/LoadMoreSentinel';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from '@/components/ui/toast';
import { TooltipCode } from '@/components/ui/tooltip-code';
import { openTool } from '@/components/workbench/workbench-controller';
import {
  clearFinishedActivities,
  dismissActivity,
  restoreActivitySnapshot,
} from '@/data/activities/actions';
import { useActivities, useActivityCounts, useActivityProgress } from '@/data/activities/hooks';
import { loadActivities } from '@/data/activities/loaders';
import { cancelJob, cancelWatcher } from '@/data/background/actions';
import { useJobsById, useWatchersById } from '@/data/background/hooks';
import { loadJobs, loadWatchers } from '@/data/background/loaders';
import { useAdjustOnChange } from '@/hooks/use-resettable-state';
import { useTerminalScope } from '@/hooks/use-terminal-scope';
import { canRestoreActivity, canRetryActivity, retryActivity } from '@/lib/activity-retry';
import { openJobLogTerminal } from '@/lib/open-terminal-tab';
import { timeAgo } from '@/lib/thread-utils';
import { cn } from '@/lib/utils';
import { ACTIVE_WATCHER_STATUSES as ACTIVE_STATUSES, formatClock } from '@/lib/watcher-utils';
import { type ActivityPanelTab, useActivityPanelStore } from '@/stores/activity-panel-store';
import { useCloneRetryStore } from '@/stores/clone-retry-store';
import { useRunnerStatusStore } from '@/stores/runner-status-store';
import { findThreadById } from '@/stores/store-bridge';
import { useUIStore } from '@/stores/ui-store';

import { ActivityList } from './ActivityList';
import { PanelRow, RowAction, type PanelRowStatus } from './PanelRow';

function statusLabel(w: Watcher): string {
  switch (w.status) {
    case 'pending':
      return 'pending';
    case 'fired':
      return 'woke agent';
    case 'done':
      return 'concluded';
    case 'cancelled':
      return 'cancelled';
    case 'expired':
      // Distinguish the two terminal causes from the data we have.
      return w.wakeCount >= w.maxWakes ? 'hit wake limit' : 'timed out';
    default:
      return w.status;
  }
}

/**
 * "Started 5m ago" while it runs; once it ended, just how long ago ("5m"),
 * as the Activity tab's rows show it.
 */
function sinceLabel(active: boolean, date: string, t: TFunction, now: number): string {
  const time = timeAgo(date, t, now);
  if (!active) return time;
  return time === t('time.now') ? t('activity.startedNow') : t('activity.startedAgo', { time });
}

/** A watcher's state as the row's icon shows it. */
function watcherRowStatus(status: WatcherStatus): PanelRowStatus {
  switch (status) {
    case 'pending':
      return 'waiting';
    case 'fired':
    case 'done':
      return 'succeeded';
    case 'expired':
      return 'failed';
    default:
      return 'stopped';
  }
}

/** A job's state as the row's icon shows it: an exit other than 0 failed. */
function jobRowStatus(job: Job): PanelRowStatus {
  switch (job.status) {
    case 'running':
      return 'running';
    case 'exited':
      return job.exitCode && job.exitCode !== 0 ? 'failed' : 'succeeded';
    case 'failed':
    case 'killed':
      return 'failed';
    default:
      return 'stopped';
  }
}

function WatcherRow({ watcher, now }: { watcher: Watcher; now: number }) {
  const { t } = useTranslation();
  const isActive = ACTIVE_STATUSES.includes(watcher.status);
  const hover = isActive
    ? `${watcher.label}\nNext wake ${formatClock(watcher.nextWakeAt)} · created ${formatClock(watcher.createdAt)}`
    : `${watcher.label}\n${statusLabel(watcher)} ${formatClock(watcher.updatedAt)} · created ${formatClock(watcher.createdAt)}`;

  return (
    <PanelRow
      testId={`watcher-row-${watcher.id}`}
      dataStatus={watcher.status}
      status={watcherRowStatus(watcher.status)}
      statusLabel={statusLabel(watcher)}
      title={watcher.label}
      hover={hover}
      when={sinceLabel(isActive, isActive ? watcher.createdAt : watcher.updatedAt, t, now)}
      actions={
        isActive ? (
          <RowAction
            label="Stop watcher"
            testId={`watcher-cancel-${watcher.id}`}
            icon={Square}
            onClick={() => void cancelWatcher(watcher.id)}
          />
        ) : null
      }
    />
  );
}

function JobRow({
  job,
  scopeId,
  now,
  onOpened,
}: {
  job: Job;
  scopeId: string | null;
  now: number;
  onOpened: () => void;
}) {
  const { t } = useTranslation();
  const [confirmKill, setConfirmKill] = useState(false);

  const isRunning = job.status === 'running';

  // Open the job's captured output in the existing bottom terminal panel.
  // Opened in the current scope so it surfaces immediately; fall back to the
  // job's thread project if no scope.
  const openLog = () => {
    const projectId = scopeId ?? findThreadById(job.threadId)?.projectId ?? null;
    if (!projectId) return;
    openJobLogTerminal({ job, projectId });
    onOpened();
  };

  const title = job.label || job.command;
  const times = `Started ${formatClock(job.startedAt)}${
    !isRunning ? ` · ended ${formatClock(job.updatedAt)}` : ''
  }`;
  return (
    <>
      <PanelRow
        testId={`job-row-${job.id}`}
        dataStatus={job.status}
        status={jobRowStatus(job)}
        statusLabel={job.status}
        title={title}
        hover={
          <div className="flex flex-col gap-1">
            {job.label && <span>{job.label}</span>}
            <TooltipCode code={job.command} language="bash" />
            <span className="opacity-70">{times}</span>
            <span className="opacity-70">Open output in the terminal panel</span>
          </div>
        }
        when={sinceLabel(isRunning, isRunning ? job.startedAt : job.updatedAt, t, now)}
        onOpen={openLog}
        openLabel={`Open output for ${title}`}
        actions={
          isRunning ? (
            <RowAction
              label="Stop process"
              testId={`job-cancel-${job.id}`}
              icon={Square}
              onClick={() => setConfirmKill(true)}
            />
          ) : null
        }
      />
      <ConfirmDialog
        open={confirmKill}
        onOpenChange={setConfirmKill}
        title="Stop process?"
        description={`This stops the running process: ${job.label || job.command}`}
        confirmLabel="Stop"
        cancelLabel="Cancel"
        variant="destructive"
        onCancel={() => setConfirmKill(false)}
        onConfirm={() => {
          setConfirmKill(false);
          void cancelJob(job.id);
        }}
      />
    </>
  );
}

/** Rows a Jobs or Watchers tab draws at first, and per scroll page after that. */
const BACKGROUND_PAGE_SIZE = 30;

type ActivityEntry =
  | { kind: 'job'; id: string; job: Job; active: boolean; date: string }
  | { kind: 'watcher'; id: string; watcher: Watcher; active: boolean; date: string };

/** Jobs and watchers in one list: active first, then newest first. */
function buildActivityEntries(
  jobsById: Record<string, Job>,
  watchersById: Record<string, Watcher>,
): ActivityEntry[] {
  const items: ActivityEntry[] = [
    ...Object.values(jobsById).map((job) => ({
      kind: 'job' as const,
      id: job.id,
      job,
      active: job.status === 'running',
      date: job.startedAt,
    })),
    ...Object.values(watchersById).map((watcher) => ({
      kind: 'watcher' as const,
      id: watcher.id,
      watcher,
      active: ACTIVE_STATUSES.includes(watcher.status),
      date: watcher.createdAt,
    })),
  ];
  return items.sort((a, b) => Number(b.active) - Number(a.active) || b.date.localeCompare(a.date));
}

/** One kind of background entry (jobs or watchers), active first, loaded as it scrolls. */
function BackgroundEntriesTab({
  kind,
  entries,
  scopeId,
  now,
  onOpened,
}: {
  kind: 'job' | 'watcher';
  entries: ActivityEntry[];
  scopeId: string | null;
  now: number;
  onOpened: () => void;
}) {
  const [visibleCount, setVisibleCount] = useState(BACKGROUND_PAGE_SIZE);
  const items = entries.filter((entry) => entry.kind === kind);
  if (items.length === 0) {
    return <EmptyState fill={false} inset="sm" title="No background activity yet." />;
  }
  const visible = items.slice(0, visibleCount);
  return (
    <ScrollArea className={cn('max-h-96', items.length > 6 && 'h-96')}>
      <div className="flex flex-col gap-0.5">
        {visible.map((entry) =>
          entry.kind === 'job' ? (
            <JobRow
              key={entry.id}
              job={entry.job}
              scopeId={scopeId}
              now={now}
              onOpened={onOpened}
            />
          ) : (
            <WatcherRow key={entry.id} watcher={entry.watcher} now={now} />
          ),
        )}
      </div>
      <LoadMoreSentinel
        hasMore={items.length > visibleCount}
        itemCount={visible.length}
        onLoadMore={() => setVisibleCount((count) => count + BACKGROUND_PAGE_SIZE)}
        testId={`${kind === 'job' ? 'jobs' : 'watchers'}-panel-load-more`}
      />
    </ScrollArea>
  );
}

/** Opens where a failed activity can be retried; true when something opened. */
function openRetryTarget(activity: Activity, navigate: (path: string) => void): boolean {
  return retryActivity(activity, {
    navigate,
    findThread: (threadId) => findThreadById(threadId),
    openCloneForm: (values) => {
      useCloneRetryStore.getState().request(values);
      useUIStore.getState().setAddProjectOpen(true);
    },
    openReviewPane: () => openTool('changes'),
    openWorktrees: () => openTool('worktrees'),
    openPullRequests: () => openTool('prs'),
  });
}

function loadBackgroundLists(): void {
  void loadWatchers();
  void loadJobs();
  void loadActivities();
}

/**
 * Loads the lists once on mount, so the per-thread clocks (ThreadWatcherIndicator)
 * and the footer counters are right without opening the panel (realtime events
 * keep them live afterwards; this button is always mounted, so this fills them
 * app-wide), and again on open. Returns a clock that ticks every second while open.
 */
function useBackgroundLists(open: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  // Opening catches the clock up during render, so the first frame of the
  // panel already shows current times.
  useAdjustOnChange([open], () => {
    if (open) setNow(Date.now());
  });
  useEffect(loadBackgroundLists, []);
  useEffect(() => {
    if (!open) return;
    loadBackgroundLists();
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [open]);
  return now;
}

function PanelTabs() {
  const { t } = useTranslation();
  const tabs: Array<[ActivityPanelTab, string]> = [
    ['activity', t('activity.tabActivity')],
    ['jobs', t('activity.tabJobs')],
    ['watchers', t('activity.tabWatchers')],
  ];
  return (
    <div className="border-border border-b px-2 py-2">
      <TabsList className="w-full">
        {tabs.map(([value, label]) => (
          <TabsTrigger
            key={value}
            value={value}
            className="flex-1"
            data-testid={`activity-panel-tab-${value}`}
          >
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
    </div>
  );
}

/**
 * What the trigger counts: running work and failures. Expanded, two badges
 * after the label; folded to icons, a dot on the icon (red when something failed).
 */
function TriggerCounts({ running, failed }: { running: number; failed: number }) {
  return (
    <>
      {running > 0 && (
        <Badge
          variant="secondary"
          size="xs"
          className="ml-auto shrink-0 group-data-[collapsible=icon]:hidden"
          data-testid="sidebar-activity-running-count"
        >
          {running}
        </Badge>
      )}
      {failed > 0 && (
        <Badge
          variant="destructive"
          size="xs"
          className={cn(
            'shrink-0 group-data-[collapsible=icon]:hidden',
            running === 0 && 'ml-auto',
          )}
          data-testid="sidebar-activity-failed-count"
        >
          {failed}
        </Badge>
      )}
      {(running > 0 || failed > 0) && (
        <span
          aria-hidden
          data-testid="sidebar-activity-dot"
          className={cn(
            'absolute top-1 right-1 hidden size-1.5 rounded-full group-data-[collapsible=icon]:block',
            failed > 0 ? 'bg-destructive' : 'bg-primary',
          )}
        />
      )}
    </>
  );
}

/** The Activity tab: the user's activities, with retry, dismiss and clear. */
function ActivityTab({ now, onClose }: { now: number; onClose: () => void }) {
  const navigate = useNavigate();
  const activities = useActivities();
  const progress = useActivityProgress();
  const runnerOffline = useRunnerStatusStore((s) => s.status === 'offline');
  const { t } = useTranslation();
  const retry = (activity: Activity) => {
    if (openRetryTarget(activity, navigate)) onClose();
  };
  // Restore (track-user-and-scheduled-actions): confirm, then put the snapshot back.
  const [restoring, setRestoring] = useState<Activity | null>(null);
  const [goneSnapshots, setGoneSnapshots] = useState<ReadonlySet<string>>(() => new Set());
  const confirmRestore = async () => {
    const activity = restoring;
    if (!activity) return;
    setRestoring(null);
    const result = await restoreActivitySnapshot(activity);
    if (result.isOk()) {
      toast.success(t('activity.restored'));
    } else if (result.error.type === 'NOT_FOUND') {
      setGoneSnapshots((gone) => new Set(gone).add(activity.id));
      toast.error(t('activity.snapshotGone'));
    } else {
      toast.error(t('activity.restoreFailed'), { description: result.error.message });
    }
  };
  return (
    <>
      <ScrollArea className={cn('max-h-96', activities.length > 6 && 'h-96')}>
        <ActivityList
          activities={activities}
          progress={progress}
          runnerOffline={runnerOffline}
          now={now}
          canRetry={canRetryActivity}
          onRetry={retry}
          canRestore={(activity) =>
            !goneSnapshots.has(activity.id) && canRestoreActivity(activity, now)
          }
          onRestore={setRestoring}
          onDismiss={(activity) => void dismissActivity(activity.id)}
          onClearFinished={() => void clearFinishedActivities()}
        />
      </ScrollArea>
      <ConfirmDialog
        open={!!restoring}
        onOpenChange={(open) => {
          if (!open) setRestoring(null);
        }}
        title={t('activity.restoreTitle')}
        description={t('activity.restoreDescription', { title: restoring?.title ?? '' })}
        confirmLabel={t('activity.restore')}
        onCancel={() => setRestoring(null)}
        onConfirm={() => void confirmRestore()}
      />
    </>
  );
}

/**
 * The global sidebar's background panel, one item of its view menu (track-background-activities): the
 * Activity tab lists the operations the user started (clone, worktree setup,
 * git workflow) from the server's activity rows; the Jobs and Watchers tabs
 * list the agents' `funny_run_command` processes and `funny_watch` snoozes as
 * before. The button counts what is running and what failed.
 */
export function ActivityPanelButton() {
  const { t } = useTranslation();
  const open = useActivityPanelStore((s) => s.open);
  const setOpen = useActivityPanelStore((s) => s.setOpen);
  const tab = useActivityPanelStore((s) => s.tab);
  const setTab = useActivityPanelStore((s) => s.setTab);
  const now = useBackgroundLists(open);
  const { scopeId } = useTerminalScope();
  const watchersById = useWatchersById();
  const jobsById = useJobsById();
  const counts = useActivityCounts();

  const entries = useMemo(
    () => buildActivityEntries(jobsById, watchersById),
    [jobsById, watchersById],
  );
  const runningCount = counts.running + entries.filter((entry) => entry.active).length;
  const label = t('activity.title');

  return (
    <SidebarMenuItem>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <SidebarMenuButton
            variant="muted"
            isActive={open}
            tooltip={label}
            aria-label={label}
            className="relative"
            data-testid="sidebar-activity"
          >
            <ActivityIcon />
            <span>{label}</span>
            <TriggerCounts running={runningCount} failed={counts.failed} />
          </SidebarMenuButton>
        </PopoverTrigger>
        <PopoverContent
          side="right"
          align="start"
          padding="xs"
          className="w-96"
          data-testid="activity-panel"
        >
          <Tabs
            value={tab}
            // SAFETY: value comes from the triggers in PanelTabs, whose values are only ActivityPanelTab entries.
            onValueChange={(value) => setTab(value as ActivityPanelTab)}
          >
            <PanelTabs />
            <TabsContent value="activity" className="mt-1">
              <ActivityTab now={now} onClose={() => setOpen(false)} />
            </TabsContent>
            <TabsContent value="jobs" className="mt-1" data-testid="watcher-panel">
              <BackgroundEntriesTab
                kind="job"
                entries={entries}
                scopeId={scopeId}
                now={now}
                onOpened={() => setOpen(false)}
              />
            </TabsContent>
            <TabsContent value="watchers" className="mt-1" data-testid="watchers-tab">
              <BackgroundEntriesTab
                kind="watcher"
                entries={entries}
                scopeId={scopeId}
                now={now}
                onOpened={() => setOpen(false)}
              />
            </TabsContent>
          </Tabs>
        </PopoverContent>
      </Popover>
    </SidebarMenuItem>
  );
}
