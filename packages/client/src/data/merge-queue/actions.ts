import { githubApi } from '@/lib/api/github';

import { unwrapResult } from '../query-client';
import { refreshMergeQueue } from './queries';

/**
 * Take a pull request out of the merge queue, then re-read the queue.
 * Rejects with GitHub's message (e.g. a token that cannot write the repo).
 */
export async function dequeuePullRequest(
  projectId: string,
  prNumber: number,
  shownBranch: string | null,
): Promise<void> {
  await unwrapResult(githubApi.githubDequeuePR(projectId, prNumber));
  refreshMergeQueue(projectId, shownBranch);
}
