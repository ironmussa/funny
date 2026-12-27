import { describe, test, expect, vi, beforeEach, mock } from 'bun:test';

import { waitFor } from '@funny/test-kit';

const mocks = (() => ({
  copyThreadUploads: vi.fn(),
  hydrateReferencedFiles: vi.fn(async (prompt: string, _base: string) => prompt),
  tm: {
    getThread: vi.fn(),
    updateThread: vi.fn(async () => undefined),
    deleteThread: vi.fn(async () => undefined),
    getThreadMessages: vi.fn(async (): Promise<any> => ({ messages: [], hasMore: false })),
    getThreadWithMessages: vi.fn(async (): Promise<any> => ({ messages: [] })),
  },
  projects: {
    getProject: vi.fn(),
    resolveProjectPath: vi.fn(),
  },
  messageQueue: {
    clearQueue: vi.fn(async () => undefined),
  },
  threadEventBus: {
    emit: vi.fn(),
  },
  isAgentRunning: vi.fn(() => false),
  stopAgent: vi.fn((..._args: unknown[]) => okAsync<void, DomainError>(undefined)),
  startAgent: vi.fn((..._args: unknown[]) => okAsync<void, DomainError>(undefined)),
  cleanupThreadState: vi.fn(),
  createWorktree: vi.fn(),
  findWorktreeForBranch: vi.fn(),
  setupWorktree: vi.fn(),
  removeWorktree: vi.fn(),
  removeBranch: vi.fn(),
  getCurrentBranch: vi.fn(),
  git: vi.fn(),
  wsBroker: { emit: vi.fn(), emitToUser: vi.fn() },
  stopContainer: vi.fn(() => ({ match: (_ok: () => void) => _ok() })),
  invalidateSearch: vi.fn(() => ({ match: (_ok: () => void) => _ok() })),
  killPtysUnderPath: vi.fn(() => 0),
}))();

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

mock.module('../../services/thread-manager.js', () => mocks.tm);

mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({
    projects: mocks.projects,
    messageQueue: mocks.messageQueue,
  }),
}));

mock.module('../../services/thread-event-bus.js', () => ({
  threadEventBus: mocks.threadEventBus,
}));

mock.module('../../services/agent-runner-control.js', () => ({
  startAgent: mocks.startAgent,
  stopAgent: mocks.stopAgent,
  isAgentRunning: mocks.isAgentRunning,
  isAgentStarting: () => false,
  cleanupThreadState: mocks.cleanupThreadState,
}));

const { isSafeGitRefArg } = await import('@funny/core/git');
mock.module('@funny/core/git', () => ({
  isSafeGitRefArg,
  createWorktree: mocks.createWorktree,
  configuredWorktreeRoot: () => null,
  findWorktreeForBranch: mocks.findWorktreeForBranch,
  removeWorktree: mocks.removeWorktree,
  removeBranch: mocks.removeBranch,
  getCurrentBranch: mocks.getCurrentBranch,
  git: mocks.git,
}));

mock.module('@funny/core/ports', () => ({
  portVariables: () => ({}),
  readWorktreePorts: () => [],
  worktreePortEnv: () => ({}),
  setupWorktree: mocks.setupWorktree,
  worktreeSparseExclude: () => ({ patterns: [], ignored: [] }),
}));

mock.module('../../services/command-runner.js', () => ({
  stopCommandsByCwd: vi.fn(async () => undefined),
}));

mock.module('../../services/ws-broker.js', () => ({
  wsBroker: mocks.wsBroker,
}));

mock.module('../../services/podman-service.js', () => ({
  stopContainer: mocks.stopContainer,
}));

mock.module('../../services/thread-service/staged-uploads.js', () => ({
  copyThreadUploads: mocks.copyThreadUploads,
}));

mock.module('../../utils/file-mentions.js', () => ({
  hydrateReferencedFiles: mocks.hydrateReferencedFiles,
}));

mock.module('../../services/pty-manager.js', () => ({
  killPtysUnderPath: mocks.killPtysUnderPath,
}));

mock.module('../../services/project-search-registry.js', () => ({
  projectSearchRegistry: { invalidate: mocks.invalidateSearch },
}));

import { internal, type DomainError } from '@funny/shared/errors';
import { ok, err, okAsync, errAsync } from 'neverthrow';

import {
  updateThread,
  convertToWorktree,
  moveThreadToWorktree,
} from '../../services/thread-service/update.js';

