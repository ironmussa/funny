/**
 * `funny_remove_queued_message` on the server (`services/agent-thread-queue.ts`):
 * the message leaves the queue of a thread of the sender's owner, its text comes
 * back and the viewers are told; every refusal leaves the queue as it was. Real
 * database; only the runner scope check is stubbed.
 */
import { mockCoreGitRepoChecks } from '../helpers/module-mocks.js';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

mockCoreGitRepoChecks();

import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import { FakeBrowserEventSink } from '../helpers/runner-port-fakes.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedProject, seedThread } from '../helpers/test-db.js';

describe('agent thread queue', () => {
  let t: TestApp;
  const browserEvents = new FakeBrowserEventSink();
  const outOfScope = new Set<string>();
  let queue: typeof import('../../services/message-queue-repository.js');
  let removeMessage: ReturnType<
    typeof import('../../services/agent-thread-queue.js').createAgentThreadQueue
  >;

  beforeAll(async () => {
    t = await createTestApp({ browserEvents });
    queue = await import('../../services/message-queue-repository.js');
    const { createAgentThreadQueue } = await import('../../services/agent-thread-queue.js');
    const { agentThreadTargetDeps } = await import('../../services/agent-thread-target.js');
    removeMessage = createAgentThreadQueue({
      ...agentThreadTargetDeps,
      canRunnerActOnThread: async (_runner, _owner, id) => !outOfScope.has(id),
      sandboxThreadOfRunner: async () => null,
      browserEvents: () => browserEvents,
    });
  });

  beforeEach(() => {
    t.cleanup();
    outOfScope.clear();
    browserEvents.deliveries.length = 0;
    seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/tmp/p1' });
    seedThread(t.db, { id: 'sender', projectId: 'p1', userId: 'user-1', title: 'Sender' });
    seedThread(t.db, { id: 'target', projectId: 'p1', userId: 'user-1', title: 'Target' });
  });

  const remove = (target: string, messageId: string, threadId = 'sender') =>
    removeMessage({ runnerId: 'r1', runnerOwnerId: 'user-1', threadId, target, messageId });

  const contents = async (threadId: string) =>
    (await queue.listQueue(threadId)).map((entry) => entry.content);

  test('removes the message, answers its text and tells the viewers', async () => {
    const first = await queue.enqueue('target', { content: 'first', images: '[{}]' });
    await queue.enqueue('target', { content: 'second' });
    const result = await remove('https://funny.local/threads/target', first.id);
    expect(result._unsafeUnwrap()).toEqual({
      threadId: 'target',
      title: 'Target',
      content: 'first',
      imageCount: 1,
      queuedCount: 1,
    });
    expect(await contents('target')).toEqual(['second']);
    expect(browserEvents.deliveries).toEqual([
      expect.objectContaining({
        target: 'thread-viewers',
        id: 'target',
        event: expect.objectContaining({
          type: 'thread:queue_update',
          data: expect.objectContaining({ queuedCount: 1, nextMessage: 'second' }),
        }),
      }),
    ]);
  });

  test('a message the agent already received is said, and nothing is announced', async () => {
    const sent = await queue.enqueue('target', { content: 'sent' });
    await queue.dequeue('target');
    const error = (await remove('target', sent.id))._unsafeUnwrapErr();
    expect(error.kind).toBe('not-found');
    expect(error.message).toContain('already sent to the agent or removed');
    expect(browserEvents.deliveries).toEqual([]);
  });

  test('a message of another thread’s queue is not removed through this one', async () => {
    const own = await queue.enqueue('sender', { content: 'mine' });
    expect((await remove('target', own.id))._unsafeUnwrapErr().kind).toBe('not-found');
    expect(await contents('sender')).toEqual(['mine']);
  });

  test('an empty message id is refused', async () => {
    expect((await remove('target', ' '))._unsafeUnwrapErr().kind).toBe('invalid');
  });

  test('another user’s thread, shared or not, reads as not found', async () => {
    seedThread(t.db, { id: 'theirs', projectId: 'p1', userId: 'user-2' });
    const { repos } = await import('../../db/repos.js');
    await repos.threadShares().createShare({
      threadId: 'theirs',
      sharedWithUserId: 'user-1',
      sharedByUserId: 'user-2',
      level: 'steer',
    });
    const { id } = await queue.enqueue('theirs', { content: 'private' });
    expect((await remove('theirs', id))._unsafeUnwrapErr()).toEqual({
      kind: 'not-found',
      message: 'Thread theirs was not found.',
    });
    expect(await contents('theirs')).toEqual(['private']);
  });

  test.each([
    ['an archived thread', { archived: 1 }, 'archived'],
    ['a read-only thread', { readOnly: 1 }, 'read-only'],
    ['an external session', { createdBy: 'external' }, 'external'],
  ])('refuses %s', async (_name, fields, word) => {
    seedThread(t.db, { id: 'x', projectId: 'p1', userId: 'user-1', ...fields });
    const { id } = await queue.enqueue('x', { content: 'kept' });
    const error = (await remove('x', id))._unsafeUnwrapErr();
    expect(error).toMatchObject({ kind: 'refused', message: expect.stringContaining(word) });
    expect(await contents('x')).toEqual(['kept']);
  });

  test.each([
    ['the factory started', { source: 'factory' }],
    ['is read-only', { readOnly: 1 }],
    ['runs in a sandbox', { runtime: 'sandbox' }],
  ])('refuses a sender that %s', async (_name, fields) => {
    seedThread(t.db, { id: 'held', projectId: 'p1', userId: 'user-1', ...fields });
    const { id } = await queue.enqueue('target', { content: 'kept' });
    expect((await remove('target', id, 'held'))._unsafeUnwrapErr().kind).toBe('refused');
    expect(await contents('target')).toEqual(['kept']);
  });

  test('refuses a sender someone else may steer', async () => {
    const { repos } = await import('../../db/repos.js');
    await repos.threadShares().createShare({
      threadId: 'sender',
      sharedWithUserId: 'user-2',
      sharedByUserId: 'user-1',
      level: 'steer',
    });
    const { id } = await queue.enqueue('target', { content: 'kept' });
    expect((await remove('target', id))._unsafeUnwrapErr().kind).toBe('refused');
    expect(await contents('target')).toEqual(['kept']);
  });

  test.each(['sender', 'target'])(
    'refuses when %s is outside the runner’s scope',
    async (which) => {
      outOfScope.add(which);
      const { id } = await queue.enqueue('target', { content: 'kept' });
      expect((await remove('target', id))._unsafeUnwrapErr().kind).toBe('refused');
      expect(await contents('target')).toEqual(['kept']);
    },
  );
});
