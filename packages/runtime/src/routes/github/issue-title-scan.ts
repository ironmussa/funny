/**
 * Finds issues by a PART of a word in their title.
 *
 * GitHub's search API (REST and GraphQL, every search type) matches whole
 * words: `gemi` does not find "Gemini", though github.com's own issue list
 * does, through an endpoint that is not public. So for a search with words,
 * the runner reads the repository's issues under the same filters, without
 * the words, and keeps the ones whose title holds every word.
 *
 * A scan is at most {@link MAX_SCAN_PAGES} requests of {@link SCAN_PAGE_SIZE}
 * issues (GitHub's search returns no more than 1000 results), in the filters'
 * sort order, and is kept for {@link SCAN_TTL_MS} so that changing the words
 * does not read the repository again.
 */

import { credentialFingerprint } from '@funny/core/github-api';
import type { GitHubIssue } from '@funny/shared';

import type { IssueFilters } from './issue-filters.js';
import type { LinkablePR } from './issue-links.js';
import { fetchIssuesWithLinks, type IssuesWithLinks } from './issues-graphql.js';

const SCAN_PAGE_SIZE = 100;
const MAX_SCAN_PAGES = 10;
const SCAN_TTL_MS = 60_000;
/** Scans kept at once; the oldest goes first. */
const MAX_SCANS = 8;

interface Scan {
  issues: GitHubIssue[];
  pullRequests: LinkablePR[];
}

export interface TitleScanRequest {
  owner: string;
  repo: string;
  state: 'open' | 'closed' | 'all';
  token: string;
  filters: IssueFilters;
}

type FetchPage = typeof fetchIssuesWithLinks;

const scans = new Map<string, { at: number; scan: Promise<Scan> }>();

/** The words of a search, lowercased. */
function titleWords(search: string): string[] {
  return search.toLowerCase().split(/\s+/).filter(Boolean);
}

/** True when the title holds every word of the search, as any part of a word. */
export function titleHasWords(title: string, search: string): boolean {
  const lower = title.toLowerCase();
  return titleWords(search).every((word) => lower.includes(word));
}

/** Adds `more` to `into`; a PR already there gains the issues it closes. */
function addPullRequests(into: Map<number, LinkablePR>, more: LinkablePR[]): void {
  for (const pr of more) {
    const known = into.get(pr.number);
    if (!known) into.set(pr.number, { ...pr, closes: [...pr.closes] });
    else known.closes = [...new Set([...known.closes, ...pr.closes])];
  }
}

async function readAllPages(req: TitleScanRequest, fetchPage: FetchPage): Promise<Scan> {
  const issues: GitHubIssue[] = [];
  const pullRequests = new Map<number, LinkablePR>();
  let cursor: string | null = null;
  for (let page = 0; page < MAX_SCAN_PAGES; page++) {
    const data: IssuesWithLinks = await fetchPage(req.owner, req.repo, {
      state: req.state,
      perPage: SCAN_PAGE_SIZE,
      cursor,
      token: req.token,
      filters: { ...req.filters, search: '' },
    });
    issues.push(...data.issues);
    addPullRequests(pullRequests, data.pullRequests);
    cursor = data.nextCursor;
    if (!cursor) break;
  }
  return { issues, pullRequests: [...pullRequests.values()] };
}

function scanFor(req: TitleScanRequest, fetchPage: FetchPage, now: number): Promise<Scan> {
  const key = `${credentialFingerprint(req.token)}:${req.owner}/${req.repo}:${req.state}:${JSON.stringify(
    { ...req.filters, search: '' },
  )}`;
  const known = scans.get(key);
  if (known && now - known.at < SCAN_TTL_MS) return known.scan;

  const scan = readAllPages(req, fetchPage);
  scans.delete(key);
  scans.set(key, { at: now, scan });
  // A failed scan is not kept: the next search reads again.
  scan.catch(() => {
    if (scans.get(key)?.scan === scan) scans.delete(key);
  });
  while (scans.size > MAX_SCANS) {
    const oldest = scans.keys().next().value;
    if (oldest === undefined) break;
    scans.delete(oldest);
  }
  return scan;
}

/** The issues under the request's filters whose title holds every search word, and their PRs. */
export async function findIssuesByTitle(
  req: TitleScanRequest,
  fetchPage: FetchPage = fetchIssuesWithLinks,
  now: number = Date.now(),
): Promise<Scan> {
  const scan = await scanFor(req, fetchPage, now);
  return {
    issues: scan.issues.filter((issue) => titleHasWords(issue.title, req.filters.search)),
    pullRequests: scan.pullRequests,
  };
}

/**
 * The first page of a search: the issues found by title first, then the ones
 * GitHub's own search found (in the body or comments too) that are not among them.
 */
export function withTitleMatches(page: IssuesWithLinks, byTitle: Scan): IssuesWithLinks {
  const found = new Set(byTitle.issues.map((issue) => issue.number));
  const pullRequests = new Map<number, LinkablePR>();
  addPullRequests(pullRequests, page.pullRequests);
  addPullRequests(pullRequests, byTitle.pullRequests);
  return {
    ...page,
    issues: [...byTitle.issues, ...page.issues.filter((issue) => !found.has(issue.number))],
    pullRequests: [...pullRequests.values()],
  };
}