const baseThread = {
  id: 't-1',
  userId: 'u-1',
  projectId: 'p-1',
  title: 'Old title',
  stage: 'backlog',
  status: 'completed',
  mode: 'local',
  provider: 'claude',
  worktreePath: null,
  branch: 'main',
  isScratch: 0,
};

describe('updateThread', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projects.getProject.mockResolvedValue({ id: 'p-1', path: '/repo' });
    mocks.projects.resolveProjectPath.mockResolvedValue(ok('/repo'));
    mocks.tm.getThread.mockImplementation(async (id: string) =>
      id === 't-1' ? { ...baseThread } : undefined,
    );
  });

  test('returns 404 when thread is missing', async () => {
    mocks.tm.getThread.mockResolvedValue(undefined);

    const result = await updateThread({ threadId: 'missing', userId: 'u-1', title: 'X' });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.statusCode).toBe(404);
    }
  });

  test('updates title and emits stage-changed when stage moves', async () => {
    mocks.tm.getThread.mockImplementation(async () => ({
      ...baseThread,
      stage: 'backlog',
    }));

    const result = await updateThread({
      threadId: 't-1',
      userId: 'u-1',
      title: 'New title',
      stage: 'in_progress',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.updateThread).toHaveBeenCalledWith(
      't-1',
      expect.objectContaining({ title: 'New title', stage: 'in_progress' }),
    );
    expect(mocks.threadEventBus.emit).toHaveBeenCalledWith(
      'thread:stage-changed',
      expect.objectContaining({
        threadId: 't-1',
        fromStage: 'backlog',
        toStage: 'in_progress',
      }),
    );
  });

  test('emits archived stage transition', async () => {
    const result = await updateThread({
      threadId: 't-1',
      userId: 'u-1',
      archived: true,
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.updateThread).toHaveBeenCalledWith(
      't-1',
      expect.objectContaining({ archived: 1 }),
    );
    expect(mocks.threadEventBus.emit).toHaveBeenCalledWith(
      'thread:stage-changed',
      expect.objectContaining({ toStage: 'archived' }),
    );
  });
});

