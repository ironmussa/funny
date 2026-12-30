/**
 * The PR detail used five REST calls in two rounds, one of them the default
 * branch's check runs (not this PR's). It is now one GraphQL request; these
 * tests pin its mapping to the `PRDetail` the summary card and CI tab read.
 */
import { describe, expect, test } from 'bun:test';

import { mapPRDetail, type PRDetailData } from '../../routes/github/pr-detail-graphql.js';

type PRNode = NonNullable<NonNullable<PRDetailData['repository']>['pullRequest']>;

function run(id: number, status: string, conclusion: string | null) {
  return {
    databaseId: id,
    name: `check-${id}`,
    status,
    conclusion,
    url: `https://github.com/acme/widget/runs/${id}`,
    startedAt: '2026-01-01T00:00:00Z',
    completedAt: status === 'COMPLETED' ? '2026-01-01T00:05:00Z' : null,
  };
}

function prNode(overrides: Partial<PRNode> = {}): PRNode {
  return {
    number: 12,
    title: 'Add thing',
    body: null,
    state: 'OPEN',
    isDraft: false,
    merged: false,
    mergeable: 'CONFLICTING',
    mergeStateStatus: 'DIRTY',
    reviewDecision: null,
    reviewRequests: { totalCount: 0 },
    url: 'https://github.com/acme/widget/pull/12',
    additions: 10,
    deletions: 2,
    changedFiles: 3,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-02T00:00:00Z',
    author: { login: 'octo', avatarUrl: 'https://avatars/octo' },
    headRefName: 'feature',
    headRefOid: 'abc123',
    baseRefName: 'master',
    reviews: { nodes: [{ state: 'APPROVED', author: { login: 'rev' } }] },
    commits: {
      totalCount: 4,
      nodes: [
        {
          commit: {
            oid: 'abc123',
            message: 'last commit',
            committedDate: '2026-01-02T12:00:00Z',
            author: { name: 'Octo Cat', user: null },
            checkSuites: {
              nodes: [
                {
                  app: { name: 'GitHub Actions' },
                  checkRuns: {
                    nodes: [
                      run(1, 'COMPLETED', 'SUCCESS'),
                      run(2, 'COMPLETED', 'FAILURE'),
                      run(3, 'IN_PROGRESS', null),
                    ],
                  },
                },
                // A suite with no runs (an app that reported nothing) adds nothing.
                { app: { name: 'Netlify' }, checkRuns: { nodes: [] } },
                {
                  app: null,
                  checkRuns: { nodes: [run(4, 'WAITING', null), run(5, 'COMPLETED', 'SKIPPED')] },
                },
              ],
            },
          },
        },
      ],
    },
    ...overrides,
  };
}

const detail = (pr: PRNode | null) => mapPRDetail({ repository: { pullRequest: pr } });

describe('mapPRDetail', () => {
  test('maps the PR header, refs and stats', () => {
    expect(detail(prNode())).toMatchObject({
      number: 12,
      body: '',
      state: 'open',
      draft: false,
      merged: false,
      mergeable_state: 'conflicting',
      html_url: 'https://github.com/acme/widget/pull/12',
      additions: 10,
      deletions: 2,
      changed_files: 3,
      commits: 4,
      head: { ref: 'feature', sha: 'abc123' },
      base: { ref: 'master' },
      user: { login: 'octo', avatar_url: 'https://avatars/octo' },
      review_decision: 'APPROVED',
      last_commit: {
        sha: 'abc123',
        message: 'last commit',
        author: null,
        author_name: 'Octo Cat',
        date: '2026-01-02T12:00:00Z',
      },
    });
  });

  test('flattens the head commit check runs and tallies them', () => {
    const d = detail(prNode())!;
    expect(d.checks.map((c) => [c.id, c.status, c.conclusion, c.app_name])).toEqual([
      [1, 'completed', 'success', 'GitHub Actions'],
      [2, 'completed', 'failure', 'GitHub Actions'],
      [3, 'in_progress', null, 'GitHub Actions'],
      [4, 'queued', null, null],
      [5, 'completed', 'skipped', null],
    ]);
    expect(d.checks[0].html_url).toBe('https://github.com/acme/widget/runs/1');
    expect([d.checks_passed, d.checks_failed, d.checks_pending]).toEqual([2, 1, 2]);
  });

  test('says who runs each check: the app, its logo, the workflow and the event', () => {
    const node = prNode();
    node.commits.nodes[0].commit.checkSuites = {
      nodes: [
        {
          app: { name: 'GitHub Actions', logoUrl: 'https://avatars/actions' },
          workflowRun: { event: 'pull_request', workflow: { name: 'CI' } },
          checkRuns: { nodes: [run(1, 'COMPLETED', 'SUCCESS')] },
        },
        {
          // An App without a logo has a path of github.com's, not an image funny can load.
          app: { name: 'Jog', logoUrl: '/identicons/app/app/jog' },
          workflowRun: null,
          checkRuns: { nodes: [{ ...run(2, 'COMPLETED', 'NEUTRAL'), title: '42 jobs' }] },
        },
      ],
    };
    expect(detail(node)!.checks).toMatchObject([
      {
        app_name: 'GitHub Actions',
        app_logo_url: 'https://avatars/actions',
        workflow_name: 'CI',
        event: 'pull_request',
        title: null,
      },
      {
        app_name: 'Jog',
        app_logo_url: null,
        workflow_name: null,
        event: null,
        title: '42 jobs',
      },
    ]);
  });

  test('a merged PR reports closed + merged', () => {
    expect(detail(prNode({ state: 'MERGED', merged: true }))).toMatchObject({
      state: 'closed',
      merged: true,
    });
  });

  test('a PR without commits has no checks and no last commit', () => {
    const d = detail(prNode({ commits: { totalCount: 0, nodes: [] } }))!;
    expect(d.checks).toEqual([]);
    expect(d.last_commit).toBeNull();
  });

  test('a missing PR or repository maps to null', () => {
    expect(detail(null)).toBeNull();
    expect(mapPRDetail({ repository: null })).toBeNull();
  });
});

