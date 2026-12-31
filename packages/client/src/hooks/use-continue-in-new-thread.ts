import type { InboxItem, Thread } from '@funny/shared';
import { threadDisplayTitle } from '@funny/shared/thread-title';

import { useThreadAutomationRun } from '@/data/automations/hooks';
import { useCanSteerProject } from '@/data/projects/hooks';
import { useIsMobile } from '@/hooks/use-mobile';
import { useStartThreadFromIssue } from '@/hooks/use-start-thread-from-issue';
import {
  buildContinueThreadPrompt,
  buildFailedRunPrompt,
  buildThreadIssuePrompt,
  type ContinuedIssue,
} from '@/lib/continue-thread-prompt';
import { inboxRunPath } from '@/lib/left-view';
import { buildPath } from '@/lib/url';
import { buildThreadPath } from '@/navigation/thread-paths';

type ContinuedThread = Pick<Thread, 'id' | 'projectId' | 'title'>;

/**
 * Opens the composer of a new thread that continues a read-only one, on the
 * issue it opened when one is given: a normal thread, in worktree mode, with a
 * link to the first. The read-only thread never gets more tools. Null when the
 * user cannot start threads in the project, and on a phone, whose screens do
 * not follow the composer's route.
 */
export function useContinueInNewThread(
  thread: ContinuedThread | null | undefined,
): ((issue?: ContinuedIssue) => void) | null {
  const startThread = useStartThreadFromIssue();
  const canSteer = useCanSteerProject(thread?.projectId ?? '');
  const run = useThreadAutomationRun(thread?.id);
  const isMobile = useIsMobile();
  if (!thread?.projectId || !canSteer || isMobile) return null;

  return (issue) => {
    const url = `${window.location.origin}${buildThreadPath({ id: thread.id })}`;
    if (issue) {
      startThread(thread.projectId, {
        prompt: buildThreadIssuePrompt(issue, url),
        branchName: `issue-${issue.number}`,
        title: issue.title,
        worktree: true,
      });
      return;
    }
    const title = threadDisplayTitle(thread.title);
    startThread(thread.projectId, {
      prompt: buildContinueThreadPrompt({ title, url }, run?.issues ?? []),
      branchName: '',
      title,
      worktree: true,
      continuesThread: true,
    });
  };
}

/**
 * Opens the composer of a new thread to solve a failed automation run, with
 * why it failed written in. Null as `useContinueInNewThread`.
 */
export function useSolveRunInNewThread({
  run,
  automation: { name, projectId },
}: Pick<InboxItem, 'run' | 'automation'>): (() => void) | null {
  const startThread = useStartThreadFromIssue();
  const canSteer = useCanSteerProject(projectId);
  const isMobile = useIsMobile();
  if (!canSteer || isMobile) return null;

  return () => {
    const path = run.threadId
      ? buildThreadPath({ id: run.threadId })
      : buildPath(inboxRunPath(run.id));
    // With no other cause, the summary is the agent's last message.
    const reason = run.failure && run.failure !== 'agent' ? run.summary : undefined;
    startThread(projectId, {
      prompt: buildFailedRunPrompt(name, reason, `${window.location.origin}${path}`),
      branchName: '',
      title: name,
      worktree: true,
      continuesThread: true,
    });
  };
}
