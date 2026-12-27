import type { ReactNode } from 'react';

import { MessageContent } from '@/components/thread/MessageContent';
import { useProjectById } from '@/data/projects/hooks';
import type { FactoryQueueRun } from '@/lib/api/factory';
import { useThreadById } from '@/lib/thread-selectors';

/**
 * Renders the Markdown of a run's agents as their threads do. Its file links
 * open in the run's own checkout, not in the thread that is on screen.
 */
export function useRunMarkdown(
  run: Pick<FactoryQueueRun, 'projectId' | 'threadIds'>,
): (body: string) => ReactNode {
  const thread = useThreadById(run.threadIds[0]);
  const project = useProjectById(run.projectId);
  const basePath = thread?.worktreePath ?? project?.path ?? '';
  return (body) => <MessageContent content={body} basePath={basePath} />;
}