describe('updateThread — auto-start idle thread', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projects.getProject.mockResolvedValue({
      id: 'p-1',
      path: '/repo',
      defaultModel: 'sonnet',
      defaultProvider: 'claude',
    });
    mocks.projects.resolveProjectPath.mockResolvedValue(ok('/repo'));
    mocks.getCurrentBranch.mockResolvedValue(ok('main'));
    mocks.createWorktree.mockResolvedValue(ok('/repo/.worktrees/t-1'));
    mocks.findWorktreeForBranch.mockResolvedValue(ok(null));
    mocks.setupWorktree.mockResolvedValue(ok({ postCreateErrors: [] }));
    mocks.git.mockResolvedValue(ok(undefined));
    mocks.copyThreadUploads.mockReturnValue(okAsync(undefined));
    mocks.tm.getThreadMessages.mockResolvedValue({
      messages: [{ id: 'draft-1', content: 'hello', images: null }],
      hasMore: false,
    });
  });

  test('starts agent when idle thread moves to in_progress (local mode)', async () => {
    mocks.tm.getThread.mockImplementation(async () => ({
      ...baseThread,
      status: 'idle',
      initialPrompt: 'Fix the bug',
      stage: 'backlog',
    }));

    const result = await updateThread({
      threadId: 't-1',
      userId: 'u-1',
      stage: 'in_progress',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.startAgent).toHaveBeenCalledWith(
      't-1',
      'Fix the bug',
      '/repo',
      expect.any(String),
      expect.any(String),
      undefined,
      undefined,
      undefined,
      expect.any(String),
      undefined,
      true,
    );
  });

  test('inlines the backlog manifest against the project checkout before starting (local)', async () => {
    mocks.hydrateReferencedFiles.mockResolvedValueOnce('HYDRATED');
    mocks.tm.getThread.mockImplementation(async () => ({
      ...baseThread,
      status: 'idle',
      initialPrompt: '<referenced-files>\n<file path="src/a.ts" />\n</referenced-files>\n\nGo',
      stage: 'backlog',
    }));

    await updateThread({ threadId: 't-1', userId: 'u-1', stage: 'in_progress' });

    expect(mocks.hydrateReferencedFiles).toHaveBeenCalledWith(
      expect.stringContaining('<file path="src/a.ts" />'),
      '/repo',
    );
    expect(mocks.startAgent.mock.calls[0][1]).toBe('HYDRATED');
    // Same checkout: nothing to copy.
    expect(mocks.copyThreadUploads).not.toHaveBeenCalled();
  });

  test('copies uploads into the new worktree and hydrates against the project', async () => {
    mocks.tm.getThread.mockImplementation(async () => ({
      ...baseThread,
      status: 'idle',
      initialPrompt: 'Build',
      mode: 'worktree',
      branch: 'my-app/feature',
      baseBranch: 'main',
      worktreePath: null,
    }));

    await updateThread({ threadId: 't-1', userId: 'u-1', stage: 'in_progress' });

    await waitFor(() => expect(mocks.startAgent).toHaveBeenCalled());
    expect(mocks.copyThreadUploads).toHaveBeenCalledWith('/repo', '/repo/.worktrees/t-1', 't-1');
    expect(mocks.hydrateReferencedFiles).toHaveBeenCalledWith('Build', '/repo');
  });

  test('marks thread failed when project path cannot be resolved', async () => {
    mocks.tm.getThread.mockImplementation(async () => ({
      ...baseThread,
      status: 'idle',
      initialPrompt: 'Fix the bug',
    }));
    mocks.projects.resolveProjectPath.mockResolvedValue(err(new Error('no path')));

    await updateThread({ threadId: 't-1', userId: 'u-1', stage: 'in_progress' });

    expect(mocks.tm.updateThread).toHaveBeenCalledWith(
      't-1',
      expect.objectContaining({ status: 'failed' }),
    );
    expect(mocks.startAgent).not.toHaveBeenCalled();
  });

  test('creates worktree in background when idle worktree thread has no path yet', async () => {
    mocks.tm.getThread.mockImplementation(async () => ({
      ...baseThread,
      status: 'idle',
      initialPrompt: 'Build feature',
      mode: 'worktree',
      branch: 'my-app/feature',
      baseBranch: 'main',
      worktreePath: null,
    }));

    await updateThread({ threadId: 't-1', userId: 'u-1', stage: 'in_progress' });

    expect(mocks.tm.updateThread).toHaveBeenCalledWith(
      't-1',
      expect.objectContaining({ status: 'setting_up' }),
    );

    await waitFor(() => {
      expect(mocks.createWorktree).toHaveBeenCalled();
      expect(mocks.startAgent).toHaveBeenCalledWith(
        't-1',
        'Build feature',
        '/repo/.worktrees/t-1',
        expect.any(String),
        expect.any(String),
        undefined,
        undefined,
        undefined,
        expect.any(String),
        undefined,
        true,
      );
    });
  });

  test('uses existing registered worktree when idle local thread starts on checked-out base branch', async () => {
    mocks.tm.getThread.mockImplementation(async () => ({
      ...baseThread,
      status: 'idle',
      initialPrompt: 'Fix develop',
      stage: 'backlog',
      mode: 'local',
      branch: 'main',
      baseBranch: 'develop',
      worktreePath: null,
    }));
    mocks.findWorktreeForBranch.mockResolvedValueOnce(ok('/repo-worktrees/develop'));

    const result = await updateThread({
      threadId: 't-1',
      userId: 'u-1',
      stage: 'in_progress',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.git).not.toHaveBeenCalledWith(['checkout', 'develop'], expect.anything());
    expect(mocks.tm.updateThread).toHaveBeenCalledWith('t-1', {
      branch: 'develop',
      worktreePath: '/repo-worktrees/develop',
    });
    expect(mocks.startAgent).toHaveBeenCalledWith(
      't-1',
      'Fix develop',
      '/repo-worktrees/develop',
      expect.any(String),
      expect.any(String),
      undefined,
      undefined,
      undefined,
      expect.any(String),
      undefined,
      true,
    );
  });
});

