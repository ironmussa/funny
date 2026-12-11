/**
 * Comments on a lane's finish pull request (openspec factory-delivery, D4 to
 * D6): its review decision, the comment triage, one follow-up issue per
 * requested change (never the comment's text), the daily limit, and the
 * rebuild once the follow-up runs merged. The comments store is the real one,
 * on a test DB; GitHub, the threads, the queue and the rebuild are fakes.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import type { PullRequestComment } from '@funny/core/github-app';
import { err, ok } from 'neverthrow';

import { createRoleRunner } from '../../../services/factory/role-runner/index.js';
import { createFakeRoleThreads } from '../../../services/factory/role-runner/testing.js';
import {
  createLaneCommentWatch,
  MAX_LANE_FOLLOW_UPS_PER_DAY,
  type LaneCommentDeps,
  type LaneOfComments,
  type LaneRunOfIssue,
} from '../../../services/factory/roles/factory-lane-pr-comments.js';
import { PR_COMMENT_MARKER } from '../../../services/factory/roles/factory-pr-comments.js';
import { createPrCommentsRepository } from '../../../services/factory/runs/index.js';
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

const SECRET = 'Please fix the map warning (the comment text, never copied).';

const review = (over: Partial<PullRequestComment> = {}): PullRequestComment => ({
  kind: 'review',
  id: 100,
  author: 'jhon',
  authorType: 'User',
  body: SECRET,
  createdAt: '2026-12-01T10:00:00Z',
  url: 'https://github.com/o/r/pull/2183#pullrequestreview-100',
  reviewState: 'CHANGES_REQUESTED',
  path: null,
  line: null,
  inReplyTo: null,
  ...over,
});

const factory = {
  id: 'factory-1',
  userId: 'enabler',
  projectId: 'project-1',
  prCommentsSince: '2026-11-30T00:00:00Z',
  prCommentBots: [] as string[],
  label: 'ready-for-agent',
};

const lane: LaneOfComments = {
  id: 'lane-1',
  factoryId: 'factory-1',
  name: 'posthog',
  branch: 'lane/posthog',
  into: 'qa',
  label: 'lane:posthog',
  finishReview: null,
};

function harness(
  options: {
    list?: PullRequestComment[];
    prCommentsSince?: string | null;
    /** The comment triage's agent cannot start (openspec factory-stage-agents). */
    agentError?: string;
  } = {},
) {
  const comments = createPrCommentsRepository();
  const roleThreads = createFakeRoleThreads();
  const issues: Array<{ title: string; body: string; labels: string[] }> = [];
  const queued: number[] = [];
  const replies: string[] = [];
  const reviews: string[] = [];
  const activities: string[] = [];
  const closed = new Set<number>();
  let laneRuns: LaneRunOfIssue[] = [];
  let open: string[] = [];
  let rebuilds = 0;
  const notices: string[] = [];
  let clock = Date.parse('2026-12-01T12:00:00Z');
  const deps: LaneCommentDeps = {
    comments,
    roles: createRoleRunner(roleThreads.port),
    agent: async () =>
      options.agentError
        ? err(options.agentError)
        : ok({ provider: 'claude', model: 'sonnet', effort: null }),
    github: {
      list: async () => ok(options.list ?? [review()]),
      canWrite: async (login) => ok(login !== 'outsider'),
      replyInline: async (_pr, _id, body) => {
        replies.push(body);
        return ok(undefined);
      },
      comment: async (_pr, body) => {
        replies.push(body);
        return ok(undefined);
      },
      createIssue: async (issue) => {
        issues.push(issue);
        return ok(3000 + issues.length);
      },
      issueClosed: async (n) => ok(closed.has(n)),
    },
    setFinishReview: async (state) => {
      reviews.push(state);
    },
    enqueue: async (n) => {
      queued.push(n);
    },
    laneRuns: async () => laneRuns,
    openRuns: async () => open,
    rebuild: async () => {
      rebuilds += 1;
      return { ok: true };
    },
    record: async (title) => {
      activities.push(title);
    },
    notify: async (_user, notice) => {
      notices.push(notice.body);
    },
    mode: 'worktree',
    now: () => clock,
  };
  const watch = createLaneCommentWatch(
    deps,
    {
      ...factory,
      prCommentsSince:
        options.prCommentsSince === undefined ? factory.prCommentsSince : options.prCommentsSince,
    },
    'o/r',
  );
  return {
    watch,
    deps,
    comments,
    roleThreads,
    issues,
    queued,
    replies,
    reviews,
    activities,
    closed,
    rebuilds: () => rebuilds,
    notices,
    setLaneRuns: (runs: LaneRunOfIssue[]) => {
      laneRuns = runs;
    },
    setOpen: (runs: string[]) => {
      open = runs;
    },
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

/** The triage thread of the last launch answers `result`. */
function answer(h: ReturnType<typeof harness>, result: unknown) {
  const [threadId] = [...h.roleThreads.threads.keys()].slice(-1);
  h.roleThreads.threads.set(threadId!, {
    ...h.roleThreads.threads.get(threadId!)!,
    status: 'completed',
    says: `Done.\n\n\`\`\`json\n${JSON.stringify(result)}\n\`\`\``,
  });
}

const twoChanges = {
  comments: [
    {
      id: 'c1',
      decision: 'change',
      title: 'Show the map fallback in the v2 template',
      issue: 2157,
      reply: 'Two fixes go to the lane.',
      change: 'Render the map-down warning in the v2 template.',
    },
  ],
};

describe("a lane's finish pull request", () => {
  test('its review decision is recorded with comments turned off', async () => {
    const h = harness({ prCommentsSince: null });
    await h.watch.watch(lane, 2183);
    expect(h.reviews).toEqual(['changes_requested']);
    expect((await h.comments.of({ laneId: lane.id }))._unsafeUnwrap()).toEqual([]);
  });

  test("a non-writer's review does not make it changes requested", async () => {
    const h = harness({ list: [review({ author: 'outsider' })] });
    await h.watch.watch(lane, 2183);
    expect(h.reviews).toEqual(['none']);
  });

  test('a writer’s review is recorded once, on the lane, and starts a read-only triage', async () => {
    const h = harness();
    await h.watch.watch(lane, 2183);
    const [launch] = h.roleThreads.launches;
    expect(launch?.readOnly).toBe(true);
    expect(launch?.title).toStartWith('[Factory comments] lane:posthog PR#2183 r1');
    expect(launch?.prompt).not.toContain(SECRET);
    expect(launch?.roleInputs?.['pr-comments.md']).toContain(SECRET);
    const stored = (await h.comments.of({ laneId: lane.id }))._unsafeUnwrap();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ laneId: lane.id, runId: null, state: 'triaging' });
  });

  test('a triage that cannot run read-only starts no thread, keeps the comment and says why once', async () => {
    // Seen on lane posthog's PR #2183: the project's default was Antigravity.
    const reason = 'Pull request comment triage runs read-only; "antigravity" cannot.';
    const h = harness({ agentError: reason });
    await h.watch.watch(lane, 2183);
    await h.watch.watch(lane, 2183);
    expect(h.roleThreads.launches).toEqual([]);
    const [stored] = (await h.comments.of({ laneId: lane.id }))._unsafeUnwrap();
    expect(stored).toMatchObject({ state: 'pending', failure: reason });
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toContain('antigravity');
  });

  test('a requested change opens one follow-up issue in the lane, never with the comment text', async () => {
    const h = harness();
    await h.watch.watch(lane, 2183);
    answer(h, twoChanges);
    await h.watch.watch(lane, 2183);
    expect(h.issues).toHaveLength(1);
    expect(h.issues[0]?.labels).toEqual(['ready-for-agent', 'lane:posthog']);
    expect(h.issues[0]?.title).toBe('[posthog] Show the map fallback in the v2 template');
    expect(h.issues[0]?.body).toContain('Render the map-down warning');
    expect(h.issues[0]?.body).toContain('#2157');
    expect(h.issues[0]?.body).not.toContain(SECRET);
    expect(h.queued).toEqual([3001]);
    expect(h.replies.at(-1)).toContain('#3001');
    expect(h.replies.at(-1)).toContain(PR_COMMENT_MARKER);
    const [stored] = (await h.comments.of({ laneId: lane.id }))._unsafeUnwrap();
    expect(stored).toMatchObject({ state: 'addressing', issueNumber: 3001 });
  });

  test('two separate comments asking for changes open two issues; a question opens none', async () => {
    const h = harness({
      list: [
        review({ id: 1, createdAt: '2026-12-01T10:00:00Z' }),
        review({
          id: 2,
          kind: 'issue_comment',
          reviewState: null,
          createdAt: '2026-12-01T10:01:00Z',
        }),
        review({
          id: 3,
          kind: 'issue_comment',
          reviewState: null,
          createdAt: '2026-12-01T10:02:00Z',
        }),
      ],
    });
    await h.watch.watch(lane, 2183);
    answer(h, {
      comments: [
        { id: 'c1', decision: 'change', reply: 'ok', change: 'Fix A.' },
        { id: 'c2', decision: 'change', reply: 'ok', change: 'Fix B.' },
        { id: 'c3', decision: 'answer', reply: 'Because of X.' },
      ],
    });
    await h.watch.watch(lane, 2183);
    expect(h.issues.map((issue) => issue.title)).toEqual(['[posthog] Fix A.', '[posthog] Fix B.']);
    // A retried tick opens nothing again.
    await h.watch.watch(lane, 2183);
    expect(h.issues).toHaveLength(2);
  });

  test('one review asking for several fixes opens one issue per fix, and the rebuild waits for all', async () => {
    const h = harness();
    await h.watch.watch(lane, 2183);
    answer(h, {
      comments: [
        {
          id: 'c1',
          decision: 'change',
          reply: 'Five fixes go to the lane.',
          parts: [
            { title: 'Map fallback in v2', change: 'Fix A '.repeat(600), issue: 2157 },
            { title: 'Single toast', change: 'Fix B.', issue: 2159 },
            { title: 'Banplus 4xx', change: 'Fix C.' },
          ],
        },
      ],
    });
    await h.watch.watch(lane, 2183);
    expect(h.issues.map((issue) => issue.title)).toEqual([
      '[posthog] Map fallback in v2',
      '[posthog] Single toast',
      '[posthog] Banplus 4xx',
    ]);
    expect(h.queued).toEqual([3001, 3002, 3003]);
    expect(h.replies.at(-1)).toContain('#3001, #3002, #3003');
    const [stored] = (await h.comments.of({ laneId: lane.id }))._unsafeUnwrap();
    expect(stored).toMatchObject({ state: 'addressing', followUpIssues: [3001, 3002, 3003] });

    h.setLaneRuns([
      { issueNumber: 3001, state: 'merged' },
      { issueNumber: 3002, state: 'merged' },
      { issueNumber: 3003, state: 'working' },
    ]);
    await h.watch.watch(lane, 2183);
    expect(h.rebuilds()).toBe(0);
    h.setLaneRuns([
      { issueNumber: 3001, state: 'merged' },
      { issueNumber: 3002, state: 'merged' },
      { issueNumber: 3003, state: 'merged' },
    ]);
    await h.watch.watch(lane, 2183);
    expect(h.rebuilds()).toBe(1);
    expect(h.replies.at(-1)).toContain('#3001, #3002, #3003');
  });

  test('over the daily limit, a change opens no issue and waits', async () => {
    const h = harness({
      list: Array.from({ length: MAX_LANE_FOLLOW_UPS_PER_DAY + 1 }, (_, i) =>
        review({
          id: i + 1,
          kind: 'issue_comment',
          reviewState: null,
          createdAt: `2026-12-01T10:${String(i).padStart(2, '0')}:00Z`,
        }),
      ),
    });
    await h.watch.watch(lane, 2183);
    answer(h, {
      comments: Array.from({ length: MAX_LANE_FOLLOW_UPS_PER_DAY + 1 }, (_, i) => ({
        id: `c${i + 1}`,
        decision: 'change',
        reply: 'ok',
        change: `Fix ${i + 1}.`,
      })),
    });
    await h.watch.watch(lane, 2183);
    expect(h.issues).toHaveLength(MAX_LANE_FOLLOW_UPS_PER_DAY);
    const stored = (await h.comments.of({ laneId: lane.id }))._unsafeUnwrap();
    expect(stored.filter((one) => one.state === 'pending')).toHaveLength(1);
    // No new triage while the day's limit is reached.
    const launches = h.roleThreads.launches.length;
    await h.watch.watch(lane, 2183);
    expect(h.roleThreads.launches).toHaveLength(launches);
  });

  test('the pull request is rebuilt once, when the follow-up run merged and no lane run is open', async () => {
    const h = harness();
    await h.watch.watch(lane, 2183);
    answer(h, twoChanges);
    await h.watch.watch(lane, 2183);
    expect(h.rebuilds()).toBe(0);

    // Its run is still working: no rebuild.
    h.setLaneRuns([{ issueNumber: 3001, state: 'working' }]);
    h.setOpen(['#3001']);
    await h.watch.watch(lane, 2183);
    expect(h.rebuilds()).toBe(0);

    // Merged, but another run of the lane is open.
    h.setLaneRuns([{ issueNumber: 3001, state: 'merged' }]);
    h.setOpen(['#3005']);
    await h.watch.watch(lane, 2183);
    expect(h.rebuilds()).toBe(0);

    h.setOpen([]);
    await h.watch.watch(lane, 2183);
    expect(h.rebuilds()).toBe(1);
    expect(h.replies.at(-1)).toContain('rebuilt this pull request');
    expect(h.replies.at(-1)).toContain('#3001');
    const [stored] = (await h.comments.of({ laneId: lane.id }))._unsafeUnwrap();
    expect(stored?.state).toBe('addressed');

    await h.watch.watch(lane, 2183);
    expect(h.rebuilds()).toBe(1);
  });

  test('a follow-up issue closed without a run counts as settled', async () => {
    const h = harness();
    await h.watch.watch(lane, 2183);
    answer(h, twoChanges);
    await h.watch.watch(lane, 2183);
    h.closed.add(3001);
    await h.watch.watch(lane, 2183);
    expect(h.rebuilds()).toBe(1);
  });

  test('two watchers racing rebuild once', async () => {
    const h = harness();
    await h.watch.watch(lane, 2183);
    answer(h, twoChanges);
    await h.watch.watch(lane, 2183);
    h.setLaneRuns([{ issueNumber: 3001, state: 'merged' }]);
    const other = createLaneCommentWatch(h.deps, factory, 'o/r');
    await Promise.all([h.watch.watch(lane, 2183), other.watch(lane, 2183)]);
    expect(h.rebuilds()).toBe(1);
  });

  test('once the finish pull request closes, comments not acted on are dropped', async () => {
    const h = harness();
    await h.watch.watch(lane, 2183);
    await h.watch.drop(lane);
    const [stored] = (await h.comments.of({ laneId: lane.id }))._unsafeUnwrap();
    expect(stored?.state).toBe('dropped');
  });
});

