/**
 * What a merge durability check reads from GitHub (openspec
 * factory-outcomes-over-time, D6): an issue's timeline and a branch's
 * commits, over recorded responses.
 */
import { describe, expect, test } from 'bun:test';

import { createRepoGithub } from '@funny/core/github-app';
import { okAsync } from 'neverthrow';

import { createFactoryRepoReads } from '../../../services/factory/github/factory-repo-reads.js';
import { fakeFetch } from '../../helpers/builders-services.js';

const MERGED = '2026-12-01T10:00:00Z';

/** A timeline as GitHub answers it, trimmed to the fields that matter. */
const TIMELINE = [
  { event: 'closed', created_at: '2026-12-01T10:00:05Z' },
  // An issue opened before the merge that mentions it: not a signal.
  {
    event: 'cross-referenced',
    created_at: '2026-12-02T09:00:00Z',
    source: { type: 'issue', issue: { number: 40, created_at: '2026-11-20T09:00:00Z' } },
  },
  // A pull request that mentions it: not a signal.
  {
    event: 'cross-referenced',
    created_at: '2026-12-02T10:00:00Z',
    source: {
      type: 'issue',
      issue: { number: 41, created_at: '2026-12-02T10:00:00Z', pull_request: { url: 'x' } },
    },
  },
  {
    event: 'cross-referenced',
    created_at: '2026-12-06T10:00:00Z',
    source: { type: 'issue', issue: { number: 42, created_at: '2026-12-06T10:00:00Z' } },
  },
  { event: 'reopened', created_at: '2026-12-03T10:00:00Z' },
  { event: 'reopened', created_at: '2026-12-08T10:00:00Z' },
];

function readsOver(routes: Record<string, unknown>) {
  const calls: string[] = [];
  const fetchImpl = fakeFetch(async (url) => {
    const key = url.replace('https://api.github.com', '');
    calls.push(key);
    if (!(key in routes)) return new Response('not found', { status: 404 });
    return new Response(JSON.stringify(routes[key]), { status: 200 });
  });
  const github = createRepoGithub({ tokenFor: () => okAsync('tok'), fetch: fetchImpl });
  return { reads: createFactoryRepoReads('o/r', github), calls };
}

describe('activitySince', () => {
  test('the first reopening after the merge and the issues opened after it that reference it', async () => {
    const { reads } = readsOver({ '/repos/o/r/issues/33/timeline?per_page=100': TIMELINE });
    const activity = (await reads.activitySince(33, MERGED))._unsafeUnwrap();
    expect(activity).toEqual({
      reopenedAt: '2026-12-03T10:00:00Z',
      referencedBy: [{ issueNumber: 42, createdAt: '2026-12-06T10:00:00Z' }],
    });
  });

  test('a host that does not answer is an error, not an empty activity', async () => {
    const { reads } = readsOver({});
    expect((await reads.activitySince(33, MERGED)).isErr()).toBe(true);
  });
});

describe('commitsSince', () => {
  test('lists the branch commits after the time with their messages', async () => {
    const query = `sha=main&since=${encodeURIComponent(MERGED)}&per_page=100`;
    const { reads, calls } = readsOver({
      [`/repos/o/r/commits?${query}`]: [
        {
          sha: 'r1',
          commit: {
            message: 'Revert "fix: x"\n\nThis reverts commit abc123.',
            committer: { date: '2026-12-04T10:00:00Z' },
          },
        },
      ],
    });
    const commits = (await reads.commitsSince('main', MERGED))._unsafeUnwrap();
    expect(commits).toEqual([
      {
        sha: 'r1',
        message: 'Revert "fix: x"\n\nThis reverts commit abc123.',
        committedAt: '2026-12-04T10:00:00Z',
      },
    ]);
    expect(calls).toEqual([`/repos/o/r/commits?${query}`]);
  });
});
