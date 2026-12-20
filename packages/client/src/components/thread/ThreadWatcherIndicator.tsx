import type { Job } from '@funny/shared';
import { AlarmClock, SquareTerminal } from 'lucide-react';
import { useEffect, useMemo, useState, type SyntheticEvent } from 'react';

import { badgeVariants } from '@/components/ui/badge';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useThreadJobsById, useThreadWatchersById } from '@/data/background/hooks';
import { useTerminalScope } from '@/hooks/use-terminal-scope';
import { openJobLogTerminal } from '@/lib/open-terminal-tab';
import { isScratch } from '@/lib/thread-variant';
import { cn } from '@/lib/utils';
import {
  formatClock,
  formatCountdown,
  selectActiveWatchersForThread,
  selectRunningJobsForThread,
} from '@/lib/watcher-utils';
import { findThreadById } from '@/stores/store-bridge';
import { SCRATCH_TERMINAL_SCOPE_ID } from '@/stores/terminal-store';

/**
 * Background activity funny is tracking for a thread, shown in the sidebar
 * row's second line and right of the title on kanban cards and the virtual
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
        <WatcherIcon
          threadId={threadId}
          count={watchers.length}
          nextWakeAt={Math.min(...watchers.map((w) => w.nextWakeAt))}
        />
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

/** Keeps a click or key press on the chip (or its portaled popover) from reaching the row. */
const stopRowEvent = (e: SyntheticEvent) => e.stopPropagation();

/**
 * The running background jobs as a chip on the `chip` fill (the git stats
 * chip's look): the terminal icon, plus `×n` when more than one runs. A click
 * (not a hover) opens the list of jobs; the click never reaches the row, so it
 * does not open the thread.
 */
function JobsChip({ threadId, jobs }: { threadId: string; jobs: Job[] }) {
  const label = `${jobs.length} background job${jobs.length === 1 ? '' : 's'} running`;
  const [open, setOpen] = useState(false);
  const { scopeId } = useTerminalScope();

  // Open the job's captured output in the bottom terminal panel, in the current
  // terminal scope so it surfaces at once; fall back to the thread's own scope.
  const openLog = (job: Job) => {
    const projectId = scopeId ?? jobThreadScope(job.threadId);
    if (!projectId) return;
    openJobLogTerminal({ job, projectId });
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid={`thread-job-indicator-${threadId}`}
          aria-label={label}
          onClick={stopRowEvent}
          onKeyDown={stopRowEvent}
          className={cn(
            badgeVariants({ variant: 'chip', size: 'stat-group' }),
            'text-status-info hover:bg-chip/80 cursor-pointer',
          )}
        >
          <SquareTerminal className="icon-xs" aria-hidden="true" />
          {jobs.length > 1 && (
            <span className="font-mono" data-testid={`thread-job-count-${threadId}`}>
              ×{jobs.length}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        padding="sm"
        className="w-auto max-w-sm"
        onClick={stopRowEvent}
        onKeyDown={stopRowEvent}
        data-testid={`thread-job-popover-${threadId}`}
      >
        <JobsList jobs={jobs} onOpenLog={openLog} />
      </PopoverContent>
    </Popover>
  );
}

/**
 * What each running job is: its label (or command), the command, pid and start
 * time. A click on a job opens its output in the terminal panel.
 */
function JobsList({ jobs, onOpenLog }: { jobs: Job[]; onOpenLog: (job: Job) => void }) {
  return (
    <div className="flex max-w-sm flex-col gap-1 text-xs">
      <span className="font-medium">
        {jobs.length} background job{jobs.length === 1 ? '' : 's'} running
      </span>
      <span className="text-2xs opacity-70">Click a job to open its output in the terminal</span>
      {jobs.map((job) => (
        <button
          type="button"
          key={job.id}
          onClick={() => onOpenLog(job)}
          className="hover:bg-accent focus-visible:bg-accent -mx-1.5 flex flex-col gap-0.5 rounded px-1.5 py-1 text-left outline-none"
          data-testid={`thread-job-tooltip-${job.id}`}
        >
          {job.label && <span className="truncate">{job.label}</span>}
          <code className="text-2xs line-clamp-2 font-mono break-all opacity-80">
            {job.command}
          </code>
          <span className="text-2xs opacity-70">
            {job.pid !== null && `pid ${job.pid} · `}started {formatClock(job.startedAt)}
          </span>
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
  const [now, setNow] = useState(() => Date.now());

  // Tick the countdown only while this chip is mounted (a watcher is pending).
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const noun = count === 1 ? 'watcher' : 'watchers';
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
      <TooltipContent side="top">{`${count} ${noun} · next wake ${formatCountdown(nextWakeAt, now)}`}</TooltipContent>
    </Tooltip>
  );
}
