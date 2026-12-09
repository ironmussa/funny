import type { Job } from '@funny/shared';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { useJobLastLine, useThreadJobsById } from '@/data/background/hooks';
import { useTerminalScope } from '@/hooks/use-terminal-scope';
import { openJobLogTerminal } from '@/lib/open-terminal-tab';
import { selectHoldingJobsForThread } from '@/lib/watcher-utils';

import { AgentWorkingIndicator } from './AgentWorkingIndicator';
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
 * The end of a thread whose agent ended its turn with a background job still
 * running: the thread is not done, it waits for the command. One line per job,
 * like the "agent is working" line (what it waits for and for how long), with
 * the last line the command printed and a way to its whole output. The agent
 * is asleep meanwhile, so this line is all the user sees of the command.
 */
export function CommandWaiting({ jobs, compact }: { jobs: Job[]; compact: boolean }) {
  return (
    <div className="flex flex-col gap-1" data-testid="command-waiting">
      {jobs.map((job) => (
        <JobWaitingLine key={job.id} job={job} compact={compact} />
      ))}
    </div>
  );
}

function JobWaitingLine({ job, compact }: { job: Job; compact: boolean }) {
  const { t } = useTranslation();
  const lastLine = useJobLastLine(job.id);
  const { scopeId } = useTerminalScope();

  // In the current terminal scope so the tab shows at once; else the thread's own.
  const openLog = () => {
    const projectId = scopeId ?? jobThreadScope(job.threadId);
    if (projectId) openJobLogTerminal({ job, projectId });
  };

  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex min-w-0 items-center gap-2">
        <AgentWorkingIndicator
          label={t('thread.waitingForCommand', { name: job.label || job.command })}
          startedAt={job.startedAt}
          compact={compact}
          className="min-w-0"
          data-testid={`command-waiting-${job.id}`}
        />
        <Button
          variant="muted"
          size="2xs"
          onClick={openLog}
          data-testid={`command-waiting-open-${job.id}`}
        >
          {t('thread.viewCommandOutput')}
        </Button>
      </div>
      {lastLine && (
        <code
          className="text-muted-foreground truncate pl-1 font-mono text-xs"
          title={lastLine}
          data-testid={`command-waiting-last-line-${job.id}`}
        >
          {lastLine}
        </code>
      )}
    </div>
  );
}
