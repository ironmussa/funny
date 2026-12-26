import type { Job, Watcher } from '@funny/shared';
import { AlarmClock, SquareTerminal } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { ActivityChipPopover } from '@/components/thread/ActivityChipPopover';
import { ActivityLine } from '@/components/thread/ActivityLine';
import { formatElapsed } from '@/components/thread/ThreadActionRunsIndicator';
import { badgeVariants } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useThreadJobsById, useThreadWatchersById } from '@/data/background/hooks';
import { useTerminalScope } from '@/hooks/use-terminal-scope';
import { openJobLogTerminal } from '@/lib/open-terminal-tab';
import { isScratch } from '@/lib/thread-variant';
import { cn } from '@/lib/utils';
import {
  formatCountdown,
  selectActiveWatchersForThread,
  selectRunningJobsForThread,
} from '@/lib/watcher-utils';
import { findThreadById } from '@/stores/store-bridge';
import { SCRATCH_TERMINAL_SCOPE_ID } from '@/stores/terminal-store';

/**
 * Background activity funny is tracking for a thread, shown in the sidebar
 * row and right of the title on kanban cards and the virtual
 * thread list:
 *
 * - a terminal chip while a background job is RUNNING (funny_run_command), `×n` when
 *   several run; a click opens the list of jobs, and a click on a job opens its
 *   output in the terminal panel;
 * - an alarm clock chip, styled like the jobs chip, while a watcher is PENDING
 *   (funny_watch snooze), `×n` when several wait, with the countdown to its next
 *   wake in the tooltip.
 *
 * Each kind has its own icon so the user can tell "a process is running" from
 * "the agent will wake up later". Renders nothing when there is no active
 * background work, so layouts are unaffected in the common case.
 */
export function ThreadWatcherIndicator({
  threadId,
  className,
}: {
  threadId: string;
  className?: string;
}) {
  const { jobs, watchers } = useThreadBackgroundActivity(threadId);

  if (watchers.length === 0 && jobs.length === 0) return null;

  return (
    <span className={cn('flex shrink-0 items-center gap-1', className)}>
      {jobs.length > 0 && <JobsChip threadId={threadId} jobs={jobs} />}
      {watchers.length > 0 && (
        <WatcherIcon threadId={threadId} count={watchers.length} nextWakeAt={nextWake(watchers)} />
      )}
    </span>
  );
}

/** The thread's running background jobs and pending watchers. */
function useThreadBackgroundActivity(threadId: string) {
  const threadWatchers = useThreadWatchersById(threadId);
  const threadJobs = useThreadJobsById(threadId);
  const watchers = useMemo(
    () => selectActiveWatchersForThread(threadWatchers, threadId),
    [threadWatchers, threadId],
  );
  const jobs = useMemo(
    () => selectRunningJobsForThread(threadJobs, threadId),
    [threadJobs, threadId],
  );
  return { jobs, watchers };
}

/** Whether the thread has a running background job or a pending watcher. */
export function useThreadHasBackgroundActivity(threadId: string): boolean {
  const { jobs, watchers } = useThreadBackgroundActivity(threadId);
  return jobs.length > 0 || watchers.length > 0;
}

/** The terminal scope of a job's thread: its project, or the scratch scope. */
export function jobThreadScope(threadId: string | null | undefined): string | null {
  const thread = threadId ? findThreadById(threadId) : undefined;
  if (!thread) return null;
  return isScratch(thread) ? SCRATCH_TERMINAL_SCOPE_ID : thread.projectId || null;
}

/**
 * Opens a job's captured output in the bottom terminal panel, in the current
 * terminal scope so it surfaces at once; falls back to the thread's own scope.
 */
function useOpenJobLog(onOpened: () => void) {
  const { scopeId } = useTerminalScope();
  return (job: Job) => {
    const projectId = scopeId ?? jobThreadScope(job.threadId);
    if (!projectId) return;
    openJobLogTerminal({ job, projectId });
    onOpened();
  };
}

/** The running jobs and the pending watchers in a thread row's card; nothing without any. */
export function ThreadBackgroundList({
  threadId,
  onOpened,
}: {
  threadId: string;
  /** A job's output was opened. */
  onOpened: () => void;
}) {
  const { jobs, watchers } = useThreadBackgroundActivity(threadId);
  const openLog = useOpenJobLog(onOpened);
  return (
    <>
      {jobs.length > 0 && <JobsList jobs={jobs} onOpenLog={openLog} />}
      {watchers.length > 0 && (
        <WatchersList watchers={watchers} testId={`thread-row-watchers-${threadId}`} />
      )}
    </>
  );
}

