import type { ActionRun, GitStatusInfo, Thread } from '@funny/shared';
import { PlayCircle } from 'lucide-react';
import { useEffect, useState } from 'react';

import { CheckIcon } from '@/components/PRSummaryCard';
import { ActivityChipPopover } from '@/components/thread/ActivityChipPopover';
import { ActivityLine } from '@/components/thread/ActivityLine';
import { useBranchActiveRuns } from '@/data/github-actions/hooks';
import { usePRDetail } from '@/data/pull-requests/hooks';
import { followsActionRuns } from '@/lib/thread-variant';

/**
 * The GitHub Actions runs working on a thread's branch (and on its pull
 * request in the merge queue), beside its running
 * commands in the thread row: the Actions icon, the count when there is more
 * than one, and on a click each run (workflow, title, state, time).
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
  const runs = useThreadActiveRuns(thread, gitStatus);
  return <ActionRunsChip id={thread.id} runs={runs} />;
}

/**
 * The chip itself, for whatever the runs work on: a thread's row, or a factory
 * run's card (`id`: the thread's or the run's). Nothing without runs.
 */
export function ActionRunsChip({
  id,
  runs,
  note,
}: {
  id: string;
  runs: ActionRun[];
  /** What waits for these runs, over their list. */
  note?: string;
}) {
  if (runs.length === 0) return null;
  const label = runsLabel(runs.length);
  return (
    <ActivityChipPopover
      icon={<PlayCircle className="icon-xs animate-pulse" aria-hidden="true" />}
      label={label}
      count={runs.length}
      testIds={{
        chip: `thread-action-runs-indicator-${id}`,
        count: `thread-action-runs-count-${id}`,
        popover: `thread-action-runs-popover-${id}`,
      }}
    >
      {note && <p className="text-muted-foreground mb-1 text-xs">{note}</p>}
      <ActionRunsList label={label} runs={runs} />
    </ActivityChipPopover>
  );
}

function runsLabel(count: number): string {
  return `${count} GitHub Actions run${count === 1 ? '' : 's'} in progress`;
}

function useThreadActiveRuns(thread: Thread, gitStatus: GitStatusInfo | undefined): ActionRun[] {
  return useBranchActiveRuns(
    thread.projectId || undefined,
    thread.branch,
    followsActionRuns(thread, gitStatus),
    gitStatus?.prNumber,
  );
}

/** The same runs in a thread row's card; nothing when no run is going. */
export function ThreadActionRunsList({
  thread,
  gitStatus,
}: {
  thread: Thread;
  gitStatus: GitStatusInfo | undefined;
}) {
  const runs = useThreadActiveRuns(thread, gitStatus);
  const { detail } = usePRDetail(thread.projectId || undefined, gitStatus?.prNumber);
  if (runs.length === 0) return null;
  return <ActionRunsList label={runsLabel(runs.length)} runs={runs} shownTitle={detail?.title} />;
}

/** The popover's body: the count, then a line per run with its status icon, workflow, title, state and time. */
function ActionRunsList({
  label,
  runs,
  shownTitle,
}: {
  label: string;
  runs: ActionRun[];
  /** The pull request's title, when it is shown beside the list: a run does not repeat it. */
  shownTitle?: string;
}) {
  const now = useNow();
  return (
    <div className="flex flex-col gap-1 text-xs">
      <span className="font-medium">{label}</span>
      {runs.map((run) => (
        <div key={run.id} data-testid={`thread-action-run-${run.id}`}>
          <ActivityLine
            icon={<CheckIcon check={run} />}
            state={`${run.status === 'in_progress' ? 'Running' : 'Queued'} · ${formatElapsed(
              now - Date.parse(run.run_started_at ?? run.created_at),
            )}`}
          >
            {run.name}
            {run.display_title && run.display_title !== shownTitle
              ? ` · ${run.display_title}`
              : null}
          </ActivityLine>
        </div>
      ))}
    </div>
  );
}

/** The clock, ticking every 10 s while the popover is open. */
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