describe('convertToWorktree', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isAgentRunning.mockReturnValue(false);
    mocks.projects.getProject.mockResolvedValue({ id: 'p-1', name: 'My App', path: '/repo' });
    mocks.projects.resolveProjectPath.mockResolvedValue(ok('/repo'));
    mocks.getCurrentBranch.mockResolvedValue(ok('main'));
    mocks.createWorktree.mockResolvedValue(ok('/repo/.worktrees/t-1'));
    mocks.setupWorktree.mockResolvedValue(ok({ postCreateErrors: [] }));
    mocks.tm.getThread.mockImplementation(async (id: string) =>
      id === 't-1'
        ? { ...baseThread, title: 'My Thread', mode: 'local', worktreePath: null }
        : undefined,
    );
  });

  test('returns 404 when thread is missing', async () => {
    mocks.tm.getThread.mockResolvedValue(undefined);

    const result = await convertToWorktree('missing', 'u-1');

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(404);
  });

  test('returns 400 when thread is already in worktree mode', async () => {
    mocks.tm.getThread.mockResolvedValue({ ...baseThread, mode: 'worktree' });

    const result = await convertToWorktree('t-1', 'u-1');

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(400);
  });

  test('returns 400 when thread already has a worktree path', async () => {
    mocks.tm.getThread.mockResolvedValue({
      ...baseThread,
      mode: 'local',
      worktreePath: '/repo/.worktrees/existing',
    });

    const result = await convertToWorktree('t-1', 'u-1');

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(400);
  });

  test('sets setting_up then completes worktree conversion in background', async () => {
    const result = await convertToWorktree('t-1', 'u-1', 'main');

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.updateThread).toHaveBeenCalledWith(
      't-1',
      expect.objectContaining({ status: 'setting_up' }),
    );

    await waitFor(() => {
      expect(mocks.createWorktree).toHaveBeenCalledWith(
        '/repo',
        expect.stringContaining('my-app/my-thread'),
        'main',
        expect.any(Function),
        { reuseExistingBranch: undefined, sparseExclude: { patterns: [], ignored: [] } },
      );
      expect(mocks.tm.updateThread).toHaveBeenCalledWith(
        't-1',
        expect.objectContaining({
          mode: 'worktree',
          worktreePath: '/repo/.worktrees/t-1',
          status: 'completed',
          sessionId: null,
          contextRecoveryReason: 'worktree-convert',
        }),
      );
      expect(mocks.wsBroker.emitToUser).toHaveBeenCalledWith(
        'u-1',
        expect.objectContaining({ type: 'worktree:setup_complete' }),
      );
    });
  });

  test('marks thread failed when worktree creation fails', async () => {
    mocks.createWorktree.mockResolvedValue(err(new Error('git failed')));

    await convertToWorktree('t-1', 'u-1');

    await waitFor(() => {
      expect(mocks.tm.updateThread).toHaveBeenCalledWith(
        't-1',
        expect.objectContaining({ status: 'failed' }),
      );
    });
  });

  test('stops running agent before conversion and leaves the thread stopped', async () => {
    mocks.isAgentRunning.mockReturnValue(true);

    await convertToWorktree('t-1', 'u-1');

    expect(mocks.stopAgent).toHaveBeenCalledWith('t-1');
    await waitFor(() => {
      expect(mocks.tm.updateThread).toHaveBeenCalledWith(
        't-1',
        expect.objectContaining({ mode: 'worktree', status: 'stopped' }),
      );
    });
  });

  test('a finished thread is never left pending, which the UI shows as running', async () => {
    await convertToWorktree('t-1', 'u-1');

    await waitFor(() => {
      expect(mocks.tm.updateThread).toHaveBeenCalledWith(
        't-1',
        expect.objectContaining({ mode: 'worktree' }),
      );
    });
    expect(mocks.tm.updateThread).not.toHaveBeenCalledWith(
      't-1',
      expect.objectContaining({ status: 'pending' }),
    );
  });

  test('marks thread failed when background convert throws unexpectedly', async () => {
    mocks.setupWorktree.mockRejectedValue(new Error('unexpected'));

    await convertToWorktree('t-1', 'u-1');

    await waitFor(() => {
      expect(mocks.tm.updateThread).toHaveBeenCalledWith(
        't-1',
        expect.objectContaining({ status: 'failed' }),
      );
    });
  });
});

