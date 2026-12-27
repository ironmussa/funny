/**
 * The run whose detail panel is open, named by the view's `run` search
 * parameter so the panel can be linked (openspec factory-run-detail, D1). The
 * run is looked up among the listed runs on every render, so the panel follows
 * it; an id that is not listed (once the runs have loaded) clears the parameter.
 *
 * A link that knows only the issue (an activity's row) names it with `issue`
 * (`factoryIssuePath`): once the runs have loaded it becomes the `run` of that
 * issue's newest run, or, when none is listed any more, the issue itself opens.
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';

import type { FactoryQueueRun } from '@/lib/api/factory';
import { openGitHubItem } from '@/stores/github-item-viewer-store';

const PARAM = 'run';
const ISSUE_PARAM = 'issue';

/** The factory view on the newest run of an issue. */
export function factoryIssuePath(projectId: string, issueNumber: number): string {
  return `/factory?${new URLSearchParams({ [ISSUE_PARAM]: `${projectId}:${issueNumber}` })}`;
}

/** The project and issue the `issue` parameter names, or null. */
function issueOf(value: string | null): { projectId: string; number: number } | null {
  const [, projectId, number] = /^(.+):(\d+)$/.exec(value ?? '') ?? [];
  return projectId && number ? { projectId, number: Number(number) } : null;
}

export function useSelectedFactoryRun(runs: readonly FactoryQueueRun[] | undefined) {
  const [params, setParams] = useSearchParams();
  const selectedId = params.get(PARAM);
  const run = selectedId ? runs?.find((candidate) => candidate.id === selectedId) : undefined;

  // React Router gives a new setter on every navigation; going through a ref
  // keeps `select` the same, so opening a thread beside the board does not
  // build every card again.
  const setParamsRef = useRef(setParams);
  useLayoutEffect(() => {
    setParamsRef.current = setParams;
  }, [setParams]);
  const setSelected = useCallback(
    (id: string | null) =>
      setParamsRef.current(
        (current) => {
          const next = new URLSearchParams(current);
          next.delete(ISSUE_PARAM);
          if (id) next.set(PARAM, id);
          else next.delete(PARAM);
          return next;
        },
        { replace: true },
      ),
    [],
  );

  const missing = selectedId !== null && runs !== undefined && run === undefined;
  useEffect(() => {
    if (missing) setSelected(null);
  }, [missing, setSelected]);

  const issueParam = params.get(ISSUE_PARAM);
  useEffect(() => {
    if (issueParam === null || runs === undefined) return;
    const issue = issueOf(issueParam);
    // The runs are listed newest first.
    const newest = runs.find(
      (candidate) =>
        candidate.projectId === issue?.projectId && candidate.issueNumber === issue.number,
    );
    setSelected(newest?.id ?? null);
    if (issue && !newest) openGitHubItem({ kind: 'issue', ...issue });
  }, [issueParam, runs, setSelected]);

  const select = useCallback(
    (selected: FactoryQueueRun) => setSelected(selected.id),
    [setSelected],
  );
  const close = useCallback(() => setSelected(null), [setSelected]);
  return { run, select, close };
}
