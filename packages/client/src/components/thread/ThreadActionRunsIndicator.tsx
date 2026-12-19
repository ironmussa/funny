import type { ActionRun, GitStatusInfo, Thread } from '@funny/shared';
import { PlayCircle } from 'lucide-react';
import { useEffect, useState } from 'react';

import { badgeVariants } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useBranchActiveRuns } from '@/data/github-actions/hooks';
import { followsActionRuns } from '@/lib/thread-variant';
import { cn } from '@/lib/utils';

/**
 * The GitHub Actions runs working on a thread's branch (and on its pull
 * request in the merge queue), beside its running
 * commands in the thread row: the Actions icon, the count when there is more
 * than one, and each run (workflow, title, state, time) in the tooltip.
 * Nothing when no run is going, or for a thread whose branch has no open pull
 * request (`followsActionRuns`).
 */
export function ThreadActionRunsIndicator({
  thread,
  gitStatus,
}: {
  thread: Thread;
  gitStatus: GitStatusInfo | undefined;
}) {
  const follows = followsActionRuns(thread, gitStatus);
  const runs = useBranchActiveRuns(
    thread.projectId || undefined,
    thread.branch,
    follows,
    gitStatus?.prNumber,
  );
  if (runs.length === 0) return null;
  const label = `${runs.length} GitHub Actions run${runs.length === 1 ? '' : 's'} in progress`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          aria-label={label}
          className={cn(badgeVariants({ variant: 'chip', size: 'stat-group' }), 'text-status-info')}
          data-testid={`thread-action-runs-indicator-${thread.id}`}
        >
          <PlayCircle className="icon-xs animate-pulse" aria-hidden="true" />
          {runs.length > 1 && (
            <span className="font-mono" data-testid={`thread-action-runs-count-${thread.id}`}>
              ×{runs.length}
            </span>
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-sm">
        <ActionRunsTooltip label={label} runs={runs} />
      </TooltipContent>
    </Tooltip>
  );
}

/** The tooltip's body: the count, then each run's workflow, title, state and time. */
export function ActionRunsTooltip({ label, runs }: { label: string; runs: ActionRun[] }) {
  const now = useNow();
  return (
    <div className="flex flex-col gap-1 text-xs">
      <span className="font-medium">{label}</span>
      {runs.map((run) => (
        <div
          key={run.id}
          className="flex flex-col gap-0.5"
          data-testid={`thread-action-run-${run.id}`}
        >
          <span className="truncate">
            <span className="font-medium">{run.name}</span>
            {run.display_title ? ` · ${run.display_title}` : null}
          </span>
          <span className="text-2xs opacity-70">
            {run.status === 'queued' ? 'Queued' : 'Running'} ·{' '}
            {formatElapsed(now - Date.parse(run.run_started_at ?? run.created_at))}
          </span>
        </div>
      ))}
    </div>
  );
}

/** The clock, ticking every 10 s while the tooltip is shown. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** `45 s`, `3 min`, `1 h 12 min`. */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
