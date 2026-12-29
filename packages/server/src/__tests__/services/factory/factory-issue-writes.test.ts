/**
 * The issue reads and writes an agent's issue tools use (openspec
 * project-orchestrator-tools), over a fake GitHub REST: a listing pages and
 * leaves pull requests out, labels change several at once, blockers are
 * written by the blocker's REST id, issue text carries each author's role,
 * and a refusal reaches the port as its kind.
 */
import { describe, expect, test } from 'bun:test';

import { createRepoGithub } from '@funny/core/github-app';
import { okAsync } from 'neverthrow';

import { toHostCallError } from '../../../services/factory/github/factory-host-errors.js';
import { createFactoryRepoReads } from '../../../services/factory/github/factory-repo-reads.js';
import { fakeFetch } from '../../helpers/builders-services.js';

interface Call {
  method: string;
  path: string;
  body?: unknown;
}

/** A GitHub that answers `routes` (keyed `METHOD path`) and 404 for anything else. */
function githubOver(routes: Record<string, unknown | { status: number; body?: unknown }>) {
  const calls: Call[] = [];
  const fetchImpl = fakeFetch(async (url, init) => {
    const method = init?.method ?? 'GET';
    const path = url.replace('https://api.github.com', '');
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, ...(body !== undefined && { body }) });
    const key = `${method} ${path}`;
    if (!(key in routes)) return new Response('{"message":"Not Found"}', { status: 404 });
    const answer = routes[key];
    if (answer && typeof answer === 'object' && 'status' in answer) {
      const { status, body: payload } = answer as { status: number; body?: unknown };
      return new Response(JSON.stringify(payload ?? {}), { status });
    }
    return new Response(JSON.stringify(answer ?? {}), { status: 200 });
  });
  const github = createRepoGithub({ tokenFor: () => okAsync('tok'), fetch: fetchImpl });
  return { reads: createFactoryRepoReads('o/r', github), calls };
}

const listed = (number: number, extra: Record<string, unknown> = {}) => ({
  number,
  title: `Issue ${number}`,
  html_url: `https://github.com/o/r/issues/${number}`,
  state: 'open',
  updated_at: '2026-12-01T00:00:00Z',
  labels: [{ name: 'bug' }],
  assignees: [{ login: 'ana' }],
  ...extra,
});

describe('issue listing', () => {
  test('lists issues newest update first, leaves pull requests out and pages by cursor', async () => {
    const { reads, calls } = githubOver({
      'GET /repos/o/r/issues?state=open&sort=updated&direction=desc&per_page=2&page=1&labels=bug': [
        listed(12),
        listed(13, { pull_request: {} }),
      ],
      'GET /repos/o/r/issues?state=open&sort=updated&direction=desc&per_page=2&page=2&labels=bug': [
        listed(9),
      ],
    });

    const first = (
      await reads.listIssues({ state: 'open', labels: ['bug'], limit: 2 })
    )._unsafeUnwrap();
    expect(first.issues).toEqual([
      {
        number: 12,
        title: 'Issue 12',
        url: 'https://github.com/o/r/issues/12',
        state: 'open',
        labels: ['bug'],
        assignees: ['ana'],
        updatedAt: '2026-12-01T00:00:00Z',
      },
    ]);
    // A page GitHub filled counts as full even when pull requests were dropped from it.
    expect(first.nextCursor).toBe('2');

    const second = (
      await reads.listIssues({ state: 'open', labels: ['bug'], limit: 2, cursor: '2' })
    )._unsafeUnwrap();
    expect(second.issues.map((i) => i.number)).toEqual([9]);
    expect(second.nextCursor).toBeNull();
    expect(calls).toHaveLength(2);
  });

  test('a page is never larger than GitHub allows', async () => {
    const { reads, calls } = githubOver({});
    await reads.listIssues({ state: 'all', limit: 500 });
    expect(calls[0]?.path).toContain('per_page=100');
  });
});

