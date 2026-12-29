/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * Running failed GitHub Actions jobs again, and whether a failed check passed
 * on the same commit in another run of its workflow (openspec
 * factory-flaky-base-recheck, D3-D4). The caller supplies the REST client and
 * therefore the token.
 */

import type { FailingCheck, GithubCallError, RepoGithub } from '@funny/core/github-app';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

const WORKFLOW_RUN = /\/actions\/runs\/(\d+)(?:\/|$)/;

/** The GitHub Actions workflow run a check links to (`…/actions/runs/<id>/job/<id>`), or null. */
export function workflowRunIdOf(url: string | null | undefined): number | null {
  const id = url ? Number(WORKFLOW_RUN.exec(url)?.[1]) : NaN;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** Ask GitHub to re-run the failed jobs of each workflow run behind `checks`; answers how many. */
export function rerunFailedJobs(
  github: RepoGithub,
  repo: string,
  checks: readonly FailingCheck[],
): ResultAsync<number, GithubCallError> {
  const runIds = [...new Set(checks.flatMap((check) => workflowRunIdOf(check.url) ?? []))];
  return ResultAsync.combine(
    runIds.map((id) =>
      github.json(repo, 'POST', `/repos/${repo}/actions/runs/${id}/rerun-failed-jobs`),
    ),
  ).map(() => runIds.length);
}

/** `rerunFailedJobs` for all of `checks` or none: one that is not an Actions job refuses it. */
export function rerunEveryFailedJob(
  github: RepoGithub,
  repo: string,
  checks: readonly FailingCheck[],
): ResultAsync<void, GithubCallError> {
  const other = checks.find((check) => workflowRunIdOf(check.url) === null);
  if (checks.length === 0 || other) {
    return errAsync({
      status: 422,
      message: other
        ? `The check "${other.name}" is not a GitHub Actions job, so it cannot be run again`
        : 'There is no failed check to run again',
    });
  }
  return rerunFailedJobs(github, repo, checks).map(() => undefined);
}

interface WorkflowRuns {
  workflow_runs: Array<{ id: number; workflow_id: number }>;
}

interface CheckRuns {
  check_runs: Array<{ name: string; conclusion: string | null; html_url?: string | null }>;
}

/**
 * Which of `checks` also passed on commit `sha` in another run of the same
 * workflow (typically in the merge queue). A check's name is not unique across
 * workflows, so the runs' workflows are compared.
 */
export function passedInAnotherRun(
  github: RepoGithub,
  repo: string,
  sha: string,
  checks: readonly FailingCheck[],
): ResultAsync<FailingCheck[], GithubCallError> {
  if (checks.length === 0) return okAsync([]);
  return github
    .json<WorkflowRuns>(repo, 'GET', `/repos/${repo}/actions/runs?head_sha=${sha}&per_page=100`)
    .andThen(({ workflow_runs: runs }) => {
      const workflowOf = new Map(runs.map((run) => [run.id, run.workflow_id]));
      const reads = checks.map((check) => {
        const failedRun = workflowRunIdOf(check.url);
        const workflow = failedRun === null ? undefined : workflowOf.get(failedRun);
        if (workflow === undefined) return okAsync<FailingCheck[], GithubCallError>([]);
        const query = new URLSearchParams({ check_name: check.name, per_page: '100' });
        return github
          .json<CheckRuns>(repo, 'GET', `/repos/${repo}/commits/${sha}/check-runs?${query}`)
          .map(({ check_runs: found }) => {
            const passed = found.some((run) => {
              const id = workflowRunIdOf(run.html_url);
              return (
                run.name === check.name &&
                run.conclusion === 'success' &&
                id !== null &&
                id !== failedRun &&
                workflowOf.get(id) === workflow
              );
            });
            return passed ? [check] : [];
          });
      });
      return ResultAsync.combine(reads).map((passed) => passed.flat());
    });
}
