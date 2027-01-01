import { describe, test, expect, beforeEach, vi, mock } from 'bun:test';

import { okAsync, errAsync } from 'neverthrow';

// ── Mock dependencies ────────────────────────────────────────────
const { getThread, createAndStartThread } = (() => ({
  getThread: vi.fn(),
  createAndStartThread: vi.fn(),
}))();

mock.module('../../services/thread-manager.js', () => ({ getThread }));
mock.module('../../services/thread-service/create.js', () => ({ createAndStartThread }));
mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { spawnThreadForAgent, spawnThreadOnServer } from '../../services/agent-watch-tool.js';

beforeEach(() => {
  getThread.mockReset();
  createAndStartThread.mockReset();
  createAndStartThread.mockReturnValue(okAsync({ id: 'child-1' }));
});

describe('spawnThreadForAgent — runner-isolation invariant', () => {
  test('takes userId from the closure and projectId from the parent row, not the model', async () => {
    getThread.mockResolvedValue({ id: 'thread-1', userId: 'user-1', projectId: 'proj-1' });

    const result = await spawnThreadForAgent('thread-1', 'user-1', {
      title: 'Subtask',
      prompt: 'do the thing',
    });

    expect(result).toEqual({ ok: true, childId: 'child-1', mode: 'local' });
    expect(createAndStartThread).toHaveBeenCalledTimes(1);
    expect(createAndStartThread).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        projectId: 'proj-1',
        parentThreadId: 'thread-1',
        mode: 'local', // default: parent's current branch, no new branch
        source: 'agent-spawn',
        isScratch: false,
        title: 'Subtask',
        prompt: 'do the thing',
      }),
    );
  });

  test("names its parent's permission mode, so the child never gets a looser one", async () => {
    getThread.mockResolvedValue({
      id: 'thread-1',
      userId: 'user-1',
      projectId: 'proj-1',
      permissionMode: 'confirmEdit',
    });
    await spawnThreadForAgent('thread-1', 'user-1', { title: 'T', prompt: 'p' });
    expect(createAndStartThread).toHaveBeenCalledWith(
      expect.objectContaining({ parentPermissionMode: 'confirmEdit' }),
    );
  });

  test('honors an explicit worktree mode for project threads', async () => {
    getThread.mockResolvedValue({ id: 'thread-1', userId: 'user-1', projectId: 'proj-1' });

    await spawnThreadForAgent('thread-1', 'user-1', {
      title: 'T',
      prompt: 'p',
      mode: 'worktree',
    });

    expect(createAndStartThread).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'worktree' }),
    );
  });
});

describe('spawnThreadOnServer — a project on another runner', () => {
  // openspec spawn-thread-on-another-runner: waiting for the owner is not an error.
  test('answers with the notice that carries the request', async () => {
    const message = 'The user was asked.\nthread_request: req-1\nEnd your turn.';
    const result = await spawnThreadOnServer(
      'thread-1',
      { title: 'T', prompt: 'p', project: 'funny' },
      async () => ({ error: 'needs-approval', message }),
    );
    expect(result).toEqual({ ok: false, notice: message });
  });
});

describe('spawnThreadOnServer — the mode', () => {
  // openspec orchestrator-crew-wake, 2.1: the server takes the default of the parent's policy.
  test('is sent only when the agent named one', async () => {
    const request = mock(async () => ({ error: 'refused', message: 'no' }));
    await spawnThreadOnServer('t', { title: 'T', prompt: 'p', project: 'x' }, request);
    await spawnThreadOnServer('t', { title: 'T', prompt: 'p', mode: 'local' }, request);
    const sent = expect.objectContaining;
    expect(request).toHaveBeenNthCalledWith(1, expect.anything(), sent({ mode: '' }));
    expect(request).toHaveBeenNthCalledWith(2, expect.anything(), sent({ mode: 'local' }));
  });
});

describe('spawnThreadForAgent — scratch parents', () => {
  test('forces local mode + isScratch and a null projectId for a scratch parent', async () => {
    getThread.mockResolvedValue({
      id: 'thread-1',
      userId: 'user-1',
      projectId: '',
      isScratch: true,
    });

    const result = await spawnThreadForAgent('thread-1', 'user-1', {
      title: 'T',
      prompt: 'p',
      mode: 'worktree', // requested worktree, but scratch must stay local
    });

    expect(result).toEqual({ ok: true, childId: 'child-1', mode: 'local' });
    expect(createAndStartThread).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'local', isScratch: true, projectId: null }),
    );
  });
});

