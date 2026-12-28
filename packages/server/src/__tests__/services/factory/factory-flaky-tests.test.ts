/**
 * The issues of flaky tests (openspec factory-flaky-base-recheck, D5-D6): one
 * per test and repository, written once by whichever server takes it, with
 * nothing of a log's text left alive in it. Real test DB; the host is a fake.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { errAsync, okAsync } from 'neverthrow';

import type { HostCallError } from '../../../services/factory/host/index.js';
import {
  CLAIM_MS,
  closeAsFlaky,
  type FlakyTestDeps,
  GIVE_UP_MS,
  reportFlakyTests,
} from '../../../services/factory/roles/factory-flaky-tests.js';
import { createFactoryIncidentsRepository } from '../../../services/factory/roles/factory-incidents.js';
import { createTestDb } from '../../helpers/test-db.js';

let testDb: ReturnType<typeof createTestDb>;

beforeEach(async () => {
  testDb = createTestDb();
  const { setConnection } = await import('../../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
});

const START = Date.parse('2026-12-28T12:00:00.000Z');
const reader = { repo: 'o/r', ownerId: 'alice', projectId: 'p1' };
const REFUSED: HostCallError = { kind: 'forbidden', message: 'refused' };

/** A repository's issues, as the host keeps them. */
function tracker() {
  const issues = new Map<number, { title: string; body: string; state: 'open' | 'closed' }>();
  const comments: Array<{ number: number; body: string }> = [];
  const activities: Array<{ title: string }> = [];
  const state = { refuse: false, loseAnswer: false, now: START };
  const deps: FlakyTestDeps = {
    now: () => new Date(state.now),
    activities: {
      recordServerActivity: async ({ title }) => {
        activities.push({ title });
      },
    },
    issues: {
      createIssue: (_reader, issue) => {
        if (state.refuse) return errAsync(REFUSED);
        expect(issue.labels).toBeUndefined();
        const number = issues.size + 1;
        issues.set(number, { ...issue, state: 'open' });
        return state.loseAnswer
          ? errAsync({ kind: 'transient' as const, message: 'no answer' })
          : okAsync({ number, url: `https://github.com/o/r/issues/${number}` });
      },
      markedIssues: (_reader, marker) =>
        okAsync(
          [...issues].flatMap(([number, { body }]) =>
            body.includes(marker) ? [{ number, url: `u/${number}`, body }] : [],
          ),
        ),
      getIssue: (_reader, number) => {
        const issue = issues.get(number);
        return issue
          ? okAsync({
              number,
              title: issue.title,
              url: `u/${number}`,
              state: issue.state,
              pullRequest: false,
              createdAt: '',
            })
          : errAsync({ kind: 'not-found' as const, message: 'gone' });
      },
      reopenIssue: (_reader, number) => {
        issues.get(number)!.state = 'open';
        return okAsync(undefined);
      },
      commentOnIssue: (_reader, number, body) => {
        comments.push({ number, body });
        return okAsync(undefined);
      },
    },
  };
  return {
    issues,
    comments,
    activities,
    state,
    report: () => reportFlakyTests(deps, reader, 'f1'),
  };
}

/** An incident whose re-run passed, with these failed tests in its log. */
async function flaky(failedTests: string[], over: { name?: string; failedStep?: string } = {}) {
  const incidents = createFactoryIncidentsRepository();
  const sha = crypto.randomUUID();
  const opened = await incidents.open({
    repo: 'o/r',
    baseBranch: 'main',
    redSha: sha,
    candidates: [],
    factoryId: 'f1',
    recheck: {
      holds: false,
      checks: [
        {
          name: over.name ?? 'test (client)',
          url: 'https://github.com/o/r/actions/runs/7/job/1',
          failedStep: over.failedStep ?? 'Run tests',
          failedTests,
          passedBefore: true,
        },
      ],
    },
  });
  const incident = opened._unsafeUnwrap()!;
  const close = () => closeAsFlaky(incidents, incident, 'f1', new Date(START));
  expect((await close())._unsafeUnwrap()).toBe(true);
  // Closed once: another server notes nothing.
  expect((await close())._unsafeUnwrap()).toBe(false);
  return sha;
}

