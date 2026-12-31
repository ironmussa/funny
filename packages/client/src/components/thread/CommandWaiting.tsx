import type { Job } from '@funny/shared';
import { jobHoldsThread } from '@funny/shared/job-kinds';
import { SkipForward, Square } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { cancelJob, releaseJob } from '@/data/background/actions';
import { useJobLastLine, useThreadJobsById } from '@/data/background/hooks';
import { useTerminalScope } from '@/hooks/use-terminal-scope';
import { openJobLogTerminal } from '@/lib/open-terminal-tab';
import { cn } from '@/lib/utils';
import { selectHoldingJobsForThread, selectRunningJobsForThread } from '@/lib/watcher-utils';

import { CommandCard } from '../tool-cards/CommandCard';
import { ToolGroupFrame } from '../ToolCallGroup';
import { CommandIcon } from './activity-icons';
import { useElapsedMs } from './AgentWorkingIndicator';
import { formatDuration } from './format-duration';
import { jobThreadScope } from './ThreadWatcherIndicator';

/**
 * The thread's running commands, which keep it working; none for no thread. Its
 * services (an emulator, a dev server) are left out: they never hold it.
 */
export function useRunningThreadJobs(threadId: string | undefined): Job[] {
  const jobsById = useThreadJobsById(threadId ?? '');
  return useMemo(
    () => (threadId ? selectHoldingJobsForThread(jobsById, threadId) : []),
    [jobsById, threadId],
  );
}

/**
 * The thread's running commands shown above its composer: the
 * holding ones, the agent's own background tasks (`agent_task`, a Bash with
 * `run_in_background`), whose card in the stream scrolls away, and services.
 * A service does not make the thread work (`useRunningThreadJobs`), but it
 * still runs: a command the user stopped waiting for becomes one, and its card
 * must not go while its process lives.
 */
function useShownThreadJobs(threadId: string | undefined): Job[] {
  const jobsById = useThreadJobsById(threadId ?? '');
  return useMemo(
    () => (threadId ? selectRunningJobsForThread(jobsById, threadId) : []),
    [jobsById, threadId],
  );
}

/**
 * The end of a thread whose agent ended its turn with a background job still
 * running: the thread is not done, it waits for the command. One command card
 * per job, the same card that shows the job's report and end, in one line: its
 * description, a spinner and the time it has run, and the command with the last
 * line it printed when expanded, plus a way to its whole output. The agent is
 * asleep meanwhile, so this card is all the user sees of the command.
 * Several commands fold into one group, as consecutive calls of a tool do in
 * the stream: collapsed it shows the latest one, open every card.
 */
function CommandWaiting({ jobs }: { jobs: Job[] }) {
  const [expanded, setExpanded] = useState(false);
  const { t } = useTranslation();
  const latest = useMemo(() => jobs.reduce((a, b) => (b.startedAt > a.startedAt ? b : a)), [jobs]);
  const elapsed = useElapsedMs(latest.startedAt);
  if (jobs.length === 1) {
    return (
      <div className="flex flex-col gap-1" data-testid="command-waiting">
        <JobWaitingCard job={jobs[0]} />
      </div>
    );
  }
  return (
    <div data-testid="command-waiting">
      <ToolGroupFrame
        testId="command-waiting-group"
        label={t('tools.command')}
        count={jobs.length}
        summary={latest.label || latest.command}
        summaryCode={latest.label ? null : { code: latest.command, language: 'bash' }}
        summaryMono={!latest.label}
        displayTime={formatDuration(elapsed, t)}
        running
        expanded={expanded}
        onToggle={() => setExpanded(!expanded)}
      >
        {jobs.map((job) => (
          <JobWaitingCard key={job.id} job={job} />
        ))}
      </ToolGroupFrame>
    </div>
  );
}

/**
 * The thread's running commands, pinned above the composer: in the stream they
 * scrolled away with the conversation, and a command that runs for minutes was
 * out of sight when the user went back to read. Nothing without a running one.
 */
export function ThreadCommandsDock({
  threadId,
  compact,
}: {
  threadId: string | undefined;
  compact?: boolean;
}) {
  const jobs = useShownThreadJobs(threadId);
  if (jobs.length === 0) return null;
  return (
    <div
      className={cn(
        'tool-card-pinned mx-auto w-full max-w-3xl min-w-0 pb-2',
        compact ? 'px-2' : 'px-4',
      )}
      data-testid="thread-commands-dock"
    >
      <CommandWaiting jobs={jobs} />
    </div>
  );
}

function JobWaitingCard({ job }: { job: Job }) {
  const { t } = useTranslation();
  // Only the open card shows the output, so a closed one does not poll for it.
  const [open, setOpen] = useState(false);
  const lastLine = useJobLastLine(job.id, open);
  const elapsed = useElapsedMs(job.startedAt);
  const { scopeId } = useTerminalScope();

  // In the current terminal scope so the tab shows at once; else the thread's own.
  const openLog = () => {
    const projectId = scopeId ?? jobThreadScope(job.threadId);
    if (projectId) openJobLogTerminal({ job, projectId });
  };

  return (
    <CommandCard
      testId={`command-waiting-${job.id}`}
      parsed={{ command: job.command, cwd: job.cwd, label: job.label, status: job.status }}
      output={lastLine ?? undefined}
      running
      hideLabel
      onExpandedChange={setOpen}
      displayTime={<span className="tabular-nums">{formatDuration(elapsed, t)}</span>}
      actions={
        <>
          <TooltipIconButton
            tooltip={t('thread.viewCommandOutput')}
            aria-label={t('thread.viewCommandOutput')}
            onClick={openLog}
            data-testid={`command-waiting-open-${job.id}`}
          >
            <CommandIcon className="icon-xs" />
          </TooltipIconButton>
          {/* An agent may start an emulator or a server as a command: the thread
              would wait for it until it is closed. It keeps running. The agent's
              own task holds nothing: its agent waits for it. */}
          {jobHoldsThread(job) && (
            <TooltipIconButton
              tooltip={t('thread.stopWaitingForCommand')}
              aria-label={t('thread.stopWaitingForCommand')}
              onClick={() => void releaseJob(job.id)}
              data-testid={`command-waiting-release-${job.id}`}
            >
              <SkipForward className="icon-xs" />
            </TooltipIconButton>
          )}
          {/* Ends the process itself, like Stop in the activity panel. */}
          <TooltipIconButton
            tooltip={t('thread.stopRunningCommand')}
            aria-label={t('thread.stopRunningCommand')}
            onClick={() => void cancelJob(job.id)}
            data-testid={`command-waiting-stop-${job.id}`}
          >
            <Square className="icon-xs" />
          </TooltipIconButton>
        </>
      }
    />
  );
}
