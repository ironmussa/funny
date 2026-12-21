/**
 * Comments on a factory run's pull request (openspec factory-pr-comments):
 * who counts, the comment triage on a parked run, the replies, the changes
 * sent to the implementer and the reopen. The comments store is the real one,
 * on a test DB; GitHub, the threads and the run control are fakes.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import type { PullRequestComment } from '@funny/core/github-app';
import { err, ok } from 'neverthrow';

import { createRoleRunner } from '../../../services/factory/role-runner/index.js';
import { createFakeRoleThreads } from '../../../services/factory/role-runner/testing.js';
import { createPrCommentWatch } from '../../../services/factory/roles/factory-pr-comment-watch.js';
import {
  countedComments,
  MAX_PR_COMMENT_ROUNDS,
  PR_COMMENT_MARKER,
  publicText,
  type PrCommentDeps,
} from '../../../services/factory/roles/factory-pr-comments.js';
import {
  createPrCommentsRepository,
  type FactoryRunView,
} from '../../../services/factory/runs/index.js';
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

const SINCE = '2026-12-01T00:00:00Z';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

const comment = (over: Partial<PullRequestComment> = {}): PullRequestComment => ({
  kind: 'review_comment',
  id: 10,
  author: 'ana',
  authorType: 'User',
  body: 'Please rename `foo` to `bar`.',
  createdAt: '2026-12-01T10:00:00Z',
  url: 'https://github.com/o/r/pull/7#discussion_r10',
  reviewState: null,
  path: 'src/a.ts',
  line: 4,
  inReplyTo: null,
  ...over,
});

const factory = {
  id: 'factory-1',
  userId: 'enabler',
  projectId: 'project-1',
  prCommentsSince: SINCE,
  prCommentBots: ['coderabbitai'],
};

const run = (over: Partial<FactoryRunView> = {}): FactoryRunView =>
  ({
    id: 'run-1',
    factoryId: 'factory-1',
    issueNumber: 42,
    issueTitle: 'Rename foo',
    prUrl: 'https://github.com/o/r/pull/7',
    state: 'waiting_human',
    threadIds: ['impl-1'],
    triage: null,
    ...over,
  }) as FactoryRunView;

const writers = new Set(['ana', 'leo']);
const canWrite = async (login: string) => ok(writers.has(login));

describe('which comments count', () => {
  test('people with write access and listed bots, written since the setting was turned on', async () => {
    const counted = await countedComments(
      [
        comment({ id: 1, author: 'ana' }),
        // Read access only.
        comment({ id: 2, author: 'mallory' }),
        // Written before the setting was turned on.
        comment({ id: 3, createdAt: '2026-11-30T10:00:00Z' }),
        // The factory's own words.
        comment({ id: 4, body: `Changed in abc\n${PR_COMMENT_MARKER}` }),
        // A listed bot, with its suffix.
        comment({ id: 5, author: 'coderabbitai[bot]', authorType: 'Bot' }),
        // A bot nobody listed.
        comment({ id: 6, author: 'other[bot]', authorType: 'Bot' }),
        // An approval with nothing to say.
        comment({ id: 7, kind: 'review', body: '', reviewState: 'APPROVED' }),
        // A request for changes, even without a body.
        comment({ id: 8, kind: 'review', body: '', reviewState: 'CHANGES_REQUESTED' }),
      ],
      factory,
      canWrite,
    );
    expect(counted.map((c) => c.githubId)).toEqual([1, 5, 8]);
  });

  test('nothing counts while the setting is off', async () => {
    const counted = await countedComments(
      [comment()],
      { ...factory, prCommentsSince: null },
      canWrite,
    );
    expect(counted).toEqual([]);
  });

  test('a login whose access cannot be read is left for the next tick', async () => {
    const counted = await countedComments([comment()], factory, async () => err('boom'));
    expect(counted).toEqual([]);
  });
});

describe('publicText', () => {
  test('pings nobody, links nowhere, and stays short', () => {
    const text = publicText('See [the docs](https://x.y) and @ana, https://evil.example', 40);
    expect(text).not.toContain('https://');
    expect(text).toContain('the docs');
    expect(text).toContain('@​ana');
    expect(text.length).toBeLessThanOrEqual(40);
  });
});

/** A fake GitHub and run around the real store, and what the watch did. */
function harness(
  options: {
    list?: PullRequestComment[];
    heads?: string[];
    turn?: { status: string | null; completedAt: string | null };
    /** The comment triage's agent cannot start (openspec factory-stage-agents). */
    agentError?: string;
    /** GitHub refuses to turn the pull request's auto-merge off. */
    cancelError?: string;
    /** GitHub merged the pull request before its auto-merge could be turned off. */
    mergedFirst?: boolean;
  } = {},
) {
  const comments = createPrCommentsRepository();
  const roleThreads = createFakeRoleThreads();
  const replies: Array<{ where: string; body: string }> = [];
  const sent: Array<{ threadId: string; content: string }> = [];
  const reopened: string[] = [];
  const notices: string[] = [];
  /** In order: `cancel` when auto-merge was turned off, `send` when changes went to the implementer. */
  const order: string[] = [];
  const heads = [...(options.heads ?? [A])];
  let turn = options.turn ?? { status: 'completed', completedAt: '2026-12-01T09:00:00Z' };
  let clock = Date.parse('2026-12-01T12:00:00Z');
  const deps: PrCommentDeps = {
    comments,
    roles: createRoleRunner(roleThreads.port),
    agent: async () =>
      options.agentError
        ? err(options.agentError)
        : ok({ provider: 'claude', model: 'sonnet', effort: null }),
    github: {
      list: async () => ok(options.list ?? [comment()]),
      canWrite,
      replyInline: async (_pr, id, body) => {
        replies.push({ where: `inline:${id}`, body });
        return ok(undefined);
      },
      comment: async (_pr, body) => {
        replies.push({ where: 'conversation', body });
        return ok(undefined);
      },
      head: async () => ok(heads.length > 1 ? heads.shift()! : heads[0]!),
      cancelAutoMerge: async () => {
        order.push('cancel');
        if (options.cancelError) return err(options.cancelError);
        return ok(options.mergedFirst ? 'merged' : 'off');
      },
    },
    implementer: {
      send: async (threadId, content) => {
        order.push('send');
        sent.push({ threadId, content });
        return ok(undefined);
      },
      turn: async () => turn,
    },
    reopen: async (parked) => {
      reopened.push(parked.id);
      return true;
    },
    notify: async (_user, notice) => {
      notices.push(notice.body);
    },
    worktreeBase: async () => ({ baseBranch: 'main', baseFromRemote: true }),
    mode: 'worktree',
    now: () => clock,
  };
  const watch = createPrCommentWatch(deps, factory, 'o/r');
  return {
    watch,
    comments,
    roleThreads,
    replies,
    sent,
    reopened,
    notices,
    order,
    setTurn: (next: typeof turn) => {
      turn = next;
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

describe('a run in flight', () => {
  test('records the comment, which holds the merge, and starts no triage', async () => {
    const h = harness();
    await h.watch.watch(run({ state: 'waiting_ci' }), 7);
    expect((await h.comments.hasUnhandled('run-1'))._unsafeUnwrap()).toBe(true);
    expect(h.roleThreads.launches).toHaveLength(0);
  });

  test('a comment is recorded once, however many ticks read it', async () => {
    const h = harness();
    await h.watch.watch(run({ state: 'waiting_ci' }), 7);
    await h.watch.watch(run({ state: 'waiting_ci' }), 7);
    expect((await h.comments.ofRun('run-1'))._unsafeUnwrap()).toHaveLength(1);
  });
});

describe('a parked run', () => {
  test('starts a read-only triage that reads the comments from a file, not its prompt', async () => {
    const h = harness();
    await h.watch.watch(run(), 7);
    const [launch] = h.roleThreads.launches;
    expect(launch?.readOnly).toBe(true);
    expect(launch?.title).toStartWith('[Factory comments] #42 PR#7 r1 ');
    expect(launch?.prompt).not.toContain('Please rename');
    expect(launch?.roleInputs?.['pr-comments.md']).toContain('Please rename');
    const [stored] = (await h.comments.ofRun('run-1'))._unsafeUnwrap();
    expect(stored?.state).toBe('triaging');
  });

  test('a triage that cannot run read-only starts no thread, keeps the comment and says why once', async () => {
    const reason = 'Pull request comment triage runs read-only; "antigravity" cannot.';
    const h = harness({ agentError: reason });
    await h.watch.watch(run(), 7);
    await h.watch.watch(run(), 7);
    expect(h.roleThreads.launches).toEqual([]);
    const [stored] = (await h.comments.ofRun('run-1'))._unsafeUnwrap();
    expect(stored).toMatchObject({ state: 'pending', failure: reason });
    expect((await h.comments.hasUnhandled('run-1'))._unsafeUnwrap()).toBe(true);
    expect(h.notices).toHaveLength(1);
  });

  test('the triage starts with the stage agent', async () => {
    const h = harness();
    await h.watch.watch(run(), 7);
    expect(h.roleThreads.launches[0]).toMatchObject({ provider: 'claude', model: 'sonnet' });
  });

  test('a question is answered in its own thread and nothing goes to the implementer', async () => {
    const h = harness();
    await h.watch.watch(run(), 7);
    answer(h, {
      comments: [{ id: 'c1', decision: 'answer', reply: 'It is renamed because of @ana' }],
    });
    await h.watch.watch(run(), 7);
    expect(h.replies).toHaveLength(1);
    expect(h.replies[0]?.where).toBe('inline:10');
    expect(h.replies[0]?.body).toContain('@​ana');
    expect(h.replies[0]?.body).toContain(PR_COMMENT_MARKER);
    expect(h.sent).toEqual([]);
    const [stored] = (await h.comments.ofRun('run-1'))._unsafeUnwrap();
    expect(stored?.state).toBe('answered');
    expect((await h.comments.hasUnhandled('run-1'))._unsafeUnwrap()).toBe(false);
  });

  test('a change goes to the implementer, then the run is reopened on the new commit', async () => {
    const h = harness({ heads: [A, A, B] });
    await h.watch.watch(run(), 7);
    answer(h, {
      comments: [
        {
          id: 'c1',
          decision: 'change',
          reply: 'Will rename it.',
          change: 'Rename foo to bar in src/a.ts',
        },
      ],
    });
    await h.watch.watch(run(), 7);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]?.threadId).toBe('impl-1');
    expect(h.sent[0]?.content).toContain('Rename foo to bar in src/a.ts');
    // The reviewer's own text never reaches the implementer.
    expect(h.sent[0]?.content).not.toContain('Please rename');
    let [stored] = (await h.comments.ofRun('run-1'))._unsafeUnwrap();
    expect(stored?.state).toBe('addressing');
    expect(stored?.round).toBe(1);

    // The implementer is still working: nothing moves.
    h.setTurn({ status: 'running', completedAt: null });
    await h.watch.watch(run(), 7);
    expect(h.reopened).toEqual([]);

    // Its turn completed after the follow-up and the head moved to B.
    h.setTurn({ status: 'completed', completedAt: '2026-12-01T13:00:00Z' });
    await h.watch.watch(run(), 7);
    [stored] = (await h.comments.ofRun('run-1'))._unsafeUnwrap();
    expect(stored?.state).toBe('addressed');
    expect(stored?.addressedSha).toBe(B);
    expect(h.replies.at(-1)?.body).toContain(`Changed in ${B.slice(0, 12)}`);
    expect(h.reopened).toEqual(['run-1']);
  });

  test('a turn that pushed nothing fails the comments, tells the member and does not reopen', async () => {
    const h = harness({ heads: [A] });
    await h.watch.watch(run(), 7);
    answer(h, { comments: [{ id: 'c1', decision: 'change', reply: 'ok', change: 'Rename foo' }] });
    await h.watch.watch(run(), 7);
    h.setTurn({ status: 'completed', completedAt: '2026-12-01T13:00:00Z' });
    await h.watch.watch(run(), 7);
    const [stored] = (await h.comments.ofRun('run-1'))._unsafeUnwrap();
    expect(stored?.state).toBe('failed');
    expect(h.reopened).toEqual([]);
    expect(h.notices.at(-1)).toContain('without pushing');
  });

  test('a result that leaves out a comment is tried once more, then the comment fails', async () => {
    const h = harness({
      list: [
        comment({ id: 1, createdAt: '2026-12-01T10:00:00Z' }),
        comment({ id: 2, createdAt: '2026-12-01T10:00:01Z' }),
      ],
    });
    await h.watch.watch(run(), 7);
    answer(h, { comments: [{ id: 'c1', decision: 'no_action' }] });
    await h.watch.watch(run(), 7);
    let stored = (await h.comments.ofRun('run-1'))._unsafeUnwrap();
    expect(stored.map((c) => c.state)).toEqual(['pending', 'pending']);

    // The second attempt is a new round: it does not adopt the first thread.
    await h.watch.watch(run(), 7);
    expect(h.roleThreads.launches).toHaveLength(2);
    expect(h.roleThreads.launches[1]?.title).toStartWith('[Factory comments] #42 PR#7 r2 ');
    answer(h, { comments: [] });
    await h.watch.watch(run(), 7);
    stored = (await h.comments.ofRun('run-1'))._unsafeUnwrap();
    expect(stored.map((c) => c.state)).toEqual(['failed', 'failed']);
    expect(h.notices).toHaveLength(1);
  });

  // A parked run waiting on GitHub's auto-merge: GitHub merged the head the
  // implementer pushed for the changes before the run came back through review.
  test("GitHub's auto-merge is turned off before the changes go to the implementer", async () => {
    const h = harness();
    await h.watch.watch(run(), 7);
    answer(h, { comments: [{ id: 'c1', decision: 'change', reply: 'Ok.', change: 'Rename foo' }] });
    await h.watch.watch(run(), 7);
    expect(h.order).toEqual(['cancel', 'send']);
  });

  test('changes are not sent when auto-merge cannot be turned off', async () => {
    const h = harness({ cancelError: 'forbidden' });
    await h.watch.watch(run(), 7);
    answer(h, { comments: [{ id: 'c1', decision: 'change', reply: 'Ok.', change: 'Rename foo' }] });
    await h.watch.watch(run(), 7);
    expect(h.sent).toEqual([]);
    const [stored] = (await h.comments.ofRun('run-1'))._unsafeUnwrap();
    expect(stored?.state).toBe('failed');
    expect(h.notices.at(-1)).toContain('auto-merge could not be turned off');
  });

  // CodeRabbit on PR #666: the cancel's `merged` answer was read as success,
  // so the changes went to the implementer on a pull request GitHub had merged.
  test('changes are not sent when GitHub merged the pull request first', async () => {
    const h = harness({ mergedFirst: true });
    await h.watch.watch(run(), 7);
    answer(h, { comments: [{ id: 'c1', decision: 'change', reply: 'Ok.', change: 'Rename foo' }] });
    await h.watch.watch(run(), 7);
    expect(h.order).toEqual(['cancel']);
    expect(h.sent).toEqual([]);
    expect(h.reopened).toEqual([]);
    expect((await h.comments.hasUnhandled('run-1'))._unsafeUnwrap()).toBe(false);
  });

  test('changes past the round limit are answered, not sent', async () => {
    const h = harness();
    // Three rounds already sent.
    await h.comments.record(run(), [
      {
        kind: 'issue_comment',
        githubId: 99,
        author: 'ana',
        body: 'x',
        url: 'u',
        path: null,
        line: null,
        reviewState: null,
        createdAt: '2026-12-01T09:00:00Z',
      },
    ]);
    const [old] = (await h.comments.ofRun('run-1'))._unsafeUnwrap();
    await h.comments.startTriage([old!.id], 'old-thread', new Map());
    await h.comments.addressing(old!.id, {
      change: 'x',
      round: MAX_PR_COMMENT_ROUNDS,
      sentAt: 'then',
      sentFromSha: A,
    });
    await h.comments.addressed([old!.id], B);

    await h.watch.watch(run(), 7);
    answer(h, { comments: [{ id: 'c1', decision: 'change', reply: 'ok', change: 'Rename foo' }] });
    await h.watch.watch(run(), 7);
    expect(h.sent).toEqual([]);
    expect(h.replies.at(-1)?.body).toContain('needs a person');
  });

  test('a closed pull request drops what was not acted on', async () => {
    const h = harness();
    await h.watch.watch(run({ state: 'waiting_ci' }), 7);
    await h.watch.drop(run());
    const [stored] = (await h.comments.ofRun('run-1'))._unsafeUnwrap();
    expect(stored?.state).toBe('dropped');
    expect((await h.comments.hasUnhandled('run-1'))._unsafeUnwrap()).toBe(false);
  });
});

describe('the comment store', () => {
  test('moves only from the states a transition allows', async () => {
    const comments = createPrCommentsRepository();
    await comments.record(run(), [
      {
        kind: 'review_comment',
        githubId: 1,
        author: 'ana',
        body: 'x',
        url: 'u',
        path: null,
        line: null,
        reviewState: null,
        createdAt: SINCE,
      },
    ]);
    const [stored] = (await comments.ofRun('run-1'))._unsafeUnwrap();
    // Pending cannot be addressed without a triage.
    expect((await comments.addressed([stored!.id], B))._unsafeUnwrap()).toBe(0);
    expect((await comments.startTriage([stored!.id], 't', new Map()))._unsafeUnwrap()).toBe(1);
    // A second start of the same comment does not move it again.
    expect((await comments.startTriage([stored!.id], 't2', new Map()))._unsafeUnwrap()).toBe(0);
  });
});