/** What each pending watcher waits for, and the countdown to its next wake. */
function WatchersList({ watchers, testId }: { watchers: Watcher[]; testId: string }) {
  const now = useSecondTick();
  return (
    <div className="flex max-w-sm flex-col gap-1 text-xs" data-testid={testId}>
      <span className="font-medium">{watchersLabel(watchers.length)}</span>
      {watchers.map((watcher) => (
        <div key={watcher.id} data-testid={`thread-watcher-${watcher.id}`}>
          <ActivityLine
            icon={<AlarmClock className="size-3.5 shrink-0" aria-hidden="true" />}
            state={`next wake ${formatCountdown(watcher.nextWakeAt, now)}`}
          >
            {watcher.label}
          </ActivityLine>
        </div>
      ))}
    </div>
  );
}

function watchersLabel(count: number): string {
  return `${count} ${count === 1 ? 'watcher' : 'watchers'}`;
}

/** The time now, every second: only for what shows a countdown. */
function useSecondTick(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function nextWake(watchers: { nextWakeAt: number }[]): number {
  return Math.min(...watchers.map((w) => w.nextWakeAt));
}

/** `1 watcher · next wake 2m`, counting down while it is shown. */
function WatcherCountdown({ count, nextWakeAt }: { count: number; nextWakeAt: number }) {
  const now = useSecondTick();
  return <>{`${watchersLabel(count)} · next wake ${formatCountdown(nextWakeAt, now)}`}</>;
}

/** The running background jobs' chip; a click opens the list of jobs. */
function JobsChip({ threadId, jobs }: { threadId: string; jobs: Job[] }) {
  const label = `${jobs.length} background job${jobs.length === 1 ? '' : 's'} running`;
  const [open, setOpen] = useState(false);
  const openLog = useOpenJobLog(() => setOpen(false));

  return (
    <ActivityChipPopover
      icon={<SquareTerminal className="icon-xs" aria-hidden="true" />}
      label={label}
      count={jobs.length}
      testIds={{
        chip: `thread-job-indicator-${threadId}`,
        count: `thread-job-count-${threadId}`,
        popover: `thread-job-popover-${threadId}`,
      }}
      open={open}
      onOpenChange={setOpen}
    >
      <JobsList jobs={jobs} onOpenLog={openLog} />
    </ActivityChipPopover>
  );
}

/**
 * What each running job is: its label (or command), the command and how long it
 * has run. A click on a job opens its output in the terminal panel.
 */
function JobsList({ jobs, onOpenLog }: { jobs: Job[]; onOpenLog: (job: Job) => void }) {
  const now = useSecondTick();
  return (
    <div className="flex max-w-sm flex-col gap-1 text-xs">
      <span className="font-medium">
        {jobs.length} background job{jobs.length === 1 ? '' : 's'} running
      </span>
      {jobs.map((job) => (
        <button
          type="button"
          key={job.id}
          onClick={() => onOpenLog(job)}
          className="hover:bg-accent focus-visible:bg-accent -mx-1.5 flex flex-col gap-0.5 rounded px-1.5 py-1 text-left"
          data-testid={`thread-job-tooltip-${job.id}`}
        >
          <ActivityLine
            icon={<SquareTerminal className="size-3.5 shrink-0" aria-hidden="true" />}
            state={`Running · ${formatElapsed(now - Date.parse(job.startedAt))}`}
          >
            {job.label || <code className="font-mono text-xs">{job.command}</code>}
          </ActivityLine>
          {job.label && (
            // Under the label, past the icon.
            <code className="text-muted-foreground line-clamp-2 pl-5 font-mono text-xs break-all">
              {job.command}
            </code>
          )}
        </button>
      ))}
    </div>
  );
}

/**
 * The pending watchers as a chip with the jobs chip's look: the alarm clock,
 * plus `×n` when more than one waits. Its tooltip counts down to the next wake.
 */
function WatcherIcon({
  threadId,
  count,
  nextWakeAt,
}: {
  threadId: string;
  count: number;
  nextWakeAt: number;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn(
            badgeVariants({ variant: 'chip', size: 'stat-group' }),
            'text-status-warning',
          )}
          data-testid={`thread-watcher-indicator-${threadId}`}
        >
          <AlarmClock className="icon-xs" aria-hidden="true" />
          {count > 1 && (
            <span className="font-mono" data-testid={`thread-watcher-count-${threadId}`}>
              ×{count}
            </span>
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">
        <WatcherCountdown count={count} nextWakeAt={nextWakeAt} />
      </TooltipContent>
    </Tooltip>
  );
}
