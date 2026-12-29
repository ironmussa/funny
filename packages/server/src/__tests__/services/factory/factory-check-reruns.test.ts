/**
 * What GitHub answers of a red commit's failed checks (openspec
 * factory-flaky-base-recheck, D3-D4): whether they passed on the same commit in
 * another run of the same workflow, and running them again.
 */
import { describe, expect, test } from 'bun:test';

import { createRepoGithub, type FailingCheck } from '@funny/core/github-app';
import { errAsync, okAsync } from 'neverthrow';

import {
  passedInAnotherRun,
  rerunEveryFailedJob,
} from '../../../services/factory/github/factory-check-reruns.js';
import { serverOnlyGithubFor } from '../../../services/factory/github/factory-pull-requests.js';
import { fakeFetch } from '../../helpers/builders-services.js';

const page = (run: number, job: number) => `https://github.com/o/r/actions/runs/${run}/job/${job}`;
const failed = (name: string, url?: string): FailingCheck => ({
  name,
  conclusion: 'failure',
  excerpt: '',
  url,
});

function githubOver(routes: Record<string, unknown>) {
  const calls: string[] = [];
  const fetchImpl = fakeFetch(async (url, init) => {
    const key = `${init?.method ?? 'GET'} ${url.replace('https://api.github.com', '')}`;
    calls.push(key);
    return key in routes
      ? new Response(JSON.stringify(routes[key]), { status: 200 })
      : new Response('{}', { status: 403 });
  });
  return { calls, github: createRepoGithub({ tokenFor: () => okAsync('tok'), fetch: fetchImpl }) };
}

const RUNS = 'GET /repos/o/r/actions/runs?head_sha=abc&per_page=100';
const checksPath = (name: string) =>
  `GET /repos/o/r/commits/abc/check-runs?check_name=${name}&per_page=100`;
const runs = {
  // The push, the merge queue's run of the same workflow, and another workflow.
  workflow_runs: [
    { id: 7, workflow_id: 1 },
    { id: 6, workflow_id: 1 },
    { id: 5, workflow_id: 2 },
  ],
};
const answer = (...found: Array<[run: number, conclusion: string]>) => ({
  check_runs: found.map(([run, conclusion]) => ({
    name: 'test',
    conclusion,
    html_url: page(run, run),
  })),
});

describe('a failed check that passed on the same commit', () => {
  const passed = async (checks: ReturnType<typeof answer>) => {
    const { github } = githubOver({ [RUNS]: runs, [checksPath('test')]: checks });
    const check = failed('test', page(7, 7));
    return (await passedInAnotherRun(github, 'o/r', 'abc', [check]))
      ._unsafeUnwrap()
      .map(({ name }) => name);
  };

  test('in the merge queue counts', async () => {
    expect(await passed(answer([7, 'failure'], [6, 'success']))).toEqual(['test']);
  });

  test('under the same name in another workflow does not', async () => {
    expect(await passed(answer([7, 'failure'], [5, 'success']))).toEqual([]);
  });

  test('in a run that is not of this commit does not', async () => {
    expect(await passed(answer([7, 'failure'], [99, 'success']))).toEqual([]);
  });

  test('that failed there too does not', async () => {
    expect(await passed(answer([7, 'failure'], [6, 'failure']))).toEqual([]);
  });

  test('is an error when GitHub does not answer', async () => {
    const { github } = githubOver({});
    const read = await passedInAnotherRun(github, 'o/r', 'abc', [failed('test', page(7, 7))]);
    expect(read.isErr()).toBe(true);
  });
});

describe('running failed checks again', () => {
  test('asks once for each workflow run', async () => {
    const path = 'POST /repos/o/r/actions/runs/7/rerun-failed-jobs';
    const { github, calls } = githubOver({ [path]: {} });
    const checks = [failed('a', page(7, 1)), failed('b', page(7, 2))];
    expect((await rerunEveryFailedJob(github, 'o/r', checks)).isOk()).toBe(true);
    expect(calls).toEqual([path]);
  });

  test('is refused before any request when one is not an Actions job', async () => {
    const { github, calls } = githubOver({});
    const checks = [failed('a', page(7, 1)), failed('ci/external', 'https://ci.example.com/1')];
    const refused = (await rerunEveryFailedJob(github, 'o/r', checks))._unsafeUnwrapErr();
    expect(refused.message).toContain('ci/external');
    expect(calls).toEqual([]);
  });

  test('a refused token is an error', async () => {
    const calls: string[] = [];
    const github = serverOnlyGithubFor(
      {
        ownerToken: async () => 'pat',
        fetch: fakeFetch(async (url) => {
          calls.push(url);
          return new Response('{}');
        }),
      },
      { userId: 'alice', projectId: 'p1' },
      () => errAsync({ kind: 'no-access', message: 'Re-running CI jobs needs actions: write' }),
    );
    const asked = await rerunEveryFailedJob(github, 'o/r', [failed('a', page(7, 1))]);
    expect(asked._unsafeUnwrapErr().message).toContain('actions: write');
    expect(calls).toEqual([]);
  });
});