describe('issue text', () => {
  test("carries the role of the issue's author and of each comment's", async () => {
    const { reads } = githubOver({
      'GET /repos/o/r/issues/7': {
        title: 'Broken',
        body: 'steps',
        user: { login: 'stranger' },
        author_association: 'NONE',
      },
      'GET /repos/o/r/issues/7/comments?per_page=100': [
        { body: 'confirmed', user: { login: 'ana' }, author_association: 'COLLABORATOR' },
        { body: 'me too', user: { login: 'bob' }, author_association: 'CONTRIBUTOR' },
        { body: 'old', user: { login: 'eve' } },
      ],
      'GET /repos/o/r/collaborators/ana/permission': { permission: 'write' },
    });
    const text = (await reads.issueText(7))._unsafeUnwrap();
    expect(text.author).toEqual({ login: 'stranger', role: 'other' });
    expect(text.comments.map((c) => c.role)).toEqual(['writer', 'other', 'unknown']);
  });

  test('a member or a collaborator writes only with the permission to, asked once each', async () => {
    const by = (login: string, association: string) => ({
      body: login,
      user: { login },
      author_association: association,
    });
    const permission = (login: string) => `/repos/o/r/collaborators/${login}/permission`;
    const { reads, calls } = githubOver({
      'GET /repos/o/r/issues/7': { title: 'Broken', ...by('owner', 'OWNER') },
      'GET /repos/o/r/issues/7/comments?per_page=100': [
        by('ana', 'COLLABORATOR'),
        by('ana', 'COLLABORATOR'),
        by('max', 'MEMBER'),
        by('reader', 'MEMBER'),
        by('triager', 'COLLABORATOR'),
        by('gone', 'MEMBER'),
        by('hidden', 'MEMBER'),
        by('first', 'FIRST_TIME_CONTRIBUTOR'),
      ],
      [`GET ${permission('ana')}`]: { permission: 'write' },
      [`GET ${permission('max')}`]: { permission: 'admin' },
      [`GET ${permission('reader')}`]: { permission: 'read' },
      [`GET ${permission('triager')}`]: { permission: 'read', role_name: 'triage' },
      [`GET ${permission('hidden')}`]: { status: 403 },
    });
    const text = (await reads.issueText(7))._unsafeUnwrap();
    expect(text.author?.role).toBe('writer');
    expect(text.comments.map((c) => `${c.author} ${c.role}`)).toEqual([
      'ana writer',
      'ana writer',
      'max writer',
      'reader other',
      'triager other',
      'gone other',
      'hidden unknown',
      'first other',
    ]);
    expect(calls.filter(({ path }) => path === permission('ana'))).toHaveLength(1);
    expect(calls.some(({ path }) => path === permission('first'))).toBe(false);
  });
});

describe('issue writes', () => {
  test('labels are taken off one by one (a missing one is fine) and put on at once', async () => {
    const { reads, calls } = githubOver({
      'DELETE /repos/o/r/issues/4/labels/needs-triage': [],
      'POST /repos/o/r/issues/4/labels': [],
    });
    const result = await reads.editLabels(4, {
      add: ['bug', 'p1'],
      remove: ['needs-triage', 'absent label'],
    });
    expect(result.isOk()).toBe(true);
    expect(calls).toEqual([
      { method: 'DELETE', path: '/repos/o/r/issues/4/labels/needs-triage' },
      { method: 'DELETE', path: '/repos/o/r/issues/4/labels/absent%20label' },
      { method: 'POST', path: '/repos/o/r/issues/4/labels', body: { labels: ['bug', 'p1'] } },
    ]);
  });

  test('reopening sets the state to open', async () => {
    const { reads, calls } = githubOver({ 'PATCH /repos/o/r/issues/4': {} });
    expect((await reads.reopenIssue(4)).isOk()).toBe(true);
    expect(calls).toEqual([
      { method: 'PATCH', path: '/repos/o/r/issues/4', body: { state: 'open' } },
    ]);
  });

  test("a blocker is added and removed by the blocker's REST id", async () => {
    const { reads, calls } = githubOver({
      'GET /repos/o/r/issues/10': { id: 5010 },
      'POST /repos/o/r/issues/13/dependencies/blocked_by': {},
      'DELETE /repos/o/r/issues/13/dependencies/blocked_by/5010': {},
    });
    expect((await reads.addBlocker(13, 10)).isOk()).toBe(true);
    expect((await reads.removeBlocker(13, 10)).isOk()).toBe(true);
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([
      {
        method: 'POST',
        path: '/repos/o/r/issues/13/dependencies/blocked_by',
        body: { issue_id: 5010 },
      },
      { method: 'DELETE', path: '/repos/o/r/issues/13/dependencies/blocked_by/5010' },
    ]);
  });

  test("a refusal reaches the port as its kind, never GitHub's status", async () => {
    const { reads } = githubOver({
      'PATCH /repos/o/r/issues/4': { status: 403, body: { message: 'Resource not accessible' } },
      'POST /repos/o/r/issues': { status: 422, body: { message: 'Validation Failed' } },
    });
    const forbidden = await reads.reopenIssue(4);
    expect(toHostCallError(forbidden._unsafeUnwrapErr()).kind).toBe('forbidden');
    const invalid = await reads.createIssue({ title: '', body: '' });
    expect(toHostCallError(invalid._unsafeUnwrapErr()).kind).toBe('invalid');
    const missing = await reads.addBlocker(13, 999);
    expect(toHostCallError(missing._unsafeUnwrapErr()).kind).toBe('not-found');
  });
});

