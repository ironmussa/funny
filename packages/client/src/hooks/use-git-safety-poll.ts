import { useEffect } from 'react';

import { fetchForThread, fetchProjectStatus } from '@/data/git-status/actions';
import { setVisibleInterval } from '@/lib/visible-interval';

/** How often a visible Changes or History asks for the git status by itself. */
export const GIT_SAFETY_POLL_MS = 45_000;

/**
 * Ask for the git status every so often while a view of it is shown, whatever
 * the runner tells us (openspec `follow-open-checkout`, D3): a runner without
 * the native module, a checkout over the watch limits, a sandbox, a shared
 * thread or a monitor that failed say nothing. Two views shown at once share
 * the request (its freshness period). `alsoAsk` runs with each poll.
 */
export function useGitSafetyPoll(
  threadId: string | undefined,
  projectModeId: string | null,
  visible: boolean,
  alsoAsk?: () => void,
): void {
  useEffect(() => {
    if (!visible || (!threadId && !projectModeId)) return;
    return setVisibleInterval(() => {
      if (threadId) void fetchForThread(threadId);
      else if (projectModeId) void fetchProjectStatus(projectModeId);
      alsoAsk?.();
    }, GIT_SAFETY_POLL_MS);
  }, [threadId, projectModeId, visible, alsoAsk]);
}
