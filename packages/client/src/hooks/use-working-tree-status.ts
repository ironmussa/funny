import type { GitStatusInfo } from '@funny/shared';
import { useEffect, useRef } from 'react';

import { fetchForThread, fetchProjectStatus } from '@/data/git-status/actions';
import { useOpenThreadGitStatus, useProjectGitStatus } from '@/data/git-status/hooks';
import type { ProjectGitStatus } from '@/data/git-status/keys';
import { useGitHistoryChanged } from '@/hooks/use-git-history-changed';

export interface WorkingTreeStatus {
  /** Latest known status for the thread/project working tree (undefined until fetched). */
  status: GitStatusInfo | ProjectGitStatus | undefined;
  /** True when the working tree has uncommitted changes worth surfacing. */
  dirty: boolean;
}

function fetchStatus(threadId: string | undefined, projectId: string | null, force: boolean): void {
  if (threadId) void fetchForThread(threadId, force);
  else if (projectId) void fetchProjectStatus(projectId, force);
}

/**
 * Reactively read the working-tree git status for the active thread (or project,
 * in project mode) and keep it fresh while `enabled`. Powers the graph's WIP node;
 * the `dirty` predicate mirrors {@link ThreadPowerline}'s DiffStats visibility so
 * the "has changes" signal is identical across the app.
 */
export function useWorkingTreeStatus(
  effectiveThreadId: string | undefined,
  projectModeId: string | null,
  enabled: boolean,
): WorkingTreeStatus {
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

  const dirty =
    !!status &&
    status.state !== 'clean' &&
    (status.linesAdded > 0 || status.linesDeleted > 0 || (status.dirtyFileCount ?? 0) > 0);

  return { status, dirty };
}
