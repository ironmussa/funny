import { describe, expect, test } from 'bun:test';

import { errAsync, okAsync } from 'neverthrow';

import { createPullRequestCi, createRepoGithub } from '../github-app/index.js';
import { fakeFetch } from './helpers/test-helpers.js';

/** A fetch that answers GitHub paths from a table; records what was called. */
function fakeGithub(routes: Record<string, unknown>) {
  const calls: Array<{ method: string; path: string; auth: string | null }> = [];
  const fetchImpl = fakeFetch(async (url, init) => {
    const path = url.replace('https://api.github.com', '');
    const method = init?.method ?? 'GET';
    const auth = new Headers(init?.headers).get('authorization');
    calls.push({ method, path, auth });
    const key = `${method} ${path}`;
    if (!(key in routes)) return new Response('not found', { status: 404 });
    const body = routes[key];
    return typeof body === 'string'
      ? new Response(body, { status: 200 })
      : new Response(JSON.stringify(body), { status: 200 });
  });
  return { calls, fetchImpl };
}

const pull = { node_id: 'PR_1', mergeable: true, mergeable_state: 'clean', head: { sha: 'abc' } };

const ciFor = (routes: Record<string, unknown>) => {
  const gh = fakeGithub(routes);
  const ci = createPullRequestCi(
    createRepoGithub({ tokenFor: () => okAsync('tok-1'), fetch: gh.fetchImpl }),
  );
  return { ci, calls: gh.calls };
};

