import { useEffect, useMemo, useState } from 'react';

import type { GraphEntry } from '@/components/commit-graph/graph-entry';
import { useGraphGitContext } from '@/components/commit-graph/use-graph-git-context';
import { api } from '@/lib/api';
import type {
  GraphAuthorDTO,
  GraphBranchScope,
  GraphFocusQuery,
  GraphRefFilter,
} from '@/lib/api/git';
import { createClientLogger } from '@/lib/client-logger';
import { mergeAuthorOptions } from '@/lib/git-history-search';
import { metric } from '@/lib/telemetry';

const log = createClientLogger('commit-graph');

/**
 * The author picker's options. The repository's authors are asked for in one
 * request the first time the picker opens in a graph context (thread / project,
 * branch scope, focus), instead of paging the history in to discover them; the
 * authors of the loaded commits are merged in, so the picker is never empty
 * while the request runs or when it fails (e.g. a steer sharee, who cannot read
 * it).
 */
export function useGraphAuthors({
  open,
  branchScope,
  focus,
  refFilter,
  gitContextKey,
  entries,
}: {
  open: boolean;
  branchScope: GraphBranchScope;
  focus: GraphFocusQuery | null;
  refFilter: GraphRefFilter;
  gitContextKey: string;
  entries: GraphEntry[];
}) {
  const { effectiveThreadId, projectModeId } = useGraphGitContext();
  const [loaded, setLoaded] = useState<{ key: string; authors: GraphAuthorDTO[] } | null>(null);
  const current = loaded?.key === gitContextKey ? loaded.authors : null;
  const canFetch = !!effectiveThreadId || !!projectModeId;

  useEffect(() => {
    if (!open || !canFetch || current !== null) return;
    const controller = new AbortController();
    const key = gitContextKey;
    const started = performance.now();
    const request = effectiveThreadId
      ? api.getGitGraphAuthors(effectiveThreadId, branchScope, focus, controller.signal, refFilter)
      : api.projectGitGraphAuthors(
          projectModeId!,
          branchScope,
          focus,
          controller.signal,
          refFilter,
        );
    void request.then((result) => {
      if (controller.signal.aborted) return;
      if (result.isErr()) {
        log.warn('graph authors failed; using the loaded commits', {
          error: result.error.message,
        });
        // Remember the failure for this context so reopening does not retry in a loop.
        setLoaded({ key, authors: [] });
        return;
      }
      setLoaded({ key, authors: result.value.authors });
      metric('git.graph_authors.loaded', performance.now() - started, {
        unit: 'ms',
        attributes: { count: String(result.value.authors.length) },
      });
    });
    return () => controller.abort();
  }, [
    open,
    canFetch,
    current,
    gitContextKey,
    effectiveThreadId,
    projectModeId,
    branchScope,
    focus,
    refFilter,
  ]);

  const authorOptions = useMemo(
    () => mergeAuthorOptions(current ?? [], entries),
    [current, entries],
  );
  // A failed request is stored as no authors, so this is only the pending one.
  return { authorOptions, authorsLoading: open && canFetch && current === null };
}
