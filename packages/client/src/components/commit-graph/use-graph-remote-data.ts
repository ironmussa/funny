import { startTransition, useCallback, useEffect, useMemo, useState } from 'react';

import type { GraphEntry } from '@/components/commit-graph/graph-entry';
import { useCommitAvatars } from '@/data/commit-avatars/hooks';
import { api } from '@/lib/api';
import type { GitRebaseReflogEventDTO } from '@/lib/api/git';
import { createClientLogger } from '@/lib/client-logger';
import { githubBrowseBaseUrl as resolveGithubBrowseBaseUrl } from '@/lib/github-url';

const log = createClientLogger('commit-graph');

/** Rebases recorded in the local reflog, and the one whose details dialog is open. */
export function useRebaseEvents({
  visible,
  hasGitContext,
  effectiveThreadId,
  projectModeId,
}: {
  visible: boolean | undefined;
  hasGitContext: boolean;
  effectiveThreadId: string | undefined;
  projectModeId: string | null;
}) {
  const [rebaseEvents, setRebaseEvents] = useState<GitRebaseReflogEventDTO[]>([]);
  const [selectedRebaseEvent, setSelectedRebaseEvent] = useState<GitRebaseReflogEventDTO | null>(
    null,
  );
  const resetRebaseEvents = useCallback((keepsHistory: boolean) => {
    if (!keepsHistory) setRebaseEvents([]);
    setSelectedRebaseEvent(null);
  }, []);

  useEffect(() => {
    if (!visible || !hasGitContext) return;
    const controller = new AbortController();
    const request = effectiveThreadId
      ? api.getReflogEvents(effectiveThreadId, controller.signal)
      : api.projectReflogEvents(projectModeId!, controller.signal);
    request.then((result) => {
      if (controller.signal.aborted) return;
      if (result.isOk()) {
        const { events } = result.value;
        // The graph's rebase links are computed again for a new array.
        startTransition(() =>
          setRebaseEvents((prev) =>
            JSON.stringify(prev) === JSON.stringify(events) ? prev : events,
          ),
        );
      } else if (result.error.message !== 'Request aborted') {
        log.warn('reflog-events load failed', { error: result.error.message });
        setRebaseEvents([]);
      }
    });
    return () => controller.abort();
  }, [visible, hasGitContext, effectiveThreadId, projectModeId]);

  return { rebaseEvents, selectedRebaseEvent, setSelectedRebaseEvent, resetRebaseEvents };
}

/** The GitHub browse base URL of the project's remote, so commit hashes can deep-link. */
export function useGithubBrowseBaseUrl(projectId: string | null | undefined): string | null {
  const [githubBrowseBaseUrl, setGithubBrowseBaseUrl] = useState<string | null>(null);
  // Losing the project drops the URL at once; a project switch keeps the old
  // one until the new remote answers.
  const [prevProjectId, setPrevProjectId] = useState(projectId);
  if (prevProjectId !== projectId) {
    setPrevProjectId(projectId);
    if (!projectId) setGithubBrowseBaseUrl(null);
  }
  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    api.projectGetRemoteUrl(projectId, controller.signal).then((r) => {
      if (controller.signal.aborted || !r.isOk()) return;
      setGithubBrowseBaseUrl(resolveGithubBrowseBaseUrl(r.value.remoteUrl));
    });
    return () => controller.abort();
  }, [projectId]);
  return githubBrowseBaseUrl;
}

/**
 * GitHub avatar URL per commit SHA of the graph's rows. The project keeps what
 * it learned for the session, so another git context of the same project asks
 * nothing again. Unpushed commits are not on GitHub: they are never asked about.
 */
export function useGraphCommitAvatars(
  projectId: string | null | undefined,
  entries: GraphEntry[],
  unpushed: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  const hashes = useMemo(() => entries.map((entry) => entry.hash), [entries]);
  return useCommitAvatars(projectId, hashes, unpushed);
}
