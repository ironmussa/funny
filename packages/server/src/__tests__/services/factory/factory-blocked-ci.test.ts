/**
 * Runs parked at CI that a GitHub limit kept from running come back on their
 * own: the watcher re-runs their blocked checks, then retries them at CI once
 * the checks have a verdict again (`factory-blocked-ci.ts`), and re-runs the
 * jobs on GitHub with a token that may only do that.
 */
import { describe, expect, test } from 'bun:test';

import type { CiState, FailingCheck } from '@funny/core/github-app';
import { CI_BLOCKED_REASON, CI_COMMIT_CHECKED } from '@funny/shared/ci-blocked-cause';
import { errAsync, okAsync } from 'neverthrow';

import {
  BLOCKED_CI_LOOK_MS,
  blockedByGithubLimit,
  blockedCiReadDue,
  nextBlockedCiStep,
  RERUN_INTERVAL_MS,
} from '../../../services/factory/github/factory-blocked-ci.js';
import {
  createFactoryPullRequests,
  workflowRunIdOf,
} from '../../../services/factory/github/factory-pull-requests.js';
import { fakeFetch } from '../../helpers/builders-services.js';

const SHA = '10af8c80c2ac4df6a5857b0cd4a9c59ea8cb99e8';
const budgetReason = `wait_ci[ci] failed: ${CI_BLOCKED_REASON}: Etiquetar por área (GitHub Actions budget exhausted, https://github.com/o/r/actions/runs/11/job/1)\n\n${CI_COMMIT_CHECKED} ${SHA}`;
const statusErrorReason = `wait_ci[ci] failed: ${CI_BLOCKED_REASON}: deploy (error: service down)\n\n${CI_COMMIT_CHECKED} ${SHA}`;

const budgetCheck: FailingCheck = {
  name: 'Etiquetar por área',
  conclusion: 'failure',
  excerpt: '',
  url: 'https://github.com/o/r/actions/runs/11/job/1',
  cause: 'actions-budget',
};
const quotaCheck: FailingCheck = {
  name: 'Semgrep',
  conclusion: 'failure',
  excerpt: '',
  url: 'https://github.com/o/r/actions/runs/12/job/2',
  cause: 'artifact-quota',
};
const blocked = (checks: FailingCheck[]): CiState => ({ kind: 'blocked', checks, sha: SHA });

const step = (ci: CiState, over: Partial<Parameters<typeof nextBlockedCiStep>[0]> = {}) =>
  nextBlockedCiStep({ reason: budgetReason, head: SHA, ci, lastRerunAt: null, now: 0, ...over });

describe('blocked CI recovery', () => {
  test('only takes runs blocked by a GitHub limit, with the commit they checked', () => {
    expect(blockedByGithubLimit(budgetReason)).toEqual({ commit: SHA });
    expect(blockedByGithubLimit(statusErrorReason)).toBeNull();
    expect(blockedByGithubLimit('Failing checks: build')).toBeNull();
    expect(blockedByGithubLimit(null)).toBeNull();
  });

  test('re-runs checks still blocked by a limit, at once and then every interval', () => {
    const ci = blocked([budgetCheck, quotaCheck]);
    expect(step(ci)).toEqual({ kind: 'rerun', checks: [budgetCheck, quotaCheck] });
    expect(step(ci, { lastRerunAt: 0, now: RERUN_INTERVAL_MS - 1 })).toEqual({ kind: 'wait' });
    expect(step(ci, { lastRerunAt: 0, now: RERUN_INTERVAL_MS })).toEqual({
      kind: 'rerun',
      checks: [budgetCheck, quotaCheck],
    });
  });

  test('waits while the re-run checks are running', () => {
    expect(step({ kind: 'pending' })).toEqual({ kind: 'wait' });
  });

  test('resumes at CI once the checks have a verdict again, green or red', () => {
    expect(step({ kind: 'green' })).toEqual({ kind: 'resume' });
    expect(step({ kind: 'failing', checks: [], sha: SHA })).toEqual({ kind: 'resume' });
  });

  test('leaves the run for a person when the head moved or a check is blocked for another reason', () => {
    expect(step({ kind: 'green' }, { head: 'ffff' })).toEqual({ kind: 'skip' });
    expect(step(blocked([{ ...budgetCheck, cause: undefined }]))).toEqual({ kind: 'skip' });
    expect(step({ kind: 'green' }, { reason: statusErrorReason })).toEqual({ kind: 'skip' });
  });
});