const reviews = (...list: Array<[state: string, login: string]>) => ({
  nodes: list.map(([state, login]) => ({ state, author: { login } })),
});

describe('review decision', () => {
  const decision = (overrides: Partial<PRNode>) => detail(prNode(overrides))!.review_decision;

  test('the latest decisive review per author wins; changes requested outranks approval', () => {
    expect(
      decision({
        reviews: reviews(['CHANGES_REQUESTED', 'a'], ['APPROVED', 'a'], ['APPROVED', 'b']),
      }),
    ).toBe('APPROVED');
    expect(decision({ reviews: reviews(['APPROVED', 'a'], ['CHANGES_REQUESTED', 'b']) })).toBe(
      'CHANGES_REQUESTED',
    );
  });

  test('a comment alone decides nothing', () => {
    expect(decision({ reviews: reviews(['COMMENTED', 'a']) })).toBeNull();
    expect(decision({ reviews: reviews() })).toBeNull();
  });

  test('a review still asked for shows, before and after another approval', () => {
    const reviewRequests = { totalCount: 1 };
    expect(decision({ reviews: reviews(), reviewRequests })).toBe('REVIEW_REQUESTED');
    expect(decision({ reviews: reviews(['APPROVED', 'a']), reviewRequests })).toBe(
      'REVIEW_REQUESTED',
    );
    expect(decision({ reviews: reviews(['CHANGES_REQUESTED', 'a']), reviewRequests })).toBe(
      'CHANGES_REQUESTED',
    );
  });

  test("the decision of the repository's rules wins over the reviews", () => {
    expect(decision({ reviewDecision: 'REVIEW_REQUIRED', reviewRequests: { totalCount: 1 } })).toBe(
      'REVIEW_REQUIRED',
    );
  });
});

describe('merge state', () => {
  const clean: Partial<PRNode> = {
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviews: reviews(),
    commits: { totalCount: 0, nodes: [] },
  };
  const state = (overrides: Partial<PRNode>) =>
    detail(prNode({ ...clean, ...overrides }))!.mergeable_state;

  test('ready when GitHub finds nothing missing', () => {
    expect(state({})).toBe('mergeable');
    expect(state({ mergeStateStatus: 'HAS_HOOKS' })).toBe('mergeable');
    expect(state({ reviewDecision: 'APPROVED' })).toBe('mergeable');
  });

  test('without conflicts but with something left to do, it is not ready', () => {
    expect(state({ reviewRequests: { totalCount: 1 } })).toBe('blocked');
    expect(state({ reviews: reviews(['CHANGES_REQUESTED', 'a']) })).toBe('blocked');
    // The default node's head commit has checks still running.
    expect(state({ commits: prNode().commits })).toBe('blocked');
    expect(state({ isDraft: true })).toBe('blocked');
    for (const mergeStateStatus of ['BLOCKED', 'BEHIND', 'UNSTABLE'])
      expect(state({ mergeStateStatus })).toBe('blocked');
  });

  test('unknown while GitHub still computes it', () => {
    expect(state({ mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' })).toBe('unknown');
    expect(state({ mergeStateStatus: 'UNKNOWN' })).toBe('unknown');
  });
});
