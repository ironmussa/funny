import { afterAll, beforeEach, describe, expect, mock, test, vi } from 'bun:test';
/**
 * Where a workflow's agent steps work and which pull request `create_pr` opens
 * (openspec `fix-workflow-thread-actions`).
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { okAsync } from 'neverthrow';

interface ParentThread {
  id: string;
  mode: 'local' | 'worktree';
  worktreePath?: string | null;
  branch?: string;
  baseBranch?: string;
}

const mocks = {
  getThread: vi.fn(async (_id: string): Promise<ParentThread | undefined> => undefined),
  createAndStartThread: vi.fn((_params: unknown) => okAsync({ id: 'child-1' })),
  createPR: vi.fn((..._args: unknown[]) => okAsync('https://github.com/acme/repo/pull/7')),
};

mock.module('../../services/thread-manager.js', () => ({
  getThread: mocks.getThread,
  getThreadWithMessages: async () => ({ messages: [{ role: 'assistant', content: 'done' }] }),
}));
mock.module('../../services/thread-service/create.js', () => ({
  createAndStartThread: mocks.createAndStartThread,
  createIdleThread: vi.fn(),
}));
mock.module('../../services/git-pipelines/agent-completion.js', () => ({
  waitForAgentCompletion: vi.fn(),
  waitForAgentCompletionPoll: async () => undefined,
}));
mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({
    profile: { getGitIdentity: async () => null, getGithubToken: async () => null },
    projects: { getProject: async () => null },
    threadEvents: { saveThreadEvent: async () => undefined },
  }),
}));
mock.module('../../services/ws-broker.js', () => ({
  wsBroker: { emit: vi.fn(), emitToUser: vi.fn() },
}));
const actualGit = { ...(await import('@funny/core/git')) };
mock.module('@funny/core/git', () => ({ ...actualGit, createPR: mocks.createPR }));

import { RuntimeActionProvider } from '../../services/pipeline-adapter.js';

const worktree = mkdtempSync(join(tmpdir(), 'funny-step-worktree-'));
writeFileSync(join(worktree, '.git'), 'gitdir: /elsewhere\n');
afterAll(() => rmSync(worktree, { recursive: true, force: true }));

const provider = new RuntimeActionProvider({ threadId: 't1', projectId: 'p1', userId: 'u1' });
const spawn = () => provider.spawnAgent({ prompt: 'go', cwd: worktree });

beforeEach(() => {
  mocks.createAndStartThread.mockClear();
  mocks.createPR.mockClear();
});

describe('an agent step works in the checkout of its thread', () => {
  test("a worktree thread's step runs in the worktree", async () => {
    mocks.getThread.mockResolvedValue({ id: 't1', mode: 'worktree', worktreePath: worktree });
    expect((await spawn()).ok).toBe(true);
    expect(mocks.createAndStartThread).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'worktree', worktreePath: worktree, parentThreadId: 't1' }),
    );
  });

  test("a local thread's step runs in the project directory, as before", async () => {
    mocks.getThread.mockResolvedValue({ id: 't1', mode: 'local' });
    expect((await spawn()).ok).toBe(true);
    const params = mocks.createAndStartThread.mock.calls[0]![0];
    expect(params).toMatchObject({ mode: 'local' });
    expect(params).not.toHaveProperty('worktreePath');
  });

  test('a missing worktree fails the step and starts no agent', async () => {
    const gone = join(worktree, 'gone');
    mocks.getThread.mockResolvedValue({ id: 't1', mode: 'worktree', worktreePath: gone });
    const result = await spawn();
    expect(result.ok).toBe(false);
    expect(result.error).toContain(gone);
    expect(mocks.createAndStartThread).not.toHaveBeenCalled();
  });

  test('a worktree thread that has no worktree yet fails the step', async () => {
    mocks.getThread.mockResolvedValue({ id: 't1', mode: 'worktree', worktreePath: null });
    expect((await spawn()).ok).toBe(false);
    expect(mocks.createAndStartThread).not.toHaveBeenCalled();
  });
});

describe('create_pr', () => {
  beforeEach(() => {
    mocks.getThread.mockResolvedValue({ id: 't1', mode: 'local', branch: 'b', baseBranch: 'main' });
  });

  test('opens a draft against the base the workflow names', async () => {
    const result = await provider.createPr({
      cwd: worktree,
      title: 'T',
      base: 'develop',
      draft: true,
    });
    expect(result).toMatchObject({ ok: true, output: 'https://github.com/acme/repo/pull/7' });
    expect(mocks.createPR.mock.calls[0]!.slice(3)).toEqual(['develop', undefined, { draft: true }]);
  });

  test("defaults to the thread's base branch and a regular pull request", async () => {
    await provider.createPr({ cwd: worktree, title: 'T' });
    expect(mocks.createPR.mock.calls[0]!.slice(3)).toEqual(['main', undefined, {}]);
  });
});