describe('sub-issues and marked issues', () => {
  test('a sub-issue is added by its REST id', async () => {
    const { reads, calls } = githubOver({
      'GET /repos/o/r/issues/9': { id: 9009, number: 9 },
      'POST /repos/o/r/issues/4/sub_issues': {},
    });
    expect((await reads.addSubIssue(4, 9)).isOk()).toBe(true);
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { sub_issue_id: 9009 } });
  });

  const SUBS = '/repos/o/r/issues/4/sub_issues?per_page=100';
  const closed = Array.from({ length: 100 }, (_, i) => ({ number: i + 10, state: 'closed' }));

  test('every page of the sub-issues is read, each with its state', async () => {
    const { reads } = githubOver({
      [`GET ${SUBS}&page=1`]: closed,
      [`GET ${SUBS}&page=2`]: [{ number: 200, state: 'open' }, { number: 201 }],
    });
    expect(reads.subIssues).toBeFunction();
    const subs = (await reads.subIssues(4))._unsafeUnwrap();
    expect(subs).toHaveLength(102);
    // One of unknown state counts as open.
    expect(subs.filter(({ state }) => state === 'open').map(({ number }) => number)).toEqual([
      200, 201,
    ]);
  });

  test.each([
    ['a later page fails', { [`GET ${SUBS}&page=1`]: closed }],
    ['an answer is not a list', { [`GET ${SUBS}&page=1`]: {} }],
    [
      'there are more pages than are read',
      Object.fromEntries(
        Array.from({ length: 100 }, (_, i) => [`GET ${SUBS}&page=${i + 1}`, closed]),
      ),
    ],
  ])('when %s, the sub-issues are an error and never a part of them', async (_what, routes) => {
    const { reads } = githubOver(routes);
    expect(reads.subIssues).toBeFunction();
    expect((await reads.subIssues(4)).isErr()).toBe(true);
  });

  test("only an App's issues opened since then carry a marker that counts", async () => {
    const issue = (number: number, over: Record<string, unknown> = {}) => ({
      number,
      html_url: `u/${number}`,
      created_at: '2026-01-02T00:00:00Z',
      body: 'text <!-- mark --> more',
      user: { login: 'funny[bot]' },
      ...over,
    });
    const query =
      'state=all&sort=created&direction=desc&since=2026-01-01T00%3A00%3A00Z&per_page=100&page=1';
    const { reads } = githubOver({
      [`GET /repos/o/r/issues?${query}`]: [
        issue(1),
        issue(2, { user: { login: 'mallory' } }),
        issue(3, { body: null }),
        issue(4, { pull_request: {} }),
        issue(5, { created_at: '2025-12-31T00:00:00Z' }),
      ],
    });
    const found = await reads.markedIssues('<!-- mark -->', '2026-01-01T00:00:00Z');
    expect(found._unsafeUnwrap().map((i) => i.number)).toEqual([1]);
  });
});
