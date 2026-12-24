import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { ThreadWorktreeFacts } from '@funny/core/git';
import { okAsync } from 'neverthrow';
import { ok } from 'neverthrow';

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
mock.module('../../services/agent-runner-control.js', () => ({ isAgentRunning: () => false }));
mock.module('../../services/ws-broker.js', () => ({
  wsBroker: { emit: vi.fn(), emitToUser: vi.fn() },
}));

import {
  createWorktreeRecovery,
  type RecoveryThread,
  type WorktreeRecoveryDeps,
} from '../../services/thread-service/worktree-recovery.js';

const THREAD: RecoveryThread = {
  id: 'thread-abcdef',
  userId: 'u1',
  projectId: 'p1',
  title: 'Fix the bug',
  mode: 'worktree',
  worktreePath: '/wt/project/feat-x',
  branch: 'project/feat-x',
  baseBranch: 'main',
};

const GONE: ThreadWorktreeFacts = {
  checkoutExists: false,
  localBranchExists: false,
  remoteBranchExists: false,
  headCommit: null,
  commitExists: false,
  inBase: false,
};

let facts: ThreadWorktreeFacts[];
let deps: WorktreeRecoveryDeps;

function setFacts(...sequence: Partial<ThreadWorktreeFacts>[]) {
  facts = sequence.map((f) => ({ ...GONE, ...f }));
}

beforeEach(() => {
  setFacts({});
  deps = {
    getThread: vi.fn(async () => THREAD),
    resolveProjectPath: vi.fn(async () => ok('/repo/project')),
    projectName: vi.fn(async () => 'Project'),
    readFacts: vi.fn(() => okAsync(facts.length > 1 ? facts.shift()! : facts[0]!)),
    recreateBranch: vi.fn(() => okAsync(undefined)),
    prepareWorktree: vi.fn(async (params) => {
      const path = params.worktreePath ?? `/wt/project/${params.branchName.replace('/', '-')}`;
      await params.onCreated?.(path);
      return ok(path);
    }),
    updateThread: vi.fn(async () => {}),
    emitUpdated: vi.fn(),
    emitSetupComplete: vi.fn(),
    recordHead: vi.fn(async () => {}),
    isAgentRunning: vi.fn(() => false),
    branchExists: vi.fn(async () => false),
  };
});

describe('inspect', () => {
  test('answers the decided state with the thread fields', async () => {
    setFacts({ localBranchExists: true });
    const state = (await createWorktreeRecovery(deps).inspect(THREAD.id))._unsafeUnwrap();
    expect(state).toMatchObject({
      state: 'restorable',
      worktreePath: THREAD.worktreePath,
      branch: THREAD.branch,
    });
    expect(deps.prepareWorktree).not.toHaveBeenCalled();
  });

  test('a local thread is not a worktree thread', async () => {
    deps.getThread = vi.fn(async () => ({ ...THREAD, mode: 'local' }));
    const result = await createWorktreeRecovery(deps).inspect(THREAD.id);
    expect(result._unsafeUnwrapErr().statusCode).toBe(400);
  });
});

describe('restore', () => {
  test('recreates the worktree at the same path on its branch, row unchanged', async () => {
    setFacts({ localBranchExists: true }, { localBranchExists: true }, { checkoutExists: true });
    const state = (await createWorktreeRecovery(deps).restore(THREAD.id))._unsafeUnwrap();
    expect(deps.prepareWorktree).toHaveBeenCalledWith(
      expect.objectContaining({
        branchName: THREAD.branch,
        worktreePath: THREAD.worktreePath,
        reuseExistingBranch: true,
        flow: 'restore',
      }),
    );
    expect(deps.recreateBranch).not.toHaveBeenCalled();
    expect(deps.updateThread).not.toHaveBeenCalled();
    expect(state.state).toBe('present');
  });

  test('a branch only on origin is created locally first', async () => {
    setFacts({ remoteBranchExists: true }, { remoteBranchExists: true }, { checkoutExists: true });
    await createWorktreeRecovery(deps).restore(THREAD.id);
    expect(deps.recreateBranch).toHaveBeenCalledWith('/repo/project', THREAD.branch, null);
  });

  test('recover recreates the branch at the recorded commit', async () => {
    const lost = { headCommit: 'abc123', commitExists: true };
    setFacts(lost, lost, { checkoutExists: true });
    await createWorktreeRecovery(deps).restore(THREAD.id);
    expect(deps.recreateBranch).toHaveBeenCalledWith('/repo/project', THREAD.branch, 'abc123');
    expect(deps.prepareWorktree).toHaveBeenCalledWith(
      expect.objectContaining({ worktreePath: THREAD.worktreePath }),
    );
  });

  test('refused when the branch is gone and the work is integrated', async () => {
    setFacts({ headCommit: 'abc', commitExists: true, inBase: true });
    const result = await createWorktreeRecovery(deps).restore(THREAD.id);
    expect(result._unsafeUnwrapErr().statusCode).toBe(409);
    expect(deps.prepareWorktree).not.toHaveBeenCalled();
  });

  test('refused when the lost commit cannot be recovered', async () => {
    setFacts({ headCommit: 'abc', commitExists: false });
    const result = await createWorktreeRecovery(deps).restore(THREAD.id);
    expect(result._unsafeUnwrapErr().statusCode).toBe(409);
  });

  test('refused while the agent runs', async () => {
    setFacts({ localBranchExists: true });
    deps.isAgentRunning = vi.fn(() => true);
    const result = await createWorktreeRecovery(deps).restore(THREAD.id);
    expect(result._unsafeUnwrapErr().statusCode).toBe(409);
  });
});