describe('the issue of a flaky test', () => {
  test('one issue names the test, the commit and the failed run, and is in the activities', async () => {
    const host = tracker();
    const sha = await flaky(['suite > flaky']);
    await host.report();
    await host.report();
    expect(host.issues.size).toBe(1);
    const issue = host.issues.get(1)!;
    expect(issue.title).toBe('Flaky test: suite > flaky');
    expect(issue.body).toContain('`suite > flaky`');
    expect(issue.body).toContain(sha);
    expect(issue.body).toContain('(https://github.com/o/r/actions/runs/7/job/1)');
    expect(issue.body).toContain('<!-- funny-factory -->');
    expect(host.activities).toEqual([{ title: 'Opened issue #1 for a flaky test' }]);
  });

  test('two servers open one issue', async () => {
    const host = tracker();
    await flaky(['a > b']);
    await Promise.all([host.report(), host.report()]);
    expect(host.issues.size).toBe(1);
  });

  test('flaky again: a comment, and a closed issue is reopened', async () => {
    const host = tracker();
    await flaky(['a > b']);
    await host.report();
    host.issues.get(1)!.state = 'closed';
    const sha = await flaky(['a > b']);
    await host.report();
    expect(host.issues.size).toBe(1);
    expect(host.issues.get(1)!.state).toBe('open');
    expect(host.comments).toMatchObject([{ number: 1 }]);
    expect(host.comments[0]!.body).toContain(sha);
    expect(host.comments[0]!.body).toContain('2 times');
  });

  test('a deleted issue is opened again', async () => {
    const host = tracker();
    await flaky(['a > b']);
    await host.report();
    host.issues.delete(1);
    await flaky(['a > b']);
    await host.report();
    expect(host.issues.size).toBe(1);
    expect(host.comments).toEqual([]);
  });

  test('no named test, or more than three, is one issue for the check', async () => {
    const host = tracker();
    await flaky([], { name: 'build', failedStep: 'Install' });
    await flaky(['a', 'b', 'c', 'd']);
    await host.report();
    expect([...host.issues.values()].map((issue) => issue.title)).toEqual([
      'Flaky test: build',
      'Flaky test: test (client)',
    ]);
    expect(host.issues.get(1)!.body).toContain('Failed step: `Install`');
  });

  test('a refused issue is tried again on a later tick, for 24 hours', async () => {
    const host = tracker();
    host.state.refuse = true;
    await flaky(['a > b']);
    await host.report();
    host.state.refuse = false;
    // Not at once: the attempt may still be under way on another server.
    await host.report();
    expect(host.issues.size).toBe(0);
    host.state.now += CLAIM_MS + 1;
    await host.report();
    expect(host.issues.size).toBe(1);

    host.state.refuse = true;
    await flaky(['c > d']);
    await host.report();
    host.state.refuse = false;
    host.state.now = START + GIVE_UP_MS + 1;
    await host.report();
    expect(host.issues.size).toBe(1);
  });

  test('an issue whose answer was lost is found, not opened twice', async () => {
    const host = tracker();
    host.state.loseAnswer = true;
    await flaky(['a > b']);
    await host.report();
    host.state.loseAnswer = false;
    host.state.now += CLAIM_MS + 1;
    await host.report();
    expect(host.issues.size).toBe(1);
    await flaky(['a > b']);
    host.state.now += CLAIM_MS + 1;
    await host.report();
    expect(host.comments).toMatchObject([{ number: 1 }]);
  });

  test("a log's text mentions nobody and adds no markup", async () => {
    const host = tracker();
    await flaky(['x` @admin <!-- y --> [l](http://e.vil)\n# big `closes #1']);
    await host.report();
    const issue = host.issues.get(1)!;
    expect(issue.title).not.toMatch(/@admin/);
    const line = issue.body.split('\n')[0]!;
    // All of it is inside one code span: its own backticks are gone, and so are its lines.
    expect(line).toContain("`x' @admin <!-- y --> [l](http://e.vil) # big 'closes #1`");
    expect(issue.body.replace(/`[^`\n]*`/g, '')).not.toMatch(/@admin|e\.vil|closes/);
  });
});
