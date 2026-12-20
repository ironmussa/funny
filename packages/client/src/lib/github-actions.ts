import type { ActionJob, ActionRun, ActionStatus, CICheck, CICheckConclusion } from '@funny/shared';

import { fieldsMatchText } from '@/lib/list-text-match';

/**
 * Pure helpers for the Actions tab: how long a run or job took, and where the
 * repository's Actions page is.
 */

/** `1h 2m`, `3m 4s`, `5s`. */
export function formatActionDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function elapsed(start: string | null, end: string | null, now: number): number | null {
  if (!start) return null;
  const from = Date.parse(start);
  const to = end ? Date.parse(end) : now;
  return Number.isNaN(from) || Number.isNaN(to) ? null : to - from;
}

/** When a finished run ended (GitHub's last update of it); null while it runs. */
export function runFinishedAt(run: ActionRun): string | null {
  return run.status === 'completed' ? run.updated_at : null;
}

/** A run's duration: until its last update once finished, until now while it runs. */
export function runDurationMs(run: ActionRun, now = Date.now()): number | null {
  return elapsed(run.run_started_at ?? run.created_at, runFinishedAt(run), now);
}

export function jobDurationMs(
  job: Pick<ActionJob, 'started_at' | 'completed_at'>,
  now = Date.now(),
): number | null {
  return elapsed(job.started_at, job.completed_at, now);
}

/**
 * What a PR check row says about time: how long ago a check that has not
 * finished started, or how long a finished one took. `null` when GitHub gave
 * no start (a queued check) or a finished check has no end.
 */
type CheckTiming = { kind: 'started'; elapsedMs: number } | { kind: 'took'; durationMs: number };

export function checkTiming(
  check: Pick<CICheck, 'status' | 'started_at' | 'completed_at'>,
  now = Date.now(),
): CheckTiming | null {
  if (check.status === 'completed') {
    if (!check.completed_at) return null;
    const durationMs = elapsed(check.started_at, check.completed_at, now);
    return durationMs === null ? null : { kind: 'took', durationMs };
  }
  const elapsedMs = elapsed(check.started_at, null, now);
  return elapsedMs === null ? null : { kind: 'started', elapsedMs: Math.max(0, elapsedMs) };
}

/** `https://github.com/o/r/actions` from any run's URL. */
export function repoActionsUrl(runs: readonly ActionRun[]): string | null {
  const url = runs[0]?.html_url;
  const at = url?.indexOf('/actions/runs/') ?? -1;
  return url && at > 0 ? `${url.slice(0, at)}/actions` : null;
}

/** The run's pull request on GitHub, from its run URL; null for a run without one. */
export function runPullRequestUrl(run: ActionRun): string | null {
  const at = run.html_url.indexOf('/actions/runs/');
  if (at <= 0 || run.pull_request_number === null) return null;
  return `${run.html_url.slice(0, at)}/pull/${run.pull_request_number}`;
}

/** The run's commit on GitHub, from its run URL; null without a run URL or commit. */
export function runCommitUrl(run: ActionRun): string | null {
  const at = run.html_url.indexOf('/actions/runs/');
  if (at <= 0 || !run.head_sha) return null;
  return `${run.html_url.slice(0, at)}/commit/${run.head_sha}`;
}

/** How GitHub's run list names a trigger: `Push`, `Pull request`, `Scheduled`, … */
export type ActionRunTrigger =
  | 'push'
  | 'pull_request'
  | 'schedule'
  | 'workflow_dispatch'
  | 'workflow_run'
  | 'merge_group'
  | 'release'
  | 'other';

export function actionRunTrigger(event: string): ActionRunTrigger {
  switch (event) {
    case 'push':
    case 'schedule':
    case 'workflow_dispatch':
    case 'workflow_run':
    case 'merge_group':
    case 'release':
      return event;
    case 'pull_request':
    case 'pull_request_target':
      return 'pull_request';
    default:
      return 'other';
  }
}

/** A finished run, the only kind GitHub lets you delete. */
export function canDeleteRun(run: ActionRun): boolean {
  return run.status === 'completed';
}

const FAILED = new Set(['failure', 'timed_out', 'startup_failure']);

/** A finished run with a failed job, the case GitHub's "Re-run failed jobs" covers. */
export function canRerunFailed(run: ActionRun): boolean {
  return isFailed(run);
}

/** A finished job or step that failed. */
export function isFailed(item: { status: ActionStatus; conclusion: CICheckConclusion }): boolean {
  return item.status === 'completed' && FAILED.has(item.conclusion ?? '');
}

/** The run states the Actions tab filters by. */
export type ActionRunStatusFilter = 'all' | 'failed' | 'success' | 'running';

/** What the Actions tab narrows its loaded runs by (the branch scope is asked of GitHub). */
export interface ActionRunFilters {
  status: ActionRunStatusFilter;
  /** Workflow names (`CI`, `Security Audit`); none selected is every workflow. */
  workflows: string[];
  /** Triggers (`push`, `schedule`, …); none selected is every trigger. */
  events: string[];
  /** Logins of who triggered the run; none selected is everyone. */
  actors: string[];
}

export const EMPTY_ACTION_RUN_FILTERS: ActionRunFilters = {
  status: 'all',
  workflows: [],
  events: [],
  actors: [],
};

export function hasActiveActionRunFilters(filters: ActionRunFilters): boolean {
  return (
    filters.status !== 'all' ||
    filters.workflows.length > 0 ||
    filters.events.length > 0 ||
    filters.actors.length > 0
  );
}

function matchesStatus(run: ActionRun, status: ActionRunStatusFilter): boolean {
  if (status === 'all') return true;
  if (status === 'running') return run.status !== 'completed';
  if (status === 'failed') return isFailed(run);
  return run.status === 'completed' && run.conclusion === 'success';
}

/**
 * True when every word of `text` is in the run's title, workflow, number,
 * trigger, branch, commit or actor, as any part of a word.
 */
export function actionRunMatchesText(run: ActionRun, text: string, caseSensitive = false): boolean {
  return fieldsMatchText(
    [
      run.display_title,
      run.name,
      String(run.run_number),
      run.event,
      run.head_branch,
      run.head_sha.slice(0, 7),
      run.actor?.login,
      run.pull_request_number === null ? null : `#${run.pull_request_number}`,
    ],
    text,
    caseSensitive,
  );
}

/** The runs that pass every filter, in their order. */
export function filterActionRuns(
  runs: readonly ActionRun[],
  filters: ActionRunFilters,
): ActionRun[] {
  const pick = (selected: string[], value: string | undefined) =>
    selected.length === 0 || (value !== undefined && selected.includes(value));
  return runs.filter(
    (run) =>
      matchesStatus(run, filters.status) &&
      pick(filters.workflows, run.name) &&
      pick(filters.events, run.event) &&
      pick(filters.actors, run.actor?.login),
  );
}
