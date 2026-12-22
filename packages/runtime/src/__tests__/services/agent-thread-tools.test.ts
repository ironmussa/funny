import { describe, test, expect, beforeEach, vi, mock } from 'bun:test';

import { err, ok, okAsync } from 'neverthrow';

const mocks = (() => ({
  requireThread: vi.fn(),
  ensureThreadCwd: vi.fn(),
  getThread: vi.fn(),
  getThreadMessages: vi.fn(),
  getStatusSummary: vi.fn(),
  getDiffSummary: vi.fn(),
  getSingleFileDiff: vi.fn(),
  resolveRepoRelativePath: vi.fn(),
}))();

mock.module('../../utils/route-helpers.js', () => ({
  requireThread: mocks.requireThread,
  ensureThreadCwd: mocks.ensureThreadCwd,
}));
mock.module('../../services/thread-manager.js', () => ({
  getThread: mocks.getThread,
  getThreadMessages: mocks.getThreadMessages,
}));
mock.module('@funny/core/git', () => ({
  deriveGitSyncState: () => 'dirty',
  getStatusSummary: mocks.getStatusSummary,
  getDiffSummary: mocks.getDiffSummary,
  getSingleFileDiff: mocks.getSingleFileDiff,
  resolveRepoRelativePath: mocks.resolveRepoRelativePath,
}));
mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { parseThreadRef, threadToolDefinitions } from '../../services/agent-thread-tools.js';
import { startTurnChain } from '../../services/thread-message-chain.js';

const USER = 'owner-1';
const THREAD = {
  id: 'other-thread',
  userId: USER,
  title: 'Fix\nthe graph',
  status: 'completed',
  projectId: 'p1',
  mode: 'worktree',
  branch: 'feat/x',
  baseBranch: 'master',
};

function tool(name: string) {
  const t = threadToolDefinitions({ threadId: 'current', userId: USER }).find(
    (x) => x.name === name,
  );
  if (!t) throw new Error(`${name} not registered`);
  return async (args: Record<string, unknown>) => {
    const result = await t.run(args, undefined);
    const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    return { isError: !!result.isError, text };
  };
}

beforeEach(() => {
  for (const fn of Object.values(mocks)) fn.mockReset();
  mocks.requireThread.mockResolvedValue(ok(THREAD));
  mocks.ensureThreadCwd.mockResolvedValue(ok('/work/x'));
});

describe('parseThreadRef', () => {
  test('takes the id out of a funny link, or keeps a bare id', () => {
    expect(parseThreadRef('https://localhost:5173/projects/p/threads/abc-1?panel=review')).toBe(
      'abc-1',
    );
    expect(parseThreadRef('/scratch/s9')).toBe('s9');
    expect(parseThreadRef('  abc-2 ')).toBe('abc-2');
  });

  test("takes the id out of the grid's link, relative or full", () => {
    expect(parseThreadRef('/threads?thread=abc-3')).toBe('abc-3');
    expect(parseThreadRef('https://funny.example/threads?left=kanban&thread=abc-4#x')).toBe(
      'abc-4',
    );
  });
});

describe('funny_read_thread', () => {
  test('checks ownership with the grant user, never one from the model', async () => {
    mocks.getThreadMessages.mockResolvedValue({ messages: [], hasMore: false, total: 0 });
    await tool('funny_read_thread')({ thread: '/threads/other-thread', userId: 'intruder' });
    expect(mocks.requireThread).toHaveBeenCalledWith('other-thread', USER);
  });

  test("another user's thread reads as not found and its messages are never fetched", async () => {
    mocks.requireThread.mockResolvedValue(err({ type: 'FORBIDDEN', message: 'Access denied' }));
    const res = await tool('funny_read_thread')({ thread: 'other-thread' });
    expect(res.isError).toBe(true);
    expect(res.text).toBe('Thread other-thread was not found.');
    expect(mocks.getThreadMessages).not.toHaveBeenCalled();
  });

  test('lists the page with its tool calls and the cursor of older messages', async () => {
    mocks.getThreadMessages.mockResolvedValue({
      messages: [
        { id: 'm1', role: 'user', content: 'why?', timestamp: '2026-01-01T00:00:00Z' },
        {
          id: 'm2',
          role: 'assistant',
          content: '',
          timestamp: '2026-01-01T00:00:05Z',
          toolCalls: [{ name: 'Bash', input: '{"command":"ls"}' }],
        },
      ],
      hasMore: true,
      total: 10,
    });
    const res = await tool('funny_read_thread')({ thread: 'other-thread', limit: 2 });
    expect(mocks.getThreadMessages).toHaveBeenCalledWith({
      threadId: 'other-thread',
      limit: 2,
      cursor: undefined,
      direction: 'before',
    });
    expect(res.text).toContain('title: Fix the graph');
    expect(res.text).toContain('messages: 2 of 10');
    expect(res.text).toContain('↳ tool Bash {"command":"ls"}');
    expect(res.text).toContain('before="2026-01-01T00:00:00Z"');
  });
});

