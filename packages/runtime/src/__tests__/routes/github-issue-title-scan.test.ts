/**
 * GitHub's search API matches whole words, so `gemi` does not find "Gemini".
 * `issue-title-scan.ts` reads the repository's issues under the same filters
 * and keeps the ones whose title holds every word. These tests pin the match,
 * the paging, the reuse of a scan and the order of a search's first page.
 */
import { describe, expect, test } from 'bun:test';

import type { GitHubIssue } from '@funny/shared';

import { EMPTY_ISSUE_FILTERS } from '../../routes/github/issue-filters.js';
import {
  findIssuesByTitle,
  titleHasWords,
  type TitleScanRequest,
  withTitleMatches,
} from '../../routes/github/issue-title-scan.js';
import type { fetchIssuesWithLinks, IssuesWithLinks } from '../../routes/github/issues-graphql.js';

const issue = (number: number, title: string): GitHubIssue => ({
  number,
  title,
  state: 'open',
  body: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  html_url: `https://github.com/acme/widget/issues/${number}`,
  user: null,
  labels: [],
  comments: 0,
});

const request = (repo: string, search: string): TitleScanRequest => ({
  owner: 'acme',
  repo,
  state: 'open',
  token: 'token',
  filters: { ...EMPTY_ISSUE_FILTERS, search, labels: ['bug'] },
});

/** A fetcher that answers the given pages in order and records what it was asked. */
function pagesOf(pages: GitHubIssue[][]) {
  const calls: Array<Parameters<typeof fetchIssuesWithLinks>[2]> = [];
  const fetchPage: typeof fetchIssuesWithLinks = async (_owner, _repo, opts) => {
    calls.push(opts);
    const index = opts.cursor ? Number(opts.cursor) : 0;
    const last = index >= pages.length - 1;
    return {
      issues: pages[index] ?? [],
      pullRequests: [],
      hasMore: !last,
      nextCursor: last ? null : String(index + 1),
    };
  };
  return { calls, fetchPage };
}

describe('titleHasWords', () => {
  test('a part of a word matches, in any case and order', () => {
    expect(titleHasWords('Gemini: support thinking over ACP', 'gemi')).toBe(true);
    expect(titleHasWords('Gemini: support thinking over ACP', 'ACP emin')).toBe(true);
    expect(titleHasWords('Gemini: support thinking over ACP', 'gemi cursor')).toBe(false);
  });
});

describe('findIssuesByTitle', () => {
  test('reads every page under the filters, without the words, and keeps the title matches', async () => {
    const { calls, fetchPage } = pagesOf([
      [issue(8, 'Context usage with Cursor'), issue(4, 'Gemini thinking')],
      [issue(2, 'Support gemini-cli'), issue(1, 'Docs')],
    ]);

    const found = await findIssuesByTitle(request('paged', 'gemi'), fetchPage);

    expect(found.issues.map((i) => i.number)).toEqual([4, 2]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ perPage: 100, cursor: null, state: 'open' });
    expect(calls[0]?.filters).toMatchObject({ search: '', labels: ['bug'] });
    expect(calls[1]?.cursor).toBe('1');
  });

  test('stops after 10 pages', async () => {
    const { calls, fetchPage } = pagesOf(
      Array.from({ length: 15 }, (_, i) => [issue(i + 1, `Issue ${i + 1}`)]),
    );

    await findIssuesByTitle(request('capped', 'issue'), fetchPage);

    expect(calls).toHaveLength(10);
  });

  test('other words within a minute reuse the scan; later it reads again', async () => {
    const { calls, fetchPage } = pagesOf([[issue(4, 'Gemini thinking'), issue(8, 'Cursor')]]);

    const first = await findIssuesByTitle(request('reused', 'gemi'), fetchPage, 1_000);
    const second = await findIssuesByTitle(request('reused', 'curs'), fetchPage, 30_000);
    expect(first.issues.map((i) => i.number)).toEqual([4]);
    expect(second.issues.map((i) => i.number)).toEqual([8]);
    expect(calls).toHaveLength(1);

    await findIssuesByTitle(request('reused', 'curs'), fetchPage, 62_000);
    expect(calls).toHaveLength(2);
  });

  test('a failed scan is not kept', async () => {
    let attempts = 0;
    const failing: typeof fetchIssuesWithLinks = async () => {
      attempts++;
      throw new Error('GitHub GraphQL error: 502');
    };

    await expect(findIssuesByTitle(request('failing', 'gemi'), failing, 1_000)).rejects.toThrow();
    await expect(findIssuesByTitle(request('failing', 'gemi'), failing, 2_000)).rejects.toThrow();
    expect(attempts).toBe(2);
  });
});

describe('withTitleMatches', () => {
  test('title matches come first and an issue found both ways shows once', () => {
    const page: IssuesWithLinks = {
      issues: [issue(433, 'Provider list'), issue(4, 'Gemini thinking')],
      pullRequests: [
        {
          number: 9,
          url: 'u',
          title: 'PR',
          state: 'open',
          merged: false,
          headRef: 'b',
          closes: [433],
        },
      ],
      hasMore: true,
      nextCursor: 'next',
    };
    const merged = withTitleMatches(page, {
      issues: [issue(4, 'Gemini thinking'), issue(2, 'Support gemini-cli')],
      pullRequests: [
        {
          number: 9,
          url: 'u',
          title: 'PR',
          state: 'open',
          merged: false,
          headRef: 'b',
          closes: [2],
        },
      ],
    });

    expect(merged.issues.map((i) => i.number)).toEqual([4, 2, 433]);
    expect(merged.pullRequests).toHaveLength(1);
    expect(merged.pullRequests[0]?.closes).toEqual([433, 2]);
    expect(merged).toMatchObject({ hasMore: true, nextCursor: 'next' });
  });
});