describe('pull request CI over GitHub (shared by the factory and the server)', () => {
  test('required checks: only the named ones count, and a missing one is pending', async () => {
    const routes = (runs: unknown[]) => ({
      'GET /repos/o/r/pulls/7': pull,
      'GET /repos/o/r/commits/abc/check-runs?per_page=100': { check_runs: runs },
      'GET /repos/o/r/commits/abc/status': {
        statuses: [{ context: 'deploy-preview', state: 'pending', description: null }],
      },
    });
    const build = { id: 1, name: 'build', status: 'completed', conclusion: 'success' };
    const lint = { id: 2, name: 'lint', status: 'completed', conclusion: 'failure' };

    // A failing `lint` and a pending preview do not matter when only `build` is required.
    const onlyBuild = ciFor(routes([build, lint]));
    expect((await onlyBuild.ci.ciState('o/r', 7, ['build']))._unsafeUnwrap()).toEqual({
      kind: 'green',
    });
    // Without the filter the pending preview keeps it pending, and is named.
    expect((await onlyBuild.ci.ciState('o/r', 7))._unsafeUnwrap()).toEqual({
      kind: 'pending',
      checks: ['deploy-preview'],
    });
    // A required check that has not reported yet is pending, not green.
    const notYet = ciFor(routes([lint]));
    expect((await notYet.ci.ciState('o/r', 7, ['build']))._unsafeUnwrap()).toEqual({
      kind: 'pending',
      checks: ['build'],
    });
    // But a required check that already failed is red even while another has not reported.
    const redFirst = ciFor({
      ...routes([lint]),
      'GET /repos/o/r/commits/abc/status': { statuses: [] },
    });
    const state = (await redFirst.ci.ciState('o/r', 7, ['lint', 'e2e']))._unsafeUnwrap();
    expect(state.kind).toBe('failing');
  });

  // Security audit: a verdict read from the first page alone missed what is behind it.
  test('a failure behind the first page of check runs or statuses counts', async () => {
    const passed = Array.from({ length: 100 }, (_, i) => ({
      id: i,
      name: `c${i}`,
      status: 'completed',
      conclusion: 'success',
    }));
    const base = '/repos/o/r/commits/abc';
    const statuses = Array.from({ length: 30 }, (_, i) => ({
      context: `s${i}`,
      state: 'success',
      description: null,
    }));
    const runs = ciFor({
      'GET /repos/o/r/pulls/7': pull,
      [`GET ${base}/check-runs?per_page=100`]: { total_count: 101, check_runs: passed },
      [`GET ${base}/check-runs?per_page=100&page=2`]: {
        total_count: 101,
        check_runs: [{ id: 101, name: 'late', status: 'completed', conclusion: 'failure' }],
      },
      [`GET ${base}/status`]: { statuses: [] },
    });
    expect((await runs.ci.ciState('o/r', 7))._unsafeUnwrap()).toMatchObject({
      kind: 'failing',
      checks: [{ name: 'late' }],
    });
    const status = {
      'GET /repos/o/r/pulls/7': pull,
      [`GET ${base}/check-runs?per_page=100`]: { total_count: 0, check_runs: [] },
      [`GET ${base}/status`]: { total_count: 31, statuses },
    };
    const failed = { context: 'late', state: 'failure', description: null };
    const second = ciFor({
      ...status,
      [`GET ${base}/status?page=2`]: { total_count: 31, statuses: [failed] },
    });
    expect((await second.ci.ciState('o/r', 7))._unsafeUnwrap().kind).toBe('failing');
    // A list GitHub does not give whole is an error, never a green verdict.
    const short = ciFor({
      ...status,
      [`GET ${base}/status?page=2`]: { total_count: 31, statuses: [] },
    });
    expect((await short.ci.ciState('o/r', 7)).isErr()).toBe(true);
  });

  test("the factory's own check and status are not the project's CI", async () => {
    const own = (required?: string[]) =>
      ciFor({
        'GET /repos/o/r/pulls/7': pull,
        'GET /repos/o/r/commits/abc/check-runs?per_page=100': {
          check_runs: [
            { id: 1, name: 'funny/regression-proof', status: 'completed', conclusion: 'success' },
          ],
        },
        'GET /repos/o/r/commits/abc/status': {
          statuses: [{ context: 'funny/review', state: 'success', description: null }],
        },
      }).ci.ciState('o/r', 7, required);
    expect((await own())._unsafeUnwrap()).toEqual({ kind: 'none' });
    expect((await own(['funny/review']))._unsafeUnwrap()).toEqual({ kind: 'green' });
  });

  test('green when every check run completed successfully, with the given token', async () => {
    const { ci, calls } = ciFor({
      'GET /repos/o/r/pulls/7': pull,
      'GET /repos/o/r/commits/abc/check-runs?per_page=100': {
        check_runs: [{ id: 1, name: 'build', status: 'completed', conclusion: 'success' }],
      },
      'GET /repos/o/r/commits/abc/status': { statuses: [] },
    });
    expect((await ci.ciState('o/r', 7))._unsafeUnwrap()).toEqual({ kind: 'green' });
    expect(calls.every((c) => c.auth === 'token tok-1')).toBe(true);
  });

  test('failing with the end of a failed Actions job log', async () => {
    const { ci } = ciFor({
      'GET /repos/o/r/pulls/7': pull,
      'GET /repos/o/r/commits/abc/check-runs?per_page=100': {
        check_runs: [
          {
            id: 9,
            name: 'test',
            status: 'completed',
            conclusion: 'failure',
            app: { slug: 'github-actions' },
          },
        ],
      },
      'GET /repos/o/r/commits/abc/status': { statuses: [] },
      'GET /repos/o/r/actions/jobs/9/logs': 'FAIL src/x.test.ts',
    });
    expect((await ci.ciState('o/r', 7))._unsafeUnwrap()).toEqual({
      kind: 'failing',
      checks: [{ name: 'test', conclusion: 'failure', excerpt: 'FAIL src/x.test.ts' }],
      sha: 'abc',
    });
  });

  test('a failing Actions job names its failed step and its link, and the commit checked', async () => {
    const { ci } = ciFor({
      'GET /repos/o/r/pulls/7': pull,
      'GET /repos/o/r/commits/abc/check-runs?per_page=100': {
        check_runs: [
          {
            id: 9,
            name: 'test',
            status: 'completed',
            conclusion: 'failure',
            app: { slug: 'github-actions' },
            html_url: 'https://github.com/o/r/actions/runs/1/job/9',
          },
        ],
      },
      'GET /repos/o/r/commits/abc/status': { statuses: [] },
      'GET /repos/o/r/actions/jobs/9/logs': 'FAIL src/x.test.ts',
      'GET /repos/o/r/actions/jobs/9': {
        steps: [
          { name: 'Set up job', conclusion: 'success' },
          { name: 'Run tests', conclusion: 'failure' },
          { name: 'Upload', conclusion: 'skipped' },
        ],
      },
    });
    expect((await ci.ciState('o/r', 7))._unsafeUnwrap()).toEqual({
      kind: 'failing',
      checks: [
        {
          name: 'test',
          conclusion: 'failure',
          excerpt: 'FAIL src/x.test.ts',
          url: 'https://github.com/o/r/actions/runs/1/job/9',
          failedStep: 'Run tests',
        },
      ],
      sha: 'abc',
    });
  });

  // The 0security status of PR #342: its service could not run ("add a card").
  // A fix step cannot change that, so it is `blocked`, not `failing`.
  const blockedRoutes = (runs: unknown[]) => ({
    'GET /repos/o/r/pulls/7': pull,
    'GET /repos/o/r/commits/abc/check-runs?per_page=100': { check_runs: runs },
    'GET /repos/o/r/commits/abc/status': {
      statuses: [
        {
          context: '0security - PR Security',
          state: 'error',
          description: 'Review not started: add a card',
        },
      ],
    },
  });

  describe('why a check that ended failed', () => {
    const notesPath = '/repos/o/r/check-runs/9/annotations';
    const jobPath = '/repos/o/r/actions/jobs/9';
    const failedAt = (completedAt: string) => ({
      'GET /repos/o/r/commits/abc/check-runs?per_page=100': {
        check_runs: [
          {
            id: 9,
            name: 'tests',
            status: 'completed',
            conclusion: 'failure',
            completed_at: completedAt,
            app: { slug: 'github-actions' },
          },
        ],
      },
      'GET /repos/o/r/commits/abc/status': { statuses: [] },
      [`GET ${jobPath}/logs`]: '##[error]boom',
    });
    const explained: Record<string, unknown> = {
      [`GET ${notesPath}`]: [],
      [`GET ${jobPath}`]: { steps: [{ name: 'Run tests', conclusion: 'failure' }] },
    };
    const longAgo = '2026-01-01T00:00:00Z';
    const asked = (calls: Array<{ path: string }>) => [
      calls.filter((call) => call.path === notesPath).length,
      calls.filter((call) => call.path === jobPath).length,
    ];

    test('is asked of GitHub once, however often the pull request is polled', async () => {
      const { ci, calls } = ciFor({ ...failedAt(longAgo), ...explained });
      const first = (await ci.commitState('o/r', 'abc'))._unsafeUnwrap();
      expect((await ci.commitState('o/r', 'abc'))._unsafeUnwrap()).toEqual(first);
      expect(first).toMatchObject({ kind: 'failing', checks: [{ failedStep: 'Run tests' }] });
      expect(asked(calls)).toEqual([1, 1]);
    });

    test('is asked again while the check has only just ended', async () => {
      const { ci, calls } = ciFor({ ...failedAt(new Date().toISOString()), ...explained });
      await ci.commitState('o/r', 'abc');
      await ci.commitState('o/r', 'abc');
      expect(asked(calls)).toEqual([2, 2]);
    });

    test('is asked again after a read that failed', async () => {
      const routes: Record<string, unknown> = failedAt(longAgo);
      const { ci, calls } = ciFor(routes);
      const unread = (await ci.commitState('o/r', 'abc'))._unsafeUnwrap();
      expect(unread).not.toMatchObject({ checks: [{ failedStep: 'Run tests' }] });
      Object.assign(routes, explained);
      expect((await ci.commitState('o/r', 'abc'))._unsafeUnwrap()).toMatchObject({
        checks: [{ failedStep: 'Run tests' }],
      });
      expect(asked(calls)).toEqual([2, 2]);
    });
  });

  test('blocked when the only failure is a status whose service could not run', async () => {
    const build = { id: 1, name: 'build', status: 'completed', conclusion: 'success' };
    const { ci } = ciFor(blockedRoutes([build]));
    expect((await ci.ciState('o/r', 7))._unsafeUnwrap()).toEqual({
      kind: 'blocked',
      checks: [
        {
          name: '0security - PR Security',
          conclusion: 'error',
          excerpt: 'Review not started: add a card',
        },
      ],
      sha: 'abc',
    });
  });

  test('blocked when a check run waits for someone (action_required)', async () => {
    const gate = { id: 3, name: 'deploy-gate', status: 'completed', conclusion: 'action_required' };
    const { ci } = ciFor({
      ...blockedRoutes([gate]),
      'GET /repos/o/r/commits/abc/status': { statuses: [] },
    });
    expect((await ci.ciState('o/r', 7))._unsafeUnwrap()).toMatchObject({
      kind: 'blocked',
      checks: [{ name: 'deploy-gate', conclusion: 'action_required' }],
    });
  });

  test('a real failure next to a blocked status is failing, with only the fixable check', async () => {
    const lint = { id: 2, name: 'lint', status: 'completed', conclusion: 'failure' };
    const { ci } = ciFor(blockedRoutes([lint]));
    const state = (await ci.ciState('o/r', 7))._unsafeUnwrap();
    expect(state.kind).toBe('failing');
    expect(state.kind === 'failing' && state.checks.map((c) => c.name)).toEqual(['lint']);
  });

  // goliiive-v2 PRs #2162-2164: the org's Actions budget and artifact storage
  // ran out. The fix loop spent two agent rounds on them as code failures.
  const actionsJob = (id: number, name: string) => ({
    id,
    name,
    status: 'completed',
    conclusion: 'failure',
    app: { slug: 'github-actions' },
  });
  const quotaLog = [
    'Ran 61 rules on 1 file: 0 findings.',
    '##[group]Run actions/upload-artifact@v4',
    '##[error]Failed to CreateArtifact: Artifact storage quota has been hit. Unable to upload any new artifacts.',
    'Post job cleanup.',
  ].join('\n');

  test('blocked when GitHub did not start a job for the Actions budget (said in its annotations)', async () => {
    const { ci, calls } = ciFor({
      ...blockedRoutes([actionsJob(5, 'labeler')]),
      'GET /repos/o/r/commits/abc/status': { statuses: [] },
      'GET /repos/o/r/check-runs/5/annotations': [
        {
          message: 'The job was not started because an Actions budget is preventing further use.',
        },
      ],
    });
    expect((await ci.ciState('o/r', 7))._unsafeUnwrap()).toMatchObject({
      kind: 'blocked',
      checks: [{ name: 'labeler', cause: 'actions-budget' }],
    });
    // 2026-12-16: the job never started, so its log is a 404 that still spends
    // one of the installation's calls on every look; the annotations say why.
    expect(JSON.stringify(calls)).not.toContain('/actions/jobs/5/logs');
  });

  test('blocked when the only error of a job is the full artifact storage', async () => {
    const { ci } = ciFor({
      ...blockedRoutes([actionsJob(6, 'semgrep')]),
      'GET /repos/o/r/commits/abc/status': { statuses: [] },
      'GET /repos/o/r/actions/jobs/6/logs': quotaLog,
    });
    expect((await ci.ciState('o/r', 7))._unsafeUnwrap()).toMatchObject({
      kind: 'blocked',
      checks: [{ name: 'semgrep', cause: 'artifact-quota' }],
    });
  });

  test('a job whose tests failed before its upload hit the quota stays failing', async () => {
    const log = [
      'FAIL src/x.test.ts',
      '##[error]Process completed with exit code 1.',
      quotaLog,
    ].join('\n');
    const { ci } = ciFor({
      ...blockedRoutes([actionsJob(7, 'test')]),
      'GET /repos/o/r/commits/abc/status': { statuses: [] },
      'GET /repos/o/r/actions/jobs/7/logs': log,
    });
    const state = (await ci.ciState('o/r', 7))._unsafeUnwrap();
    expect(state.kind).toBe('failing');
    expect(state.kind === 'failing' && state.checks[0]?.cause).toBeUndefined();
  });

  test('a blocked status that is not required does not count', async () => {
    const build = { id: 1, name: 'build', status: 'completed', conclusion: 'success' };
    const { ci } = ciFor(blockedRoutes([build]));
    expect((await ci.ciState('o/r', 7, ['build']))._unsafeUnwrap()).toEqual({ kind: 'green' });
  });

  test('pending while a check runs, conflict when the PR cannot merge', async () => {
    const running = ciFor({
      'GET /repos/o/r/pulls/7': pull,
      'GET /repos/o/r/commits/abc/check-runs?per_page=100': {
        check_runs: [{ id: 1, name: 'build', status: 'in_progress', conclusion: null }],
      },
      'GET /repos/o/r/commits/abc/status': { statuses: [] },
    });
    expect((await running.ci.ciState('o/r', 7))._unsafeUnwrap()).toEqual({
      kind: 'pending',
      checks: ['build'],
    });

    const dirty = ciFor({ 'GET /repos/o/r/pulls/7': { ...pull, mergeable: false } });
    expect((await dirty.ci.ciState('o/r', 7))._unsafeUnwrap()).toEqual({ kind: 'conflict' });
  });

  test('a refused token is an error naming its kind, and no GitHub call is made', async () => {
    const gh = fakeGithub({});
    const ci = createPullRequestCi(
      createRepoGithub({
        tokenFor: () => errAsync({ message: 'App not installed', kind: 'not-installed' }),
        fetch: gh.fetchImpl,
      }),
    );
    const result = await ci.ciState('o/r', 7);
    expect(result.isErr() && result.error).toMatchObject({ kind: 'not-installed' });
    expect(gh.calls).toEqual([]);
  });
});
