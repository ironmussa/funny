/**
 * What a pull request row says about its CI: how many checks finished out of
 * how many, how many run and how many wait in the queue, how many failed, and
 * each check for the tooltip (failed first, then running, queued, passed).
 * Pure, read from the pull request detail.
 */
import type { CICheck, PRDetail } from '@funny/shared';

const PASSING: ReadonlySet<CICheck['conclusion']> = new Set(['success', 'neutral', 'skipped']);

export type PRCiCheckState = 'failed' | 'running' | 'queued' | 'passed';

export interface PRCiSummary {
  /** `failed` once one check failed, `running` while any is not done, else `passed`. */
  state: 'failed' | 'running' | 'passed';
  total: number;
  /** Checks that finished, passed or not. */
  done: number;
  passed: number;
  /** Of the passed ones, those that did not run (skipped). */
  skipped: number;
  /** Of the passed ones, those whose app gave no verdict (neutral). */
  neutral: number;
  failed: number;
  running: number;
  queued: number;
  checks: { name: string; state: PRCiCheckState; url: string | null }[];
}

const RANK: Record<PRCiCheckState, number> = { failed: 0, running: 1, queued: 2, passed: 3 };

function checkState(check: CICheck): PRCiCheckState {
  if (check.status === 'in_progress') return 'running';
  if (check.status === 'queued') return 'queued';
  return PASSING.has(check.conclusion) ? 'passed' : 'failed';
}

function countConcluded(checks: readonly CICheck[], conclusion: CICheck['conclusion']): number {
  return checks.filter((c) => c.status === 'completed' && c.conclusion === conclusion).length;
}

/** The CI summary, or null when the pull request reports no checks. */
export function prCiSummary(detail: Pick<PRDetail, 'checks'>): PRCiSummary | null {
  if (detail.checks.length === 0) return null;
  const counts: Record<PRCiCheckState, number> = { failed: 0, running: 0, queued: 0, passed: 0 };
  const checks = detail.checks.map((check) => {
    const state = checkState(check);
    counts[state]++;
    return { name: check.name, state, url: check.html_url };
  });
  checks.sort((a, b) => RANK[a.state] - RANK[b.state] || a.name.localeCompare(b.name));
  const pending = counts.running + counts.queued;
  return {
    state: counts.failed > 0 ? 'failed' : pending > 0 ? 'running' : 'passed',
    total: checks.length,
    done: counts.passed + counts.failed,
    passed: counts.passed,
    skipped: countConcluded(detail.checks, 'skipped'),
    neutral: countConcluded(detail.checks, 'neutral'),
    failed: counts.failed,
    running: counts.running,
    queued: counts.queued,
    checks,
  };
}
