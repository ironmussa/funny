import type { GitStatusInfo } from '@funny/shared';
import { useEffect, useRef } from 'react';

import { fetchForThread, fetchProjectStatus } from '@/data/git-status/actions';
import { useOpenThreadGitStatus, useProjectGitStatus } from '@/data/git-status/hooks';
import type { ProjectGitStatus } from '@/data/git-status/keys';
import { useGitHistoryChanged } from '@/hooks/use-git-history-changed';

function fetchStatus(threadId: string | undefined, projectId: string | null, force: boolean): void {
  if (threadId) void fetchForThread(threadId, force);
  else if (projectId) void fetchProjectStatus(projectId, force);
}

/**
 * Reactively read the working-tree git status for the active thread (or project,
 * in project mode; undefined until fetched) and keep it fresh while `enabled`.
 * The graph shows it on the chip of the branch checked out here.
 */
export function useWorkingTreeStatus(
  effectiveThreadId: string | undefined,
  projectModeId: string | null,
  enabled: boolean,
): GitStatusInfo | ProjectGitStatus | undefined {
  const threadStatus = useOpenThreadGitStatus(effectiveThreadId);
  const projectStatus = useProjectGitStatus(effectiveThreadId ? null : projectModeId);
  const status = effectiveThreadId ? threadStatus : projectStatus;

  // Reuses a fresh status (query freshness), so this is safe to fire on every reveal.
  // A commit seen while hidden made it stale, whatever its age.
  const missedChange = useRef(false);
  useEffect(() => {
    if (!enabled) return;
    fetchStatus(effectiveThreadId, projectModeId, missedChange.current);
    missedChange.current = false;
  }, [enabled, effectiveThreadId, projectModeId]);

  // A commit made outside funny empties the working tree with no agent to report it.
  useGitHistoryChanged(effectiveThreadId, projectModeId, () => {
    if (enabled) fetchStatus(effectiveThreadId, projectModeId, true);
    else missedChange.current = true;
  });

  return status;
}
