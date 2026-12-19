import { describe, test, expect, beforeEach, vi, mock } from 'bun:test';

import { errAsync, okAsync } from 'neverthrow';

const mocks = (() => ({
  getThread: vi.fn(),
  moveThreadToWorktree: vi.fn(),
  sendMessage: vi.fn(),
  isAgentRunning: vi.fn(() => true),
}))();

mock.module('../../services/thread-manager.js', () => ({ getThread: mocks.getThread }));
mock.module('../../services/thread-service/update.js', () => ({
  moveThreadToWorktree: mocks.moveThreadToWorktree,
}));
mock.module('../../services/thread-service/messaging.js', () => ({
  sendMessage: mocks.sendMessage,
}));
mock.module('../../services/agent-runner-control.js', () => ({
  isAgentRunning: mocks.isAgentRunning,
  isAgentStarting: () => false,
}));
mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { worktreeToolDefinition } from '../../services/agent-worktree-tool.js';

const THREAD = 'thread-1';
const USER = 'user-1';

async function run(args: Record<string, unknown> = {}) {
  const result = await worktreeToolDefinition({ threadId: THREAD, userId: USER }).run(
    args,
    undefined,
  );
  const text = result.content.map((c) => (c.type === 'text' ? c.text : '')).join('');
  return { isError: result.isError, text };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isAgentRunning.mockReturnValue(true);
  mocks.getThread.mockResolvedValue({ id: THREAD, projectId: 'p-1', mode: 'local' });
  mocks.moveThreadToWorktree.mockReturnValue(
    okAsync({
      branch: 'app/my-task-thread',
      baseBranch: 'main',
      worktreePath: '/wt/my-task',
      reused: false,
      steps: [{ label: 'Creating worktree', status: 'completed' }],
      setup: Promise.resolve([{ label: 'Creating worktree', status: 'completed' }]),
      carried: ['src/a.ts', 'src/new.ts'],
      left: [{ path: 'src/staged.ts', reason: 'it has staged changes' }],
    }),
  );
  mocks.sendMessage.mockReturnValue(okAsync({ ok: true, queued: true }));
});

describe('funny_move_to_worktree', () => {
  test('moves the calling thread (from the grant) and queues the resume in the worktree', async () => {
    const res = await run({ baseBranch: 'main', next: 'Run the tests.' });
    await Bun.sleep(0);

    expect(res.isError).toBeUndefined();
    expect(mocks.moveThreadToWorktree).toHaveBeenCalledWith(THREAD, USER, 'main');
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    const sent = mocks.sendMessage.mock.calls[0][0];
    expect(sent).toMatchObject({ threadId: THREAD, userId: USER, forceQueue: true });
    expect(sent.content).toContain('/wt/my-task');
    expect(sent.content).toContain('app/my-task-thread');
    expect(sent.content).toContain('Run the tests.');
    expect(sent.content).toContain('src/a.ts, src/new.ts are in the worktree');
    expect(res.text).toContain('End your turn');
    expect(res.text).not.toContain('stayed there');
    expect(res.text).toContain('to the worktree');
    expect(res.text).toContain('src/a.ts, src/new.ts');
    expect(res.text).toContain('NOT in the worktree: src/staged.ts (it has staged changes)');
    expect(res.text).toContain('through Bash');
    // The thread's tool card reads these lines.
    expect(res.text).toContain('\nbranch: app/my-task-thread\nworktree: /wt/my-task');
    expect(res.text).toContain('\nstep: completed Creating worktree');
    expect(res.text).toContain(
      '\ncarried: src/a.ts\ncarried: src/new.ts\nleft: src/staged.ts\tit has staged changes',
    );
  });

  test('returns before the setup ends, and resumes the agent only once it has', async () => {
    let endSetup: (steps: unknown[]) => void = () => {};
    mocks.moveThreadToWorktree.mockReturnValue(
      okAsync({
        branch: 'app/my-task-thread',
        baseBranch: 'main',
        worktreePath: '/wt/my-task',
        reused: false,
        steps: [{ label: 'Creating worktree', status: 'completed' }],
        setup: new Promise((resolve) => (endSetup = resolve)),
        carried: [],
        left: [],
      }),
    );

    const res = await run();

    expect(res.text).toContain('in the background');
    expect(mocks.sendMessage).not.toHaveBeenCalled();

    endSetup([
      { label: 'Creating worktree', status: 'completed' },
      { label: 'bun install', status: 'failed' },
    ]);
    await Bun.sleep(0);

    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    expect(mocks.sendMessage.mock.calls[0][0].content).toContain('bun install failed');
  });

  test('says when it reuses the worktree a cut-off move left', async () => {
    mocks.moveThreadToWorktree.mockReturnValue(
      okAsync({
        branch: 'app/my-task-thread',
        baseBranch: 'main',
        worktreePath: '/wt/my-task',
        reused: true,
        steps: [{ label: 'Reusing worktree /wt/my-task', status: 'completed' }],
        setup: Promise.resolve([]),
        carried: [],
        left: [],
      }),
    );

    const res = await run();

    expect(res.text).toContain('Reused the worktree /wt/my-task');
  });

  test('a failed move queues nothing and reports the error', async () => {
    mocks.moveThreadToWorktree.mockReturnValue(
      errAsync({ message: 'Thread is already in worktree mode', statusCode: 400 }),
    );

    const res = await run();

    expect(res.isError).toBe(true);
    expect(res.text).toContain('already in worktree mode');
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  test('refuses a sandbox thread without touching it', async () => {
    mocks.getThread.mockResolvedValue({ id: THREAD, projectId: 'p-1', runtime: 'sandbox' });

    const res = await run();

    expect(res.isError).toBe(true);
    expect(mocks.moveThreadToWorktree).not.toHaveBeenCalled();
  });

  test('says so when no edited file had changes to move', async () => {
    mocks.moveThreadToWorktree.mockReturnValue(
      okAsync({
        branch: 'b',
        worktreePath: '/wt/b',
        reused: false,
        steps: [],
        setup: Promise.resolve([]),
        carried: [],
        left: [],
      }),
    );

    const res = await run({});
    await Bun.sleep(0);

    expect(res.text).toContain('No uncommitted changes of files you edited had to move.');
    expect(mocks.sendMessage.mock.calls[0][0].content).not.toContain('are in the worktree');
  });

  test('rejects a base branch that git would read as an option', () => {
    const schema = worktreeToolDefinition({ threadId: THREAD, userId: USER }).schema.baseBranch;
    expect(schema.safeParse('--upload-pack=x').success).toBe(false);
    expect(schema.safeParse('main').success).toBe(true);
  });
});