describe('moveThreadToWorktree (the agent moves its own thread)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isAgentRunning.mockReturnValue(true);
    mocks.projects.getProject.mockResolvedValue({ id: 'p-1', name: 'My App', path: '/repo' });
    mocks.projects.resolveProjectPath.mockResolvedValue(ok('/repo'));
    mocks.getCurrentBranch.mockResolvedValue(ok('main'));
    mocks.createWorktree.mockResolvedValue(ok('/repo/.worktrees/t-1'));
    mocks.setupWorktree.mockResolvedValue(ok({ postCreateErrors: [] }));
    mocks.findWorktreeForBranch.mockResolvedValue(ok(null));
    mocks.tm.getThread.mockResolvedValue({
      ...baseThread,
      title: 'My Thread',
      mode: 'local',
      worktreePath: null,
      status: 'running',
    });
  });

  test('returns the checkout steps, then every setup step once the setup ends', async () => {
    mocks.createWorktree.mockImplementation(
      async (_p: string, _b: string, _base: string, onProgress: any) => {
        onProgress('worktree:create', 'Creating worktree', 'running');
        onProgress('worktree:create', 'Creating worktree', 'completed');
        return ok('/repo/.worktrees/t-1');
      },
    );
    mocks.setupWorktree.mockImplementation(async (_p: string, _w: string, onProgress: any) => {
      onProgress('cmd:bun install', 'bun install', 'running');
      onProgress('cmd:bun install', 'bun install', 'failed', 'exit 1');
      return ok({ postCreateErrors: ['bun install'] });
    });

    const result = await moveThreadToWorktree('t-1', 'u-1');

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.steps).toEqual([{ label: 'Creating worktree', status: 'completed' }]);
      expect(await result.value.setup).toEqual([
        { label: 'Creating worktree', status: 'completed' },
        { label: 'bun install', status: 'failed' },
      ]);
    }
  });

  test('moves the thread once the checkout exists, without waiting for the setup', async () => {
    // A setup that never ends (a slow `bun install`, or one a runner restart cut off).
    mocks.setupWorktree.mockReturnValue(new Promise(() => {}));

    const result = await moveThreadToWorktree('t-1', 'u-1');

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.updateThread).toHaveBeenCalledWith(
      't-1',
      expect.objectContaining({ mode: 'worktree', worktreePath: '/repo/.worktrees/t-1' }),
    );
    // The setup has not ended: the client keeps showing its live steps.
    expect(mocks.wsBroker.emitToUser).not.toHaveBeenCalledWith(
      'u-1',
      expect.objectContaining({ type: 'worktree:setup_complete' }),
    );
  });

  test('reuses the worktree an earlier move of this thread left, and runs its setup', async () => {
    mocks.findWorktreeForBranch.mockResolvedValue(ok('C:/repo-worktrees/my-thread'));

    const result = await moveThreadToWorktree('t-1', 'u-1');

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.reused).toBe(true);
      expect(result.value.worktreePath).toBe('C:/repo-worktrees/my-thread');
      await result.value.setup;
    }
    expect(mocks.createWorktree).not.toHaveBeenCalled();
    expect(mocks.setupWorktree).toHaveBeenCalledWith(
      '/repo',
      'C:/repo-worktrees/my-thread',
      expect.any(Function),
      expect.any(Object),
    );
  });

  test('never reuses the project checkout, even on the thread branch', async () => {
    mocks.findWorktreeForBranch.mockResolvedValue(ok('/repo/'));

    const result = await moveThreadToWorktree('t-1', 'u-1');

    expect(result.isOk()).toBe(true);
    if (result.isOk()) expect(result.value.reused).toBe(false);
    expect(mocks.createWorktree).toHaveBeenCalledWith(
      '/repo',
      expect.stringContaining('my-app/my-thread'),
      'main',
      expect.any(Function),
      // A branch an earlier, cut-off move left without its worktree is checked out again.
      expect.objectContaining({ reuseExistingBranch: true }),
    );
  });

  test('creates the worktree and switches the thread without stopping its running agent', async () => {
    const result = await moveThreadToWorktree('t-1', 'u-1');

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.worktreePath).toBe('/repo/.worktrees/t-1');
      expect(result.value.branch).toContain('my-app/my-thread');
      expect(result.value.baseBranch).toBe('main');
      await result.value.setup;
    }
    expect(mocks.stopAgent).not.toHaveBeenCalled();
    expect(mocks.tm.updateThread).toHaveBeenCalledTimes(1);
    // The running turn owns the status.
    expect(mocks.tm.updateThread).toHaveBeenCalledWith(
      't-1',
      expect.not.objectContaining({ status: expect.anything() }),
    );
    expect(mocks.tm.updateThread).toHaveBeenCalledWith(
      't-1',
      expect.objectContaining({
        mode: 'worktree',
        worktreePath: '/repo/.worktrees/t-1',
        sessionId: null,
        contextRecoveryReason: 'worktree-convert',
      }),
    );
    expect(mocks.wsBroker.emitToUser).toHaveBeenCalledWith(
      'u-1',
      expect.objectContaining({ type: 'worktree:setup_complete', threadId: 't-1' }),
    );
  });

  test('reports no carried files when the thread edited none', async () => {
    const result = await moveThreadToWorktree('t-1', 'u-1');

    // Paged, never the whole history in one answer.
    expect(mocks.tm.getThreadWithMessages).not.toHaveBeenCalled();
    expect(mocks.tm.getThreadMessages).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: 't-1', direction: 'after' }),
    );
    expect(result._unsafeUnwrap()).toMatchObject({ carried: [], left: [] });
  });

  test('a failure reading the thread edits does not fail the move', async () => {
    mocks.tm.getThreadMessages.mockRejectedValueOnce(new Error('data channel down'));

    const result = await moveThreadToWorktree('t-1', 'u-1');

    expect(result._unsafeUnwrap()).toMatchObject({
      worktreePath: '/repo/.worktrees/t-1',
      carried: [],
      left: [],
    });
  });

  test('a failed checkout leaves the thread untouched and reports the error', async () => {
    mocks.createWorktree.mockResolvedValue(err(new Error('git failed')));

    const result = await moveThreadToWorktree('t-1', 'u-1');

    expect(result.isErr()).toBe(true);
    expect(mocks.tm.updateThread).not.toHaveBeenCalled();
  });

  test('refuses a thread that already has a worktree', async () => {
    mocks.tm.getThread.mockResolvedValue({ ...baseThread, mode: 'worktree' });

    const result = await moveThreadToWorktree('t-1', 'u-1');

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(400);
    expect(mocks.createWorktree).not.toHaveBeenCalled();
  });
});