describe('funny_thread_changes', () => {
  test('lists the git state and changed files of the thread checkout', async () => {
    mocks.getStatusSummary.mockReturnValue(
      okAsync({
        dirtyFileCount: 1,
        unpushedCommitCount: 2,
        unpulledCommitCount: 0,
        hasRemoteBranch: true,
        isMergedIntoBase: false,
        linesAdded: 3,
        linesDeleted: 1,
      }),
    );
    mocks.getDiffSummary.mockReturnValue(
      okAsync({
        files: [{ path: 'a.ts', status: 'modified', staged: false, additions: 3, deletions: 1 }],
        total: 1,
        truncated: false,
      }),
    );
    const res = await tool('funny_thread_changes')({ thread: 'other-thread' });
    expect(mocks.ensureThreadCwd).toHaveBeenCalledWith(THREAD, USER);
    expect(mocks.getStatusSummary).toHaveBeenCalledWith('/work/x', 'master');
    expect(res.text).toContain('unpushed commits: 2');
    expect(res.text).toContain('modified  a.ts (+3 −1)');
  });

  test('refuses a path outside the checkout before git reads it', async () => {
    mocks.resolveRepoRelativePath.mockReturnValue(err(new Error('outside')));
    const res = await tool('funny_thread_changes')({ thread: 'other-thread', path: '../../etc' });
    expect(res.isError).toBe(true);
    expect(mocks.getSingleFileDiff).not.toHaveBeenCalled();
  });

  test('shows one file diff', async () => {
    mocks.resolveRepoRelativePath.mockReturnValue(ok('a.ts'));
    mocks.getSingleFileDiff.mockReturnValue(okAsync('@@ -1 +1 @@\n-a\n+b'));
    const res = await tool('funny_thread_changes')({ thread: 'other-thread', path: 'a.ts' });
    expect(mocks.getSingleFileDiff).toHaveBeenCalledWith('/work/x', 'a.ts', false);
    expect(res.text).toContain('+b');
  });

  test('a scratch thread has no git changes', async () => {
    mocks.requireThread.mockResolvedValue(ok({ ...THREAD, isScratch: true, projectId: null }));
    const res = await tool('funny_thread_changes')({ thread: 'other-thread' });
    expect(res.isError).toBe(true);
    expect(mocks.ensureThreadCwd).not.toHaveBeenCalled();
  });
});

describe('funny_send_to_thread', () => {
  function sendTool(answer: unknown) {
    const request = vi.fn(async (_type: string, _data: unknown) => answer);
    const t = threadToolDefinitions({ threadId: 'current', userId: USER }, request).find(
      (x) => x.name === 'funny_send_to_thread',
    );
    if (!t) throw new Error('funny_send_to_thread not registered');
    const run = async (args: Record<string, unknown>) => {
      const result = await t.run(args, undefined);
      const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      return { isError: !!result.isError, text };
    };
    return { run, request };
  }

  test('sends as this thread, with the running turn’s depth + 1, never values from the model', async () => {
    startTurnChain('current', null);
    const { run, request } = sendTool({ id: 'm1', state: 'held', toThreadId: 'b' });
    const result = await run({
      thread: 'https://x/threads/b',
      message: 'fix it',
      threadId: 'spoofed',
      chainDepth: 0,
    });
    expect(request).toHaveBeenCalledWith('data:send_to_thread', {
      threadId: 'current',
      target: 'https://x/threads/b',
      content: 'fix it',
      chainDepth: 1,
    });
    expect(result).toEqual({
      isError: false,
      text: expect.stringContaining('held in thread b until your owner sends or discards it'),
    });
  });

  test('a turn a thread message started sends one deeper', async () => {
    startTurnChain('current', { id: 'm0', fromThreadId: 'a', fromTitle: 'A', chainDepth: 2 });
    const { run, request } = sendTool({ id: 'm1', state: 'delivering', toThreadId: 'b' });
    const result = await run({ thread: 'b', message: 'and this' });
    expect(request.mock.calls[0]).toEqual([
      'data:send_to_thread',
      expect.objectContaining({ chainDepth: 3 }),
    ]);
    expect(result.text).toContain('sent to thread b');
    startTurnChain('current', null);
  });

  test('a refusal is returned as the server worded it', async () => {
    const { run } = sendTool({ error: 'refused', message: 'That thread is archived.' });
    expect(await run({ thread: 'b', message: 'x' })).toEqual({
      isError: true,
      text: 'That thread is archived.',
    });
  });

  test('a transport failure is a tool error', async () => {
    const t = threadToolDefinitions({ threadId: 'current', userId: USER }, async () => {
      throw new Error('offline');
    }).find((x) => x.name === 'funny_send_to_thread');
    if (!t) throw new Error('funny_send_to_thread not registered');
    const result = await t.run({ thread: 'b', message: 'x' }, undefined);
    expect(result.isError).toBe(true);
  });
});