describe('re-running blocked checks on GitHub', () => {
  const pr = { repo: 'o/r', number: 7, userId: 'alice', projectId: 'p1' };

  test('reads the workflow run from a check link', () => {
    expect(workflowRunIdOf('https://github.com/o/r/actions/runs/46109081257/job/1')).toBe(
      46109081257,
    );
    expect(workflowRunIdOf('https://ci.example.com/build/3')).toBeNull();
    expect(workflowRunIdOf(undefined)).toBeNull();
  });

  test('re-runs the failed jobs of each workflow run once, with the re-run token', async () => {
    const calls: Array<{ key: string; auth: string | null }> = [];
    const prs = createFactoryPullRequests({
      issue: () => okAsync({ token: 'wide', expiresAt: '', repo: 'o/r', level: 'write' }),
      issueActionsRerunner: () =>
        okAsync({ token: 'rerun-only', expiresAt: '', repo: 'o/r', level: 'write' }),
      ownerToken: async () => 'pat_alice',
      fetch: fakeFetch(async (url, init) => {
        calls.push({
          key: `${init?.method} ${url.replace('https://api.github.com', '')}`,
          auth: new Headers(init?.headers).get('authorization'),
        });
        return new Response('{}', { status: 201 });
      }),
    });
    const sameRun = { ...quotaCheck, url: 'https://github.com/o/r/actions/runs/11/job/3' };
    const external: FailingCheck = { ...budgetCheck, url: 'https://ci.example.com/b/1' };
    const asked = await prs.rerunBlockedChecks!(pr, [budgetCheck, sameRun, quotaCheck, external]);
    expect(asked._unsafeUnwrap()).toBe(2);
    expect(calls.map((call) => call.key)).toEqual([
      'POST /repos/o/r/actions/runs/11/rerun-failed-jobs',
      'POST /repos/o/r/actions/runs/12/rerun-failed-jobs',
    ]);
    expect(calls.every((call) => call.auth?.includes('rerun-only'))).toBe(true);
  });

  test('refuses without a re-run token, saying why', async () => {
    const prs = createFactoryPullRequests({
      issue: () => okAsync({ token: 'wide', expiresAt: '', repo: 'o/r', level: 'write' }),
      issueActionsRerunner: () =>
        errAsync({ kind: 'no-access', message: 'Re-running CI jobs on o/r needs write access' }),
      ownerToken: async () => 'pat_alice',
      fetch: fakeFetch(async () => new Response(null, { status: 201 })),
    });
    const asked = await prs.rerunBlockedChecks!(pr, [budgetCheck]);
    expect(asked._unsafeUnwrapErr().kind).toBe('no-access');
  });
});

// 2026-12-16: read every minute, a dozen runs parked by an exhausted Actions
// budget spent the installation's 5,000 GitHub calls an hour on their checks.
describe('blockedCiReadDue', () => {
  const look = (over: Partial<Parameters<typeof blockedCiReadDue>[0]>) =>
    blockedCiReadDue({
      reason: budgetReason,
      head: SHA,
      lastLookAt: null,
      now: 1_000_000_000,
      lookMs: BLOCKED_CI_LOOK_MS,
      ...over,
    });

  test('a blocked run never looked at is read', () => {
    expect(look({})).toBe(true);
  });

  test('a blocked run looked at within the gap is not read again', () => {
    expect(look({ lastLookAt: 1_000_000_000 - BLOCKED_CI_LOOK_MS + 1 })).toBe(false);
    expect(look({ lastLookAt: 1_000_000_000 - BLOCKED_CI_LOOK_MS })).toBe(true);
  });

  test('a pull request pushed since the block is not read: a person retries it', () => {
    expect(look({ head: 'f'.repeat(40) })).toBe(false);
  });

  test('a run no GitHub limit blocked is not read', () => {
    expect(look({ reason: 'wait_ci[ci] failed: tests failed' })).toBe(false);
  });
});
