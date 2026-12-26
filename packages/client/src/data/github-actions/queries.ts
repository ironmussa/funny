import type { ActionJob, ActionJobLog, ActionRun, ActionRunsPage } from '@funny/shared';

import { githubApi } from '@/lib/api/github';

import type { DataLayer } from '../data-layer';
import { trackRateLimit } from '../pull-requests/queries';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * GitHub Actions for the review pane's Actions tab, as session queries: the
 * repository's workflow runs (all branches, or one), a run's jobs and steps,
 * and the end of a finished job's log. They share the PR queries' rate-limit
 * flag, so a 403 / 429 pauses PR and Actions polling alike.
 */

const RUNS_STALE_MS = 15_000;

const actionRunsKey = (projectId: string) => ['actions-runs', projectId] as const;

/** `branch` null lists every branch's runs. */
export function actionRunsQuery(projectId: string, branch: string | null) {
  return {
    queryKey: [...actionRunsKey(projectId), branch ?? ''] as const,
    queryFn: (): Promise<ActionRunsPage> =>
      trackRateLimit(unwrapResult(githubApi.githubActionRuns(projectId, { branch }))),
    staleTime: RUNS_STALE_MS,
  };
}

/**
 * A run's jobs (its latest attempt). The key carries the attempt and whether
 * the run had finished, so a re-run, or the run finishing, reads the jobs anew.
 */
export function actionJobsQuery(
  projectId: string,
  run: { id: number; run_attempt: number; status: string },
) {
  const finished = run.status === 'completed';
  return {
    queryKey: ['actions-jobs', projectId, run.id, run.run_attempt, finished] as const,
    queryFn: (): Promise<ActionJob[]> =>
      trackRateLimit(
        unwrapResult(githubApi.githubActionJobs(projectId, run.id)).then((r) => r.jobs),
      ),
    staleTime: RUNS_STALE_MS,
  };
}

/** A finished job's log never changes. */
export function actionJobLogQuery(projectId: string, jobId: number) {
  return {
    queryKey: ['actions-job-log', projectId, jobId] as const,
    queryFn: (): Promise<ActionJobLog> =>
      trackRateLimit(unwrapResult(githubApi.githubActionJobLog(projectId, jobId))),
    staleTime: Infinity,
  };
}

/**
 * Re-read the run lists and jobs now. `shown` is the list on screen (its
 * branch, or null for all branches): an explicit refresh fetches it even
 * while GitHub's rate limit pauses polling (that query is disabled then, and
 * invalidating a disabled query sends nothing), and its success lifts the pause.
 */
export function refreshActionRuns(
  projectId: string,
  shown?: string | null,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: actionRunsKey(projectId) });
  void layer.queryClient.invalidateQueries({ queryKey: ['actions-jobs', projectId] });
  if (shown === undefined) return;
  void layer.queryClient
    .fetchQuery({ ...actionRunsQuery(projectId, shown), staleTime: 0 })
    .catch(() => undefined);
}

/**
 * Drop a deleted run from every cached run list of the project. The lists are
 * not re-read at once: the runner's GitHub cache may still hold the run for a
 * few seconds, and the next poll (after `RUNS_STALE_MS`) reads past it.
 */
export function forgetActionRun(
  projectId: string,
  runId: number,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  layer.queryClient.setQueriesData<ActionRunsPage>(
    { queryKey: actionRunsKey(projectId) },
    (page) =>
      page && page.runs.some((run) => run.id === runId)
        ? {
            ...page,
            runs: page.runs.filter((run) => run.id !== runId),
            total_count: Math.max(0, page.total_count - 1),
          }
        : page,
  );
}

/** The runs of a page that have not ended (queued or in progress). */
export const activeRunsOf = (page: ActionRunsPage | undefined): ActionRun[] =>
  page?.runs.filter((run) => run.status !== 'completed') ?? [];

/** GitHub's merge queue branch: `gh-readonly-queue/<base>/pr-<number>-<head sha>`. */
const MERGE_QUEUE_BRANCH = /^gh-readonly-queue\/.+\/pr-(\d+)-[0-9a-f]+$/;

/** The pull request a merge queue branch tests, or null for any other branch. */
export function mergeQueuePullRequest(headBranch: string | null): number | null {
  const match = headBranch ? MERGE_QUEUE_BRANCH.exec(headBranch) : null;
  return match ? Number(match[1]) : null;
}

/**
 * The runs of `branch` that have not ended (queued or in progress), oldest
 * first: what a thread row shows while CI works on its branch. With the
 * branch's pull request, the merge queue's runs for it count too: once the
 * pull request is queued, its CI goes on there, on GitHub's own branch.
 */
export function activeRunsOfBranch(
  page: ActionRunsPage | undefined,
  branch: string,
  pullRequest?: number | null,
): ActionRun[] {
  if (!page) return [];
  const ofThread = (run: ActionRun) =>
    run.head_branch === branch ||
    (pullRequest != null && mergeQueuePullRequest(run.head_branch) === pullRequest);
  return page.runs
    .filter((run) => ofThread(run) && run.status !== 'completed')
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
}