describe('spawnThreadForAgent — failure paths', () => {
  test('returns an error and never creates when the parent thread is missing', async () => {
    getThread.mockResolvedValue(null);

    const result = await spawnThreadForAgent('thread-1', 'user-1', { title: 'T', prompt: 'p' });

    expect(result.ok).toBe(false);
    expect(createAndStartThread).not.toHaveBeenCalled();
  });

  test('returns an error for a non-scratch parent with no project', async () => {
    getThread.mockResolvedValue({ id: 'thread-1', userId: 'user-1', projectId: '' });

    const result = await spawnThreadForAgent('thread-1', 'user-1', { title: 'T', prompt: 'p' });

    expect(result.ok).toBe(false);
    expect(createAndStartThread).not.toHaveBeenCalled();
  });

  test('surfaces a createAndStartThread error', async () => {
    getThread.mockResolvedValue({ id: 'thread-1', userId: 'user-1', projectId: 'proj-1' });
    createAndStartThread.mockReturnValue(errAsync({ message: 'boom' }));

    const result = await spawnThreadForAgent('thread-1', 'user-1', { title: 'T', prompt: 'p' });

    expect(result).toEqual({ ok: false, error: 'boom' });
  });
});

describe('spawnThreadOnServer', () => {
  test('asks the server with the parent from the grant and never creates on the runner', async () => {
    const calls: Array<[string, unknown]> = [];
    const request = async (type: string, payload: unknown) => {
      calls.push([type, payload]);
      return {
        type: 'data:spawn_thread_response',
        threadId: 'child-9',
        projectId: 'p2',
        projectName: 'goliiive',
        mode: 'worktree',
      };
    };

    const result = await spawnThreadOnServer(
      'thread-1',
      { title: 'T', prompt: 'p', project: 'goliiive', mode: 'worktree' },
      request as never,
    );

    expect(result).toEqual({
      ok: true,
      childId: 'child-9',
      mode: 'worktree',
      projectName: 'goliiive',
    });
    expect(calls).toEqual([
      [
        'data:spawn_thread',
        {
          threadId: 'thread-1',
          project: 'goliiive',
          title: 'T',
          prompt: 'p',
          mode: 'worktree',
          model: '',
        },
      ],
    ]);
    expect(createAndStartThread).not.toHaveBeenCalled();
    expect(getThread).not.toHaveBeenCalled();
  });

  test("a sandbox in the parent's own project names no project", async () => {
    const calls: unknown[] = [];
    const request = async (_type: string, payload: unknown) => {
      calls.push(payload);
      return { threadId: 'box-1', projectId: 'p1', projectName: 'funny', mode: 'sandbox' };
    };
    const result = await spawnThreadOnServer(
      'thread-1',
      { title: 'T', prompt: 'p', mode: 'sandbox' },
      request as never,
    );
    expect(result).toEqual({ ok: true, childId: 'box-1', mode: 'sandbox', projectName: 'funny' });
    expect(calls).toEqual([
      { threadId: 'thread-1', project: '', title: 'T', prompt: 'p', mode: 'sandbox', model: '' },
    ]);
    expect(createAndStartThread).not.toHaveBeenCalled();
  });

  test("returns the server's refusal as the error", async () => {
    const request = async () => ({
      type: 'data:spawn_thread_response',
      error: 'not-found',
      message: 'No project "x".',
    });
    const result = await spawnThreadOnServer(
      'thread-1',
      { title: 'T', prompt: 'p', project: 'x' },
      request as never,
    );
    expect(result).toEqual({ ok: false, error: 'No project "x".' });
  });

  test('a channel failure is an error, not a throw', async () => {
    const request = async () => {
      throw new Error('down');
    };
    const result = await spawnThreadOnServer(
      'thread-1',
      { title: 'T', prompt: 'p', project: 'x' },
      request as never,
    );
    expect(result.ok).toBe(false);
  });
});
