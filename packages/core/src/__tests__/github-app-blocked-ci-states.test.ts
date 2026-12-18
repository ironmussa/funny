import { describe, expect, test } from 'bun:test';

import { okAsync } from 'neverthrow';

import { blockedCiStates, createRepoGithub } from '../github-app/index.js';
import { fakeFetch } from './helpers/test-helpers.js';

const BUDGET = 'The job was not started because an Actions budget is preventing further use.';

const checkRun = (over: Record<string, unknown>) => ({
  checkSuite: { app: { slug: 'github-actions' } },
  databaseId: 1,
  name: 'lint',
  status: 'COMPLETED',
  conclusion: 'SUCCESS',
  url: 'https://github.com/o/r/runs/1',
  title: null,
  summary: null,
  text: null,
  annotations: { nodes: [] },
  steps: { nodes: [] },
  ...over,
});

const pull = (oid: string, runs: unknown[], mergeable = 'MERGEABLE') => ({
  mergeable,
  commits: {
    nodes: [
      {
        commit: {
          oid,
          statusCheckRollup: { contexts: { nodes: runs } },
        },
      },
    ],
  },
});

/** A GitHub answering the GraphQL query with `repository`, and each job's log from `logs`. */
function github(repository: Record<string, unknown>, logs: Record<number, string> = {}) {
  const calls: string[] = [];
  const fetchImpl = fakeFetch(async (url, init) => {
    const path = url.replace('https://api.github.com', '');
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    if (path === '/graphql') {
      return new Response(JSON.stringify({ data: { repository } }), { status: 200 });
    }
    const log = /\/actions\/jobs\/(\d+)\/logs$/.exec(path);
    if (log && logs[Number(log[1])] !== undefined) {
      return new Response(logs[Number(log[1])], { status: 200 });
    }
    return new Response('not found', { status: 404 });
  });
  return { gh: createRepoGithub({ tokenFor: () => okAsync('tok'), fetch: fetchImpl }), calls };
}

describe('blockedCiStates', () => {
  test('a check an Actions budget never started is blocked, read in one request', async () => {
    const { gh, calls } = github({
      pr9: pull('sha9', [
        checkRun({
          databaseId: 11,
          conclusion: 'FAILURE',
          annotations: { nodes: [{ message: BUDGET }] },
        }),
      ]),
      pr12: pull('sha12', [
        checkRun({
          databaseId: 12,
          name: 'test',
          conclusion: 'FAILURE',
          annotations: { nodes: [{ message: BUDGET }] },
        }),
      ]),
    });

    const states = (await blockedCiStates(gh, 'o/r', [9, 12]))._unsafeUnwrap();

    expect(calls).toEqual(['POST /graphql']);
    expect(states.get(9)).toMatchObject({
      kind: 'blocked',
      sha: 'sha9',
      checks: [{ name: 'lint', cause: expect.anything() }],
    });
    expect(states.get(12)?.kind).toBe('blocked');
  });

  test('a blocked Actions job links its job page, which names the workflow run to re-run', async () => {
    const { gh } = github({
      pr9: pull('sha9', [
        checkRun({
          databaseId: 11,
          conclusion: 'FAILURE',
          url: 'https://github.com/o/r/runs/11',
          detailsUrl: 'https://github.com/o/r/actions/runs/700/job/11',
          annotations: { nodes: [{ message: BUDGET }] },
        }),
        checkRun({
          databaseId: 12,
          name: 'external',
          conclusion: 'FAILURE',
          url: 'https://github.com/o/r/runs/12',
          detailsUrl: 'https://ci.example.com/b/12',
          annotations: { nodes: [{ message: BUDGET }] },
        }),
      ]),
    });

    const state = (await blockedCiStates(gh, 'o/r', [9]))._unsafeUnwrap().get(9);

    expect(state).toMatchObject({
      kind: 'blocked',
      checks: [
        { name: 'lint', url: 'https://github.com/o/r/actions/runs/700/job/11' },
        { name: 'external', url: 'https://github.com/o/r/runs/12' },
      ],
    });
  });

  test('a job that ran and failed is read from its log, with the step the answer named', async () => {
    const { gh, calls } = github(
      {
        pr9: pull('sha9', [
          checkRun({
            databaseId: 21,
            name: 'test',
            conclusion: 'FAILURE',
            annotations: { nodes: [{ message: 'Process completed with exit code 1.' }] },
            steps: { nodes: [{ name: 'Run tests', conclusion: 'FAILURE' }] },
          }),
        ]),
      },
      { 21: '##[error]expected 1 to be 2\n' },
    );

    const ci = (await blockedCiStates(gh, 'o/r', [9]))._unsafeUnwrap().get(9);

    expect(calls).toEqual(['POST /graphql', 'GET /repos/o/r/actions/jobs/21/logs']);
    expect(ci).toMatchObject({
      kind: 'failing',
      checks: [{ name: 'test', failedStep: 'Run tests' }],
    });
  });

  test('a passing, a running and a conflicting pull request', async () => {
    const { gh } = github({
      pr1: pull('a', [checkRun({})]),
      pr2: pull('b', [checkRun({ status: 'IN_PROGRESS', conclusion: null })]),
      pr3: pull('c', [checkRun({})], 'CONFLICTING'),
      pr4: null,
    });

    const states = (await blockedCiStates(gh, 'o/r', [1, 2, 3, 4]))._unsafeUnwrap();

    expect(states.get(1)).toEqual({ kind: 'green' });
    expect(states.get(2)).toEqual({ kind: 'pending', checks: ['lint'] });
    expect(states.get(3)).toEqual({ kind: 'conflict' });
    expect(states.has(4)).toBe(false);
  });
});