describe('funny_thread_set_stage', () => {
  function stageTool(answer: unknown) {
    const request = vi.fn(async (_type: string, _data: unknown) => answer);
    const t = threadToolDefinitions({ threadId: 'current', userId: USER }, request).find(
      (x) => x.name === 'funny_thread_set_stage',
    );
    if (!t) throw new Error('funny_thread_set_stage not registered');
    const run = async (args: Record<string, unknown>) => {
      const result = await t.run(args, undefined);
      const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      return { isError: !!result.isError, text };
    };
    return { run, request };
  }

  test('sends as this thread (from the grant), with the parsed target and the stage', async () => {
    const { run, request } = stageTool({
      threadId: 'b',
      title: 'Fix\nit',
      fromStage: 'backlog',
      toStage: 'review',
      changed: true,
    });
    const result = await run({
      thread: 'https://x/threads/b?tab=1',
      stage: 'review',
      threadId: 'spoofed',
    });
    expect(request).toHaveBeenCalledWith('data:set_thread_stage', {
      threadId: 'current',
      target: 'b',
      stage: 'review',
    });
    expect(result).toEqual({
      isError: false,
      text: 'Thread b "Fix it" moved from stage backlog to review.',
    });
  });

  test('a move to the current stage says nothing changed', async () => {
    const { run } = stageTool({
      threadId: 'b',
      title: '',
      fromStage: 'done',
      toStage: 'done',
      changed: false,
    });
    expect((await run({ thread: 'b', stage: 'done' })).text).toBe(
      'Thread b is already in stage done; nothing changed.',
    );
  });

  test('forwards stage archived to the server', async () => {
    const { run, request } = stageTool({
      threadId: 'b',
      title: 'Old work',
      fromStage: 'done',
      toStage: 'archived',
      changed: true,
    });
    const result = await run({ thread: 'b', stage: 'archived' });
    expect(request).toHaveBeenCalledWith('data:set_thread_stage', {
      threadId: 'current',
      target: 'b',
      stage: 'archived',
    });
    expect(result).toEqual({
      isError: false,
      text: 'Thread b "Old work" moved from stage done to archived.',
    });
  });

  test('refuses an unknown stage without asking the server', async () => {
    const { run, request } = stageTool({});
    const result = await run({ thread: 'b', stage: 'shipped' });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      'Use one of: backlog, planning, in_progress, review, done, archived.',
    );
    expect(request).not.toHaveBeenCalled();
  });

  test('a refusal is returned as the server worded it', async () => {
    const { run } = stageTool({ error: 'not-found', message: 'Thread b was not found.' });
    expect(await run({ thread: 'b', stage: 'done' })).toEqual({
      isError: true,
      text: 'Thread b was not found.',
    });
  });

  test('a transport failure is a short tool error', async () => {
    const t = threadToolDefinitions({ threadId: 'current', userId: USER }, async () => {
      throw new Error('offline');
    }).find((x) => x.name === 'funny_thread_set_stage');
    if (!t) throw new Error('funny_thread_set_stage not registered');
    const result = await t.run({ thread: 'b', stage: 'done' }, undefined);
    expect(result).toEqual({
      content: [{ type: 'text', text: 'Could not move the thread.' }],
      isError: true,
    });
  });
});