describe('updateThread — pinned and no-op paths', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projects.getProject.mockResolvedValue({ id: 'p-1', path: '/repo' });
    mocks.projects.resolveProjectPath.mockResolvedValue(ok('/repo'));
    mocks.tm.getThread.mockImplementation(async () => ({ ...baseThread }));
  });

  test('updates pinned flag without stage transition', async () => {
    const result = await updateThread({ threadId: 't-1', userId: 'u-1', pinned: true });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.updateThread).toHaveBeenCalledWith('t-1', { pinned: 1 });
    expect(mocks.threadEventBus.emit).not.toHaveBeenCalled();
  });
});

describe('updateThread — idle branch checkout and failures', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projects.getProject.mockResolvedValue({
      id: 'p-1',
      path: '/repo',
      defaultModel: 'sonnet',
      defaultProvider: 'claude',
    });
    mocks.projects.resolveProjectPath.mockResolvedValue(ok('/repo'));
    mocks.git.mockResolvedValue(ok(undefined));
    mocks.tm.getThreadMessages.mockResolvedValue({ messages: [], hasMore: false });
  });

  test('marks idle thread failed when baseBranch checkout fails', async () => {
    mocks.tm.getThread.mockImplementation(async () => ({
      ...baseThread,
      status: 'idle',
      initialPrompt: 'Work on feature branch',
      branch: 'main',
      baseBranch: 'feature/x',
      worktreePath: null,
    }));
    mocks.git
      .mockResolvedValueOnce(ok(undefined))
      .mockResolvedValueOnce(err(new Error('branch missing')));

    await updateThread({ threadId: 't-1', userId: 'u-1', stage: 'in_progress' });

    expect(mocks.tm.updateThread).toHaveBeenCalledWith(
      't-1',
      expect.objectContaining({ status: 'failed' }),
    );
    expect(mocks.startAgent).not.toHaveBeenCalled();
  });

  test('marks idle thread failed when startAgent rejects', async () => {
    mocks.tm.getThread.mockImplementation(async () => ({
      ...baseThread,
      status: 'idle',
      initialPrompt: 'Go',
      worktreePath: '/repo/.worktrees/existing',
    }));
    mocks.startAgent.mockReturnValueOnce(errAsync(internal('spawn failed')));

    await updateThread({ threadId: 't-1', userId: 'u-1', stage: 'in_progress' });
    await waitFor(() => {
      expect(mocks.tm.updateThread).toHaveBeenCalledWith(
        't-1',
        expect.objectContaining({ status: 'failed' }),
      );
    });
  });

  test('marks idle worktree thread failed when deferred createWorktree fails', async () => {
    mocks.tm.getThread.mockImplementation(async () => ({
      ...baseThread,
      status: 'idle',
      initialPrompt: 'Build',
      mode: 'worktree',
      branch: 'my-app/feature',
      worktreePath: null,
    }));
    mocks.createWorktree.mockResolvedValue(err(new Error('git failed')));

    await updateThread({ threadId: 't-1', userId: 'u-1', stage: 'in_progress' });

    await waitFor(() => {
      expect(mocks.tm.updateThread).toHaveBeenCalledWith(
        't-1',
        expect.objectContaining({ status: 'failed' }),
      );
    });
    expect(mocks.startAgent).not.toHaveBeenCalled();
  });
});
