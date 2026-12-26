import type { ActionJob, ActionJobLog, ActionRun, ActionRunsPage } from '@funny/shared';
import { useMemo } from 'react';

import { useDataLayer, useDataQueries, useDataQuery } from '../hooks';
import { githubRateLimitQuery } from '../pull-requests/queries';
import type { QueryStatusView } from '../query-client';
import {
  actionJobLogQuery,
  actionJobsQuery,
  actionRunsQuery,
  activeRunsOf,
  activeRunsOfBranch,
} from './queries';

/** Poll fast while a run is going, slowly otherwise; unchanged polls are free (ETag). */
const ACTIVE_POLL_MS = 15_000;
const IDLE_POLL_MS = 60_000;

export interface ActionRunsView {
  page: ActionRunsPage | undefined;
  loading: boolean;
  error: string | null;
  rateLimited: boolean;
}

/** The project's workflow runs (one branch, or all with `branch` null), polled while `visible`. */
export function useActionRuns(
  projectId: string | undefined,
  branch: string | null,
  visible: boolean,
): ActionRunsView {
  const rateLimited = useDataQuery(githubRateLimitQuery).data ?? false;
  const enabled = Boolean(projectId) && visible && !rateLimited;
  const runsQuery = actionRunsQuery(projectId ?? '', branch);
  // Read on every render (each answer re-renders), so the interval follows the last answer.
  const cached = useDataLayer().queryClient.getQueryData<ActionRunsPage>(runsQuery.queryKey);
  const active = cached?.runs.some((run) => run.status !== 'completed') ?? false;
  const query = useDataQuery({
    ...runsQuery,
    enabled,
    refetchInterval: enabled ? (active ? ACTIVE_POLL_MS : IDLE_POLL_MS) : undefined,
  });
  return {
    page: projectId ? query.data : undefined,
    loading: query.isFetching,
    error: query.error ? query.error.message : null,
    rateLimited,
  };
}

/**
 * The workflow runs of one branch (and of its pull request in the merge
 * queue) that have not ended. Reads the project's
 * all-branch list (the Actions tab's), so every row of one project shares one
 * request; none while `enabled` is false.
 */
export function useBranchActiveRuns(
  projectId: string | undefined,
  branch: string | undefined,
  enabled: boolean,
  /** The branch's pull request: its merge queue runs count too. */
  pullRequest?: number,
): ActionRun[] {
  const { page } = useActionRuns(projectId, null, enabled && Boolean(branch));
  return useMemo(
    () => (branch ? activeRunsOfBranch(page, branch, pullRequest) : []),
    [page, branch, pullRequest],
  );
}

/** Polling of the app toolbar's count, over many projects: slower than an open Actions tab. */
const COUNT_ACTIVE_POLL_MS = 30_000;
const COUNT_IDLE_POLL_MS = 120_000;
/** A repository whose runs cannot be read (no access, Actions off) is asked now and then. */
const COUNT_ERROR_POLL_MS = 10 * 60_000;

/**
 * Every run of the projects' repositories that has not ended, oldest first.
 * It reads the Actions tab's lists (`null` branch), so they share requests.
 */
export function useActiveRunsIn(projectIds: readonly string[]): ActionRun[] {
  const rateLimited = useDataQuery(githubRateLimitQuery).data ?? false;
  const results = useDataQueries(
    projectIds.map((projectId) => {
      const query = actionRunsQuery(projectId, null);
      return {
        ...query,
        enabled: !rateLimited,
        refetchInterval: ({ state }: QueryStatusView) => {
          if (state.status === 'error') return COUNT_ERROR_POLL_MS;
          // SAFETY: the state of `actionRunsQuery`, whose data is an ActionRunsPage.
          const page = state.data as ActionRunsPage | undefined;
          return activeRunsOf(page).length > 0 ? COUNT_ACTIVE_POLL_MS : COUNT_IDLE_POLL_MS;
        },
      };
    }),
  );
  return results
    .flatMap((result) => activeRunsOf(result.data))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
}

/** A GitHub query's data, whether it is fetching, and its error message. */
interface ActionQueryRead {
  loading: boolean;
  error: string | null;
}

/** What `useActionJobs` returns. */
interface ActionJobsRead extends ActionQueryRead {
  jobs: ActionJob[] | undefined;
}

/** What `useActionJobLog` returns. */
interface ActionJobLogRead extends ActionQueryRead {
  log: ActionJobLog | undefined;
}

/**
 * A run's jobs, fetched while the run is expanded, polled while it runs and
 * the tab is visible, never while GitHub's rate limit pauses polling.
 */
export function useActionJobs(projectId: string, run: ActionRun, visible: boolean): ActionJobsRead {
  const rateLimited = useDataQuery(githubRateLimitQuery).data ?? false;
  const polling = visible && !rateLimited && run.status !== 'completed';
  const query = useDataQuery({
    ...actionJobsQuery(projectId, run),
    enabled: visible && !rateLimited,
    refetchInterval: polling ? ACTIVE_POLL_MS : undefined,
  });
  return {
    jobs: query.data,
    loading: query.isFetching,
    error: query.error ? query.error.message : null,
  };
}

/** The end of a finished job's log, fetched once when asked for. */
export function useActionJobLog(projectId: string, jobId: number): ActionJobLogRead {
  const query = useDataQuery(actionJobLogQuery(projectId, jobId));
  return {
    log: query.data,
    loading: query.isFetching,
    error: query.error ? query.error.message : null,
  };
}
