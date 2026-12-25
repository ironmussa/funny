import type { FollowUpMode } from '@funny/shared';
import { DEFAULT_FOLLOW_UP_MODE } from '@funny/shared/models';

import { useProjectById } from '@/data/projects/hooks';
import type { ThreadCore } from '@/stores/thread-context';

import { useRunningThreadJobs } from './CommandWaiting';

/**
 * What happens to a message sent while the thread's agent works: its project's
 * follow-up mode, except that while one of the thread's commands runs the
 * runner queues every follow-up (openspec `job-check-ins`).
 */
export function useFollowUpMode(thread: ThreadCore | null | undefined): FollowUpMode {
  const project = useProjectById(thread?.projectId);
  const runningJobs = useRunningThreadJobs(thread?.id);
  if (thread?.status === 'running' && runningJobs.length > 0) return 'queue';
  return project?.followUpMode ?? DEFAULT_FOLLOW_UP_MODE;
}