describe('a thread whose path funny cleared with its worktree', () => {
  const cleaned: RecoveryThread = {
    ...THREAD,
    worktreePath: null,
    runtime: 'local',
    status: 'completed',
  };

  beforeEach(() => {
    deps.getThread = vi.fn(async () => cleaned);
  });

  test('inspect answers its state', async () => {
    setFacts({ localBranchExists: true });
    const state = (await createWorktreeRecovery(deps).inspect(THREAD.id))._unsafeUnwrap();
    expect(state).toMatchObject({ state: 'restorable', worktreePath: null });
  });

  test('restore picks a path, records it and rebuilds the context', async () => {
    const kept = { localBranchExists: true };
    setFacts(kept, kept, { checkoutExists: true });
    const state = (await createWorktreeRecovery(deps).restore(THREAD.id))._unsafeUnwrap();
    const worktreePath = '/wt/project/project-feat-x';
    expect(deps.updateThread).toHaveBeenCalledWith(THREAD.id, {
      branch: THREAD.branch,
      worktreePath,
      sessionId: null,
      contextRecoveryReason: 'worktree-convert',
    });
    expect(state).toMatchObject({ state: 'present', worktreePath });
  });

  test('recover without a branch name puts the commit on a new branch', async () => {
    deps.getThread = vi.fn(async () => ({ ...cleaned, branch: null }));
    const lost = { headCommit: 'abc123', commitExists: true };
    setFacts(lost, lost, { checkoutExists: true });
    const state = (await createWorktreeRecovery(deps).restore(THREAD.id))._unsafeUnwrap();
    const branch = 'project/fix-the-bug-thread';
    expect(deps.recreateBranch).toHaveBeenCalledWith('/repo/project', branch, 'abc123');
    expect(state).toMatchObject({ state: 'present', branch });
  });

  test('continue works without a path or a branch', async () => {
    deps.getThread = vi.fn(async () => ({ ...cleaned, branch: null }));
    setFacts({}, { checkoutExists: true });
    const result = await createWorktreeRecovery(deps).continueInNewWorktree(THREAD.id);
    expect(result._unsafeUnwrap().state).toBe('present');
  });

  test('a thread whose worktree is still being created has nothing to recover', async () => {
    deps.getThread = vi.fn(async () => ({ ...cleaned, status: 'setting_up' }));
    const result = await createWorktreeRecovery(deps).continueInNewWorktree(THREAD.id);
    expect(result._unsafeUnwrapErr().statusCode).toBe(400);
    expect(deps.prepareWorktree).not.toHaveBeenCalled();
  });
});

describe('continueInNewWorktree', () => {
  test('creates a free branch from the base and points the thread at it', async () => {
    setFacts({ headCommit: 'abc', commitExists: true, inBase: true }, { checkoutExists: true });
    deps.branchExists = vi.fn(async (_repo, name: string) => !name.endsWith('-2'));
    const state = (
      await createWorktreeRecovery(deps).continueInNewWorktree(THREAD.id)
    )._unsafeUnwrap();
    const branch = 'project/fix-the-bug-thread-2';
    expect(deps.prepareWorktree).toHaveBeenCalledWith(
      expect.objectContaining({ branchName: branch, baseBranch: 'main', flow: 'convert' }),
    );
    expect(deps.updateThread).toHaveBeenCalledWith(THREAD.id, {
      branch,
      worktreePath: '/wt/project/project-fix-the-bug-thread-2',
      sessionId: null,
      contextRecoveryReason: 'worktree-convert',
    });
    expect(state.state).toBe('present');
  });

  test('refused while the branch still exists', async () => {
    setFacts({ localBranchExists: true });
    const result = await createWorktreeRecovery(deps).continueInNewWorktree(THREAD.id);
    expect(result._unsafeUnwrapErr().statusCode).toBe(409);
  });
});