describe('the comment store with a lane owner', () => {
  test('a row with both owners or with neither is refused', () => {
    const insert = (runId: string | null, laneId: string | null) =>
      testDb.sqlite
        .query(
          `INSERT INTO factory_pr_comments (id, run_id, lane_id, factory_id, kind, github_id, author, body, url, created_at, updated_at)
           VALUES (?, ?, ?, 'f', 'review', '1', 'a', 'b', 'u', 'now', 'now')`,
        )
        .run(crypto.randomUUID(), runId, laneId);
    expect(() => insert('run-1', 'lane-1')).toThrow();
    expect(() => insert(null, null)).toThrow();
    expect(() => insert(null, 'lane-1')).not.toThrow();
  });

  test('a lane comment is not read as a run comment, and one GitHub comment is recorded once per lane', async () => {
    const comments = createPrCommentsRepository();
    const one = {
      kind: 'review' as const,
      githubId: 1,
      author: 'a',
      body: 'b',
      url: 'u',
      path: null,
      line: null,
      reviewState: null,
      createdAt: '2026-12-01T10:00:00Z',
    };
    expect(
      (await comments.record({ laneId: 'lane-1', factoryId: 'f' }, [one]))._unsafeUnwrap(),
    ).toBe(1);
    expect(
      (await comments.record({ laneId: 'lane-1', factoryId: 'f' }, [one]))._unsafeUnwrap(),
    ).toBe(0);
    expect((await comments.ofRun('lane-1'))._unsafeUnwrap()).toEqual([]);
    expect((await comments.record({ id: 'run-1', factoryId: 'f' }, [one]))._unsafeUnwrap()).toBe(1);
  });
});
