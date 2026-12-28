import { describe, test, expect, vi, beforeEach, mock } from 'bun:test';
import { join, sep } from 'node:path';

import { mocked, waitFor } from '@funny/test-kit';

import { unmockedExport } from '../helpers/unmocked-export.js';

const mocks = (() => ({
  // Never resolves: nothing on a create or a send may wait for the title.
  generateThreadTitle: vi.fn((_request: unknown) => new Promise<void>(() => {})),
  releaseStagedUploads: vi.fn(),
  tm: {
    createThread: vi.fn(async (_row: { toolPolicy?: string }) => undefined),
    getThread: vi.fn(async (id: string): Promise<{ id: string } | undefined> => ({ id })),
    insertMessage: vi.fn(async () => 'msg-1'),
    insertToolCall: vi.fn(async () => 'tc-shell'),
    updateToolCallOutput: vi.fn(async () => undefined),
    updateThread: vi.fn(async () => undefined),
  },
  threadEvents: { saveThreadEvent: vi.fn(async () => {}) },
  projects: {
    getProject: vi.fn(),
    resolveProjectPath: vi.fn(),
  },
  profile: {
    getGithubToken: vi.fn(async () => 'gh-token'),
    // The owner's stored per-tool permissions: none saved, so every standard tool is allowed.
    getProfile: vi.fn(
      async (_userId: string): Promise<{ toolPermissions: Record<string, string> | null } | null> =>
        null,
    ),
  },
  threadEventBus: {
    emit: vi.fn(),
  },
  startAgent: vi.fn((..._args: unknown[]) => okAsync<void, DomainError>(undefined)),
  getCurrentBranch: vi.fn(),
  defaultBranchHead: vi.fn(),
  createWorktree: vi.fn(),
  removeWorktree: vi.fn(),
  removeBranch: vi.fn(),
  cleanupWorkspace: vi.fn(),
  recordCheckoutSwitch: vi.fn(async (_change: unknown) => undefined),
  setupWorktree: vi.fn(),
  git: vi.fn(),
  findWorktreeForBranch: vi.fn(),
  isRegisteredWorktreePath: vi.fn(),
  launchContainer: vi.fn(),
  safeFetchUserUrl: vi.fn(),
  listPermissionRules: vi.fn(async (): Promise<any[]> => []),
  adoptStagedUploads: vi.fn(),
  copyThreadUploads: vi.fn(),
  mkdir: vi.fn(async () => undefined),
  stat: vi.fn(async (path: string) => ({ isDirectory: () => !/\.[a-z]+$/.test(path) })),
  executeShellEscape: vi.fn(async (command: string) => ({
    command,
    stdout: 'hello',
    stderr: '',
    exitCode: 0,
    signal: null,
    timedOut: false,
    outputTruncated: false,
  })),
}))();

// Switching the user's checkout is recorded (track-funny-actions).
mock.module('../../services/checkout-activity.js', () => ({
  recordCheckoutSwitch: mocks.recordCheckoutSwitch,
}));

// A rollback goes through the workspace module (track-funny-actions).
mock.module('../../services/workspace-cleanup.js', () => ({
  cleanupWorkspace: mocks.cleanupWorkspace,
  createWorkspaceCleanup: unmockedExport,
  pruneOrphans: unmockedExport,
  removeScratchWorkspace: unmockedExport,
}));
mock.module('../../services/ws-broker.js', () => ({
  wsBroker: { emit: vi.fn(), emitToUser: vi.fn() },
}));

mock.module('nanoid', () => ({ nanoid: () => 'fixed-thread-id' }));

mock.module('../../services/thread-title-generator.js', () => ({
  generateThreadTitle: mocks.generateThreadTitle,
}));

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

mock.module('../../services/thread-manager.js', () => mocks.tm);

mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({
    projects: mocks.projects,
    profile: mocks.profile,
    threadEvents: mocks.threadEvents,
  }),
}));

mock.module('../../services/thread-event-bus.js', () => ({
  threadEventBus: mocks.threadEventBus,
}));

mock.module('../../services/agent-runner-control.js', () => ({
  startAgent: mocks.startAgent,
}));

mock.module('../../services/permission-rules-client.js', () => ({
  listPermissionRules: mocks.listPermissionRules,
}));

mock.module('../../services/podman-service.js', () => ({
  launchContainer: mocks.launchContainer,
}));

mock.module('../../lib/ssrf-guard.js', () => ({
  safeFetchUserUrl: mocks.safeFetchUserUrl,
}));

mock.module('../../utils/file-mentions.js', () => ({
  augmentPromptWithFiles: vi.fn(async (content: string) => content),
  augmentPromptWithSymbols: vi.fn(async (content: string) => content),
  stripInlineReferencedContent: vi.fn((content: string) => content),
}));

mock.module('../../services/thread-service/staged-uploads.js', () => ({
  releaseStagedUploads: mocks.releaseStagedUploads,
  adoptStagedUploads: mocks.adoptStagedUploads,
  copyThreadUploads: mocks.copyThreadUploads,
}));

mock.module('fs/promises', () => ({ mkdir: mocks.mkdir, stat: mocks.stat }));

const actualShellEscape = { ...(await import('../../services/thread-service/shell-escape.js')) };
mock.module('../../services/thread-service/shell-escape.js', () => {
  const actual = actualShellEscape;
  return {
    ...actual,
    executeShellEscape: mocks.executeShellEscape,
  };
});

mock.module('../../services/default-branch-head.js', () => ({
  defaultBranchHead: mocks.defaultBranchHead,
}));
mock.module('../../services/git-service.js', () => ({ resolveIdentity: async () => undefined }));

mock.module('@funny/core/git', () => ({
  getDefaultBranch: () => okAsync('main'),
  getCurrentBranch: mocks.getCurrentBranch,
  createWorktree: mocks.createWorktree,
  removeWorktree: mocks.removeWorktree,
  removeBranch: mocks.removeBranch,
  configuredWorktreeRoot: () => null,
  git: mocks.git,
  findWorktreeForBranch: mocks.findWorktreeForBranch,
  isRegisteredWorktreePath: mocks.isRegisteredWorktreePath,
  isContainedPath: (base: string, full: string) => full.startsWith(join(base) + sep),
}));

mock.module('@funny/core/ports', () => ({
  portVariables: () => ({}),
  readWorktreePorts: () => [],
  worktreePortEnv: () => ({}),
  setupWorktree: mocks.setupWorktree,
  worktreeSparseExclude: () => ({ patterns: [], ignored: [] }),
}));

import { internal, type DomainError } from '@funny/shared/errors';
import { DEFAULT_MODEL } from '@funny/shared/models';
import { ok, err, okAsync, errAsync, ResultAsync } from 'neverthrow';

// Released on success; the create/send flows await it.
mocks.releaseStagedUploads.mockImplementation(() => okAsync(undefined));

import { log } from '../../lib/logger.js';
import { createIdleThread, createAndStartThread } from '../../services/thread-service/create.js';
import { wsBroker } from '../../services/ws-broker.js';

const baseProject = {
  id: 'p-1',
  userId: 'u-1',
  name: 'My App',
  path: '/projects/my-app',
  defaultProvider: 'claude',
  defaultModel: 'sonnet',
  defaultPermissionMode: 'autoEdit',
};

describe('createIdleThread', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projects.getProject.mockResolvedValue(baseProject);
    mocks.projects.resolveProjectPath.mockResolvedValue(ok('/projects/my-app'));
    mocks.getCurrentBranch.mockResolvedValue(ok('main'));
    mocks.findWorktreeForBranch.mockResolvedValue(ok(null));
    mocks.isRegisteredWorktreePath.mockResolvedValue(ok(true));
  });

  test('returns 404 when project is missing', async () => {
    mocks.projects.getProject.mockResolvedValue(null);

    const result = await createIdleThread({
      projectId: 'missing',
      userId: 'u-1',
      title: 'Draft',
      mode: 'local',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.statusCode).toBe(404);
      expect(result.error.message).toBe('Project not found');
    }
    expect(mocks.tm.createThread).not.toHaveBeenCalled();
  });

  test('returns 400 when project path cannot be resolved', async () => {
    mocks.projects.resolveProjectPath.mockResolvedValue(err(new Error('no local path')));

    const result = await createIdleThread({
      projectId: 'p-1',
      userId: 'u-1',
      title: 'Draft',
      mode: 'local',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.statusCode).toBe(400);
    }
  });

  test('creates a local idle thread and emits thread:created', async () => {
    const result = await createIdleThread({
      projectId: 'p-1',
      userId: 'u-1',
      title: 'Backlog item',
      mode: 'local',
      stage: 'planning',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'fixed-thread-id',
        projectId: 'p-1',
        userId: 'u-1',
        title: 'Backlog item',
        mode: 'local',
        status: 'idle',
        stage: 'planning',
        branch: 'main',
        baseBranch: 'main',
      }),
    );
    expect(mocks.threadEventBus.emit).toHaveBeenCalledWith(
      'thread:created',
      expect.objectContaining({
        threadId: 'fixed-thread-id',
        projectId: 'p-1',
        userId: 'u-1',
        status: 'idle',
      }),
    );
  });

  test('persists initial prompt as a user message when provided', async () => {
    const result = await createIdleThread({
      projectId: 'p-1',
      userId: 'u-1',
      title: 'With prompt',
      mode: 'local',
      prompt: 'Implement feature X',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: 'fixed-thread-id',
        role: 'user',
        content: 'Implement feature X',
      }),
    );
  });

  test('keeps @-mentions and staged uploads as a path-only manifest in the prompt', async () => {
    mocks.adoptStagedUploads.mockReturnValue(
      okAsync([{ path: '.funny/uploads/fixed-thread-id/spec.pdf' }]),
    );

    const result = await createIdleThread({
      projectId: 'p-1',
      userId: 'u-1',
      title: 'Backlog',
      mode: 'local',
      prompt: 'Review these',
      fileReferences: [{ path: 'src/a.ts' }, { path: 'docs' }, { path: '../outside.ts' }],
      stagedUploads: ['0b6f4a8e-3c2d-4e5f-9a1b-2c3d4e5f6a7b'],
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.adoptStagedUploads).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: '/projects/my-app', threadId: 'fixed-thread-id' }),
    );
    const manifest =
      '<referenced-files>\n' +
      '<file path="src/a.ts" />\n' +
      '<folder path="docs"></folder>\n' +
      '<file path="../outside.ts" />\n' +
      '<file path=".funny/uploads/fixed-thread-id/spec.pdf" />\n' +
      '</referenced-files>\n\nReview these';
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({ initialPrompt: manifest }),
    );
    expect(mocks.tm.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({ content: manifest }),
    );
    // Only the containment-checked paths are stat'ed for the chip type.
    expect(mocks.stat).not.toHaveBeenCalledWith(join('/projects', 'outside.ts'));
    expect(mocks.stat).toHaveBeenCalledWith(join('/projects/my-app', 'docs'));
  });

  test('uses a client-chosen id, branch suffix included', async () => {
    const result = await createIdleThread({
      id: 'V1StGXR8_Z5jdHi6B-myT',
      projectId: 'p-1',
      userId: 'u-1',
      title: 'Feature Branch',
      mode: 'worktree',
      baseBranch: 'develop',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'V1StGXR8_Z5jdHi6B-myT',
        branch: 'my-app/feature-branch-V1StGX',
      }),
    );
  });

  test('uses worktree branch naming in worktree mode', async () => {
    const result = await createIdleThread({
      projectId: 'p-1',
      userId: 'u-1',
      title: 'Feature Branch',
      mode: 'worktree',
      baseBranch: 'develop',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'worktree',
        branch: 'my-app/feature-branch-fixed-',
        baseBranch: 'develop',
      }),
    );
    expect(mocks.getCurrentBranch).not.toHaveBeenCalled();
  });
});

describe('createAndStartThread', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projects.getProject.mockResolvedValue(baseProject);
    mocks.projects.resolveProjectPath.mockResolvedValue(ok('/projects/my-app'));
    mocks.getCurrentBranch.mockResolvedValue(ok('main'));
  });

  test('requires projectId for non-scratch threads', async () => {
    const result = await createAndStartThread({
      projectId: null,
      userId: 'u-1',
      mode: 'local',
      prompt: 'Go',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.statusCode).toBe(400);
      expect(result.error.message).toContain('projectId is required');
    }
  });

  test("a thread an agent starts is never in a looser mode than its parent's", async () => {
    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'local',
      prompt: 'Go',
      parentPermissionMode: 'confirmEdit',
    });
    expect(result.isOk()).toBe(true);
    // The project's own default is autoEdit.
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({ permissionMode: 'confirmEdit' }),
    );
  });

  test('generates the title in the background, and answers without waiting for it', async () => {
    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'local',
      prompt: 'Fix the bug',
    });

    expect(result.isOk() && result.value.title).toBe('Fix the bug');
    expect(mocks.startAgent).toHaveBeenCalledTimes(1);
    expect(mocks.generateThreadTitle).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: 'fixed-thread-id',
        userId: 'u-1',
        title: 'Fix the bug',
        prompt: 'Fix the bug',
      }),
    );
  });

  test('creates a pending local thread and starts the agent', async () => {
    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'local',
      prompt: 'Fix the bug',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'fixed-thread-id',
        projectId: 'p-1',
        status: 'pending',
        mode: 'local',
        branch: 'main',
      }),
    );
    expect(mocks.threadEventBus.emit).toHaveBeenCalledWith(
      'thread:created',
      expect.objectContaining({
        threadId: 'fixed-thread-id',
        cwd: '/projects/my-app',
        status: 'pending',
      }),
    );
    expect(mocks.startAgent).toHaveBeenCalledWith(
      'fixed-thread-id',
      'Fix the bug',
      '/projects/my-app',
      'sonnet',
      'autoEdit',
      undefined,
      undefined,
      undefined,
      'claude',
      undefined,
      true, // skipMessageInsert: stored before the create answered
      undefined,
    );
  });

  test.each([
    {
      name: 'no model: the project provider and model',
      want: ['gpt-5.6-sol', 'codex'],
    },
    {
      name: 'a model without provider: a Claude model',
      model: 'opus-5.5',
      want: ['opus-5.5', 'claude'],
    },
    {
      name: "another provider without model: that provider's default model",
      provider: 'claude',
      want: [DEFAULT_MODEL, 'claude'],
    },
  ])('resolves run defaults with $name', async ({ model, provider, want }) => {
    mocks.projects.getProject.mockResolvedValue({
      ...baseProject,
      defaultProvider: 'codex',
      defaultModel: 'gpt-5.6-sol',
    });
    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'local',
      prompt: 'Go',
      model,
      provider,
    });
    expect(result.isOk()).toBe(true);
    const args = mocks.startAgent.mock.lastCall;
    expect([args?.[3], args?.[8]]).toEqual([...want]);
  });

  test.each([
    { name: 'project', projectId: 'p-1', isScratch: false },
    { name: 'scratch', projectId: null, isScratch: true },
  ])('never logs the prompt text for a $name thread (#182)', async ({ projectId, isScratch }) => {
    // A client-inlined `<referenced-files>` block sits at the front of the
    // prompt, so even a short preview would carry file contents.
    const prompt = '<referenced-files>\n<file path="secret.env">\nAPI_KEY=SECRET-VALUE\n';

    const result = await createAndStartThread({
      projectId,
      userId: 'u-1',
      mode: 'local',
      prompt,
      isScratch,
    });

    expect(result.isOk()).toBe(true);
    const metas = mocked(log.info).mock.calls.map((call) => JSON.stringify(call));
    expect(metas.length).toBeGreaterThan(0);
    for (const meta of metas) expect(meta).not.toContain('SECRET-VALUE');
  });

  test('stores a read-only thread as read-only, and others as not', async () => {
    await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'local',
      prompt: 'Review it',
      readOnly: true,
    });
    expect(mocks.tm.createThread).toHaveBeenCalledWith(expect.objectContaining({ readOnly: 1 }));
    await createAndStartThread({ projectId: 'p-1', userId: 'u-1', mode: 'local', prompt: 'Fix' });
    expect(mocks.tm.createThread).toHaveBeenLastCalledWith(
      expect.objectContaining({ readOnly: 0 }),
    );
  });

  test.each(['agent-spawn', 'automation', 'factory', 'api'])(
    'a prompt that starts with ! from %s goes to the agent, never to a shell',
    async (source) => {
      const result = await createAndStartThread({
        projectId: 'p-1',
        userId: 'u-1',
        mode: 'local',
        prompt: '!printf "hello"',
        source,
      });
      expect(result.isOk()).toBe(true);
      expect(mocks.executeShellEscape).not.toHaveBeenCalled();
      expect(mocks.tm.insertToolCall).not.toHaveBeenCalled();
      expect(mocks.startAgent).toHaveBeenCalledTimes(1);
    },
  );

  test('executes initial ! commands locally without starting the agent', async () => {
    mocks.tm.insertMessage
      .mockResolvedValueOnce('msg-user-shell')
      .mockResolvedValueOnce('msg-assistant-shell');

    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'local',
      prompt: '!printf "hello"',
    });

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.status).toBe('completed');
    }
    expect(mocks.startAgent).not.toHaveBeenCalled();
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'fixed-thread-id',
        projectId: 'p-1',
        status: 'completed',
        mode: 'local',
        branch: 'main',
      }),
    );
    expect(mocks.tm.insertMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        threadId: 'fixed-thread-id',
        role: 'user',
        content: '!printf "hello"',
      }),
    );
    expect(mocks.tm.insertMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        threadId: 'fixed-thread-id',
        role: 'assistant',
        content: '',
      }),
    );
    expect(mocks.tm.insertToolCall).toHaveBeenCalledWith({
      messageId: 'msg-assistant-shell',
      name: 'Bash',
      input: JSON.stringify({ command: 'printf "hello"' }),
      author: 'shell',
    });
    expect(mocks.tm.updateToolCallOutput).toHaveBeenCalledWith(
      'tc-shell',
      expect.stringContaining('hello'),
    );
    expect(mocks.threadEventBus.emit).toHaveBeenCalledWith(
      'thread:created',
      expect.objectContaining({
        threadId: 'fixed-thread-id',
        cwd: '/projects/my-app',
        status: 'completed',
      }),
    );
    expect(wsBroker.emitToUser).toHaveBeenCalledWith(
      'u-1',
      expect.objectContaining({
        type: 'agent:tool_output',
        threadId: 'fixed-thread-id',
        data: expect.objectContaining({
          toolCallId: 'tc-shell',
          output: expect.stringContaining('hello'),
        }),
      }),
    );
  });

  test('rejects initial bare ! shell escapes', async () => {
    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'local',
      prompt: '!',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(400);
    expect(mocks.tm.createThread).not.toHaveBeenCalled();
    expect(mocks.startAgent).not.toHaveBeenCalled();
  });

  test('creates the thread under a client-chosen id', async () => {
    const result = await createAndStartThread({
      id: 'V1StGXR8_Z5jdHi6B-myT',
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'local',
      prompt: 'Fix the bug',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'V1StGXR8_Z5jdHi6B-myT' }),
    );
    expect(mocks.startAgent.mock.calls[0]?.[0]).toBe('V1StGXR8_Z5jdHi6B-myT');
  });

  test('creates a scratch thread under a client-chosen id', async () => {
    const result = await createAndStartThread({
      id: 'V1StGXR8_Z5jdHi6B-myT',
      projectId: null,
      userId: 'u-1',
      mode: 'local',
      prompt: 'Try a regex',
      isScratch: true,
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'V1StGXR8_Z5jdHi6B-myT', isScratch: 1 }),
    );
  });

  test('answers a scratch thread before its agent has started', async () => {
    mocks.startAgent.mockReturnValueOnce(new ResultAsync(new Promise(() => {})));

    const result = await createAndStartThread({
      projectId: null,
      userId: 'u-1',
      mode: 'local',
      prompt: 'Sketch',
      isScratch: true,
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'user', content: 'Sketch' }),
    );
  });

  test('creates scratch thread without project lookup and skips duplicate message insert', async () => {
    const result = await createAndStartThread({
      projectId: null,
      userId: 'u-1',
      mode: 'local',
      prompt: 'Try a regex',
      isScratch: true,
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.projects.getProject).not.toHaveBeenCalled();
    expect(mocks.projects.resolveProjectPath).not.toHaveBeenCalled();
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'fixed-thread-id',
        projectId: null,
        isScratch: 1,
        mode: 'local',
        status: 'pending',
      }),
    );
    expect(mocks.tm.insertMessage).toHaveBeenCalledTimes(1);
    expect(mocks.startAgent).toHaveBeenCalledWith(
      'fixed-thread-id',
      'Try a regex',
      '',
      'opus-4.8',
      'autoEdit',
      undefined,
      undefined,
      undefined,
      'claude',
      undefined,
      true,
      undefined,
    );
  });

  test('answers before the agent has started, with the message stored', async () => {
    // A start that outlasts the server's 30 s tunnel (a rewind checkpoint on a
    // slow disk) made an existing, running thread look like a failed create.
    mocks.startAgent.mockReturnValueOnce(new ResultAsync(new Promise(() => {})));

    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'local',
      prompt: 'Fix the bug',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: 'fixed-thread-id',
        role: 'user',
        content: 'Fix the bug',
      }),
    );
    expect(mocks.startAgent.mock.lastCall?.[10]).toBe(true);
  });

  test('a failed start leaves the create answered; a start that throws fails the thread', async () => {
    mocks.startAgent.mockImplementationOnce(() => {
      throw new Error('spawn exploded');
    });

    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'local',
      prompt: 'Go',
    });

    expect(result.isOk()).toBe(true);
    await waitFor(() =>
      expect(mocks.tm.updateThread).toHaveBeenCalledWith('fixed-thread-id', { status: 'failed' }),
    );
  });

  describe('staged uploads', () => {
    const stagedId = '0b6f4a8e-3c2d-4e5f-9a1b-2c3d4e5f6a7b';

    test('adopts staged files into the local cwd before creating the thread', async () => {
      mocks.adoptStagedUploads.mockReturnValue(
        okAsync([{ path: '.funny/uploads/fixed-thread-id/spec.pdf' }]),
      );
      const { augmentPromptWithFiles } = await import('../../utils/file-mentions.js');

      const result = await createAndStartThread({
        projectId: 'p-1',
        userId: 'u-1',
        mode: 'local',
        prompt: 'Read it',
        fileReferences: [{ path: 'src/a.ts' }],
        stagedUploads: [stagedId],
      });

      expect(result.isOk()).toBe(true);
      expect(mocks.adoptStagedUploads).toHaveBeenCalledWith({
        userId: 'u-1',
        stagedIds: [stagedId],
        cwd: '/projects/my-app',
        threadId: 'fixed-thread-id',
      });
      expect(augmentPromptWithFiles).toHaveBeenCalledWith(
        'Read it',
        [{ path: 'src/a.ts' }, { path: '.funny/uploads/fixed-thread-id/spec.pdf' }],
        '/projects/my-app',
      );
      // Released only once the create succeeded.
      expect(mocks.releaseStagedUploads).toHaveBeenCalledWith('u-1', [stagedId]);
    });

    test('fails with 400 and creates nothing when a staged file expired', async () => {
      mocks.adoptStagedUploads.mockReturnValue(
        errAsync({ type: 'BAD_REQUEST', message: 'An attached file expired or was not found.' }),
      );

      const result = await createAndStartThread({
        projectId: 'p-1',
        userId: 'u-1',
        mode: 'local',
        prompt: 'Read it',
        stagedUploads: [stagedId],
      });

      expect(result.isErr()).toBe(true);
      if (result.isErr()) expect(result.error.statusCode).toBe(400);
      expect(mocks.tm.createThread).not.toHaveBeenCalled();
      expect(mocks.startAgent).not.toHaveBeenCalled();
      expect(mocks.releaseStagedUploads).not.toHaveBeenCalled();
    });

    test('adopts into the scratch directory and inlines references for scratch threads', async () => {
      mocks.adoptStagedUploads.mockReturnValue(
        okAsync([{ path: '.funny/uploads/fixed-thread-id/notes.pdf' }]),
      );

      const result = await createAndStartThread({
        projectId: null,
        userId: 'u-1',
        mode: 'local',
        prompt: 'Summarize',
        isScratch: true,
        stagedUploads: [stagedId],
      });

      expect(result.isOk()).toBe(true);
      const cwd: string = mocks.adoptStagedUploads.mock.calls[0][0].cwd;
      expect(cwd).toMatch(/[\\/]\.funny[\\/]scratch[\\/]u-1[\\/]fixed-thread-id$/);
      expect(mocks.mkdir).toHaveBeenCalledWith(cwd, { recursive: true });
    });

    test('copies adopted uploads into the new worktree before starting the agent', async () => {
      mocks.adoptStagedUploads.mockReturnValue(
        okAsync([{ path: '.funny/uploads/fixed-thread-id/spec.pdf' }]),
      );
      mocks.copyThreadUploads.mockReturnValue(okAsync(undefined));
      mocks.createWorktree.mockResolvedValue(ok('/projects/my-app/.worktrees/feature'));
      mocks.setupWorktree.mockResolvedValue(ok({ postCreateErrors: [] }));

      const result = await createAndStartThread({
        projectId: 'p-1',
        userId: 'u-1',
        mode: 'worktree',
        prompt: 'Read it',
        stagedUploads: [stagedId],
      });

      expect(result.isOk()).toBe(true);
      expect(mocks.adoptStagedUploads).toHaveBeenCalledWith(
        expect.objectContaining({ cwd: '/projects/my-app' }),
      );
      await waitFor(() => expect(mocks.startAgent).toHaveBeenCalled());
      expect(mocks.copyThreadUploads).toHaveBeenCalledWith(
        '/projects/my-app',
        '/projects/my-app/.worktrees/feature',
        'fixed-thread-id',
      );
    });
  });

  // The issue factory names the default branch and asks for the remote's copy,
  // so its pull request does not carry the checkout's branch or unpushed commits.
  test('a worktree thread with baseFromRemote starts from the remote base branch', async () => {
    mocks.createWorktree.mockResolvedValue(ok('/projects/my-app/.worktrees/feature'));
    mocks.setupWorktree.mockResolvedValue(ok({ postCreateErrors: [] }));

    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'worktree',
      prompt: 'Fix the issue',
      title: 'Factory run',
      baseBranch: 'master',
      baseFromRemote: true,
    });
    expect(result.isOk()).toBe(true);
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'worktree', baseBranch: 'master' }),
    );

    await new Promise((r) => setTimeout(r, 0));

    expect(mocks.createWorktree).toHaveBeenCalledWith(
      '/projects/my-app',
      expect.any(String),
      'master',
      expect.any(Function),
      {
        reuseExistingBranch: false,
        fromRemote: true,
        sparseExclude: { patterns: [], ignored: [] },
      },
    );
  });

  // #457, #483, #488: the run's branch was held by an earlier attempt's
  // worktree, the thread was put on a branch named from its title, and every
  // later factory step was refused on it.
  test('a required branch held by another worktree refuses the thread instead of renaming it', async () => {
    mocks.git.mockResolvedValue(ok('abc123'));
    mocks.findWorktreeForBranch.mockResolvedValue(ok('/projects/.worktrees/factory-issue-1-old'));

    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'worktree',
      branch: 'factory/issue-1',
      requireBranch: true,
      prompt: 'Build',
      title: 'Feature',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.statusCode).toBe(409);
      expect(result.error.message).toContain('/projects/.worktrees/factory-issue-1-old');
    }
    expect(mocks.tm.createThread).not.toHaveBeenCalled();
  });

  test('creates worktree thread in setting_up and kicks off background setup', async () => {
    mocks.createWorktree.mockResolvedValue(ok('/projects/my-app/.worktrees/feature'));
    mocks.setupWorktree.mockResolvedValue(ok({ postCreateErrors: [] }));

    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'worktree',
      prompt: 'Build the feature',
      title: 'New Feature',
    });

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.status).toBe('setting_up');
      expect(result.value.branch).toBe('my-app/new-feature-fixed-');
    }
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'worktree',
        status: 'setting_up',
        branch: 'my-app/new-feature-fixed-',
        // No explicit base: the worktree starts from the checkout's branch, and
        // it is recorded so git status can count the thread's commits.
        baseBranch: 'main',
      }),
    );
    expect(mocks.tm.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: 'fixed-thread-id',
        role: 'user',
        content: 'Build the feature',
      }),
    );
    expect(mocks.threadEventBus.emit).toHaveBeenCalledWith(
      'thread:created',
      expect.objectContaining({
        threadId: 'fixed-thread-id',
        status: 'setting_up',
      }),
    );

    // Let the fire-and-forget worktree task run.
    await new Promise((r) => setTimeout(r, 0));

    expect(mocks.createWorktree).toHaveBeenCalledWith(
      '/projects/my-app',
      'my-app/new-feature-fixed-',
      'main',
      expect.any(Function),
      // The checkout's branch is the default base: never taken from the remote.
      {
        reuseExistingBranch: false,
        fromRemote: false,
        sparseExclude: { patterns: [], ignored: [] },
      },
    );
    expect(mocks.setupWorktree).toHaveBeenCalledWith(
      '/projects/my-app',
      '/projects/my-app/.worktrees/feature',
      expect.any(Function),
      expect.objectContaining({ isCancelled: expect.any(Function) }),
    );
    expect(mocks.tm.updateThread).toHaveBeenCalledWith(
      'fixed-thread-id',
      expect.objectContaining({
        worktreePath: '/projects/my-app/.worktrees/feature',
        status: 'pending',
      }),
    );
    expect(mocks.startAgent).toHaveBeenCalled();
  });

  test('records no base branch for a worktree thread created from a detached HEAD', async () => {
    mocks.getCurrentBranch.mockResolvedValue(ok('HEAD'));
    mocks.createWorktree.mockResolvedValue(ok('/projects/my-app/.worktrees/feature'));
    mocks.setupWorktree.mockResolvedValue(ok({ postCreateErrors: [] }));

    await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'worktree',
      prompt: 'Build the feature',
      title: 'New Feature',
    });

    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'worktree', baseBranch: undefined }),
    );
  });

  test('marks worktree thread failed when background createWorktree fails', async () => {
    mocks.createWorktree.mockResolvedValue(err(new Error('disk full')));

    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'worktree',
      prompt: 'Build',
      title: 'Feature',
    });

    expect(result.isOk()).toBe(true);
    await new Promise((r) => setTimeout(r, 0));

    expect(mocks.tm.updateThread).toHaveBeenCalledWith('fixed-thread-id', { status: 'failed' });
    expect(mocks.startAgent).not.toHaveBeenCalled();
  });

  describe('thread deleted while its worktree is prepared', () => {
    beforeEach(() => {
      mocks.createWorktree.mockResolvedValue(ok('/projects/my-app/.worktrees/feature'));
      mocks.setupWorktree.mockResolvedValue(ok({ postCreateErrors: [] }));
      mocks.cleanupWorkspace.mockReset().mockReturnValue(okAsync({ effects: [] }));
      mocks.tm.getThread.mockResolvedValueOnce(undefined);
    });

    test('removes the worktree and branch and does not start the agent', async () => {
      const result = await createAndStartThread({
        projectId: 'p-1',
        userId: 'u-1',
        mode: 'worktree',
        prompt: 'Build',
        title: 'Feature',
      });
      expect(result.isOk()).toBe(true);

      await waitFor(() => expect(mocks.cleanupWorkspace).toHaveBeenCalled());
      expect(mocks.cleanupWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({
          projectPath: '/projects/my-app',
          worktreePath: '/projects/my-app/.worktrees/feature',
          branch: 'my-app/feature-fixed-',
          deleteBranch: true,
          reason: 'setup-undone',
        }),
      );
      expect(mocks.tm.updateThread).not.toHaveBeenCalled();
      expect(mocks.startAgent).not.toHaveBeenCalled();
    });

    test('keeps a reused branch, removing only the worktree', async () => {
      // The requested branch exists and no worktree has it checked out: reused.
      mocks.git.mockResolvedValue(ok('abc123'));
      mocks.findWorktreeForBranch.mockResolvedValue(ok(null));

      const result = await createAndStartThread({
        projectId: 'p-1',
        userId: 'u-1',
        mode: 'worktree',
        branch: 'factory/issue-1',
        prompt: 'Build',
        title: 'Feature',
      });
      expect(result.isOk()).toBe(true);

      await waitFor(() => expect(mocks.cleanupWorkspace).toHaveBeenCalled());
      expect(mocks.cleanupWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ deleteBranch: false, reason: 'setup-undone' }),
      );
      expect(mocks.startAgent).not.toHaveBeenCalled();
    });
  });

  test('continues worktree setup when postCreate commands report errors', async () => {
    mocks.createWorktree.mockResolvedValue(ok('/projects/my-app/.worktrees/feature'));
    mocks.setupWorktree.mockResolvedValue(ok({ postCreateErrors: ['npm install failed'] }));

    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'worktree',
      prompt: 'Build',
      title: 'Feature',
    });

    expect(result.isOk()).toBe(true);
    await new Promise((r) => setTimeout(r, 0));

    expect(mocks.tm.updateThread).toHaveBeenCalledWith(
      'fixed-thread-id',
      expect.objectContaining({ status: 'pending' }),
    );
    expect(mocks.startAgent).toHaveBeenCalled();
  });

  describe('required setup and held agent (worktree-setup-queue)', () => {
    const worktree = {
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'worktree' as const,
      title: 'Feature',
    };

    test('a failed required setup fails the thread, saying which command, and starts no agent', async () => {
      mocks.createWorktree.mockResolvedValue(ok('/projects/my-app/.worktrees/feature'));
      mocks.setupWorktree.mockResolvedValue(
        ok({ postCreateErrors: ['"bun install": timed out'], cancelled: false, attempts: 2 }),
      );

      await createAndStartThread({ ...worktree, prompt: 'Build', requireSetup: true });
      await waitFor(() =>
        expect(mocks.tm.updateThread).toHaveBeenCalledWith('fixed-thread-id', { status: 'failed' }),
      );
      expect(mocks.startAgent).not.toHaveBeenCalled();
      const data = (mocks.threadEvents.saveThreadEvent.mock.calls[0] as any[])[2];
      expect(data).toMatchObject({
        ok: false,
        worktreePath: '/projects/my-app/.worktrees/feature',
        error: 'Worktree setup failed: "bun install": timed out',
      });
    });

    test('a held thread waits idle with its worktree, no agent and no message', async () => {
      mocks.createWorktree.mockResolvedValue(ok('/projects/my-app/.worktrees/feature'));
      mocks.setupWorktree.mockResolvedValue(
        ok({ postCreateErrors: [], cancelled: false, attempts: 1 }),
      );

      await createAndStartThread({ ...worktree, prompt: 'Build it', holdAgent: true });
      await waitFor(() =>
        expect(mocks.tm.updateThread).toHaveBeenCalledWith('fixed-thread-id', {
          worktreePath: '/projects/my-app/.worktrees/feature',
          status: 'idle',
        }),
      );
      expect(mocks.startAgent).not.toHaveBeenCalled();
      expect(mocks.tm.insertMessage).not.toHaveBeenCalled();
      expect(mocks.tm.createThread).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'setting_up', initialPrompt: 'Build it' }),
      );
    });

    test('a held thread with a failed setup fails instead of waiting', async () => {
      mocks.createWorktree.mockResolvedValue(ok('/projects/my-app/.worktrees/feature'));
      mocks.setupWorktree.mockResolvedValue(
        ok({ postCreateErrors: ['"bun install": exit 1'], cancelled: false, attempts: 2 }),
      );

      await createAndStartThread({ ...worktree, prompt: 'Build', holdAgent: true });
      await waitFor(() =>
        expect(mocks.tm.updateThread).toHaveBeenCalledWith('fixed-thread-id', { status: 'failed' }),
      );
      expect(mocks.tm.updateThread).not.toHaveBeenCalledWith(
        'fixed-thread-id',
        expect.objectContaining({ status: 'idle' }),
      );
    });

    test('from the default branch: its commit as fetched now, the whole tree', async () => {
      mocks.defaultBranchHead.mockResolvedValue(ok({ branch: 'main', commit: 'c0ffee' }));
      mocks.createWorktree.mockResolvedValue(ok('/projects/my-app/.worktrees/feature'));
      mocks.setupWorktree.mockResolvedValue(
        ok({ postCreateErrors: [], cancelled: false, attempts: 1 }),
      );
      await createAndStartThread({ ...worktree, prompt: 'Look', fromDefaultBranch: true });
      await waitFor(() => expect(mocks.createWorktree).toHaveBeenCalled());
      const [, , base, , options] = mocks.createWorktree.mock.calls[0] as any[];
      expect([base, options.fromRemote, options.sparseExclude]).toEqual([
        'c0ffee',
        false,
        undefined,
      ]);
      expect(mocks.tm.createThread).toHaveBeenCalledWith(
        expect.objectContaining({ baseBranch: 'main' }),
      );
    });

    test('a default branch that cannot be fetched fails the thread, saying why', async () => {
      mocks.defaultBranchHead.mockResolvedValue(err('the repository could not be fetched'));
      await createAndStartThread({ ...worktree, prompt: 'Look', fromDefaultBranch: true });
      await waitFor(() =>
        expect(mocks.tm.updateThread).toHaveBeenCalledWith('fixed-thread-id', { status: 'failed' }),
      );
      expect(mocks.createWorktree).not.toHaveBeenCalled();
      expect(mocks.threadEvents.saveThreadEvent).toHaveBeenCalledWith(
        'fixed-thread-id',
        'worktree:created',
        expect.objectContaining({ ok: false, error: 'the repository could not be fetched' }),
      );
    });

    test('the setup is told to stop when the thread was deleted meanwhile', async () => {
      mocks.createWorktree.mockResolvedValue(ok('/projects/my-app/.worktrees/feature'));
      mocks.setupWorktree.mockResolvedValue(
        ok({ postCreateErrors: [], cancelled: true, attempts: 0 }),
      );

      await createAndStartThread({ ...worktree, prompt: 'Build' });
      await waitFor(() => expect(mocks.setupWorktree).toHaveBeenCalled());
      const options = (mocks.setupWorktree.mock.calls[0] as any[])[3];
      mocks.tm.getThread.mockResolvedValueOnce(undefined);
      expect(await options.isCancelled()).toBe(true);
    });
  });

  test('marks worktree thread failed when startAgent throws after setup', async () => {
    mocks.createWorktree.mockResolvedValue(ok('/projects/my-app/.worktrees/feature'));
    mocks.setupWorktree.mockResolvedValue(ok({ postCreateErrors: [] }));
    mocks.startAgent.mockReturnValueOnce(errAsync(internal('spawn failed')));

    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'worktree',
      prompt: 'Build',
      title: 'Feature',
    });

    expect(result.isOk()).toBe(true);
    await new Promise((r) => setTimeout(r, 0));

    expect(mocks.tm.updateThread).toHaveBeenCalledWith('fixed-thread-id', { status: 'failed' });
  });

  test('emits worktree:setup_complete after successful background setup', async () => {
    mocks.createWorktree.mockResolvedValue(ok('/projects/my-app/.worktrees/feature'));
    mocks.setupWorktree.mockResolvedValue(ok({ postCreateErrors: [] }));

    await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'worktree',
      prompt: 'Build',
      title: 'Feature',
    });
    await new Promise((r) => setTimeout(r, 0));

    expect(wsBroker.emitToUser).toHaveBeenCalledWith(
      'u-1',
      expect.objectContaining({
        type: 'worktree:setup_complete',
        threadId: 'fixed-thread-id',
      }),
    );
  });

  test('stores the worktree card with its steps before the thread leaves setting_up', async () => {
    mocks.createWorktree.mockImplementation(
      async (_p: string, _b: string, _base: string, onProgress: Function) => {
        onProgress('worktree:create', 'Creating worktree', 'running');
        onProgress('worktree:create', 'Creating worktree', 'completed');
        return ok('/projects/my-app/.worktrees/feature');
      },
    );
    mocks.setupWorktree.mockResolvedValue(ok({ postCreateErrors: [] }));

    await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'worktree',
      prompt: 'Build',
      title: 'Feature',
    });
    await waitFor(() => expect(mocks.threadEvents.saveThreadEvent).toHaveBeenCalled());

    const [threadId, type, data] = mocks.threadEvents.saveThreadEvent.mock.calls[0] as any[];
    expect([threadId, type]).toEqual(['fixed-thread-id', 'worktree:created']);
    expect(data).toMatchObject({
      ok: true,
      worktreePath: '/projects/my-app/.worktrees/feature',
      steps: [{ label: 'Creating worktree', status: 'completed' }],
    });
    // The stored card is sent before the live one goes away.
    const sent = () => mocked(wsBroker.emitToUser).mock.calls.map((call: any[]) => call[1].type);
    await waitFor(() => expect(sent()).toContain('worktree:setup_complete'));
    const types = sent();
    expect(types.indexOf('thread:event')).toBeLessThan(types.indexOf('worktree:setup_complete'));
  });

  test('stores a failed worktree card with why', async () => {
    mocks.createWorktree.mockResolvedValue(err(internal('branch exists')));

    await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'worktree',
      prompt: 'Build',
      title: 'Feature',
    });
    await waitFor(() => expect(mocks.threadEvents.saveThreadEvent).toHaveBeenCalled());

    const data = (mocks.threadEvents.saveThreadEvent.mock.calls[0] as any[])[2];
    expect(data).toMatchObject({ ok: false, error: 'branch exists' });
  });

  test('rejects client-supplied worktreePath not registered for the project', async () => {
    mocks.isRegisteredWorktreePath.mockResolvedValueOnce(ok(false));

    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'worktree',
      worktreePath: '/etc/passwd',
      prompt: 'Evil',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.statusCode).toBe(400);
      expect(result.error.message).toContain('not registered');
    }
  });

  test('reuses an existing worktreePath and starts agent in that cwd', async () => {
    mocks.getCurrentBranch.mockResolvedValueOnce(ok('feature/wt'));

    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'worktree',
      worktreePath: '/projects/my-app/.worktrees/existing',
      prompt: 'Continue work',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreePath: '/projects/my-app/.worktrees/existing',
        branch: 'feature/wt',
        status: 'pending',
      }),
    );
    expect(mocks.startAgent).toHaveBeenCalledWith(
      'fixed-thread-id',
      'Continue work',
      '/projects/my-app/.worktrees/existing',
      expect.anything(),
      expect.anything(),
      undefined,
      undefined,
      undefined,
      'claude',
      undefined,
      true, // skipMessageInsert: stored before the create answered
      undefined,
    );
  });

  test('accepts an externally registered worktreePath outside the managed worktree base', async () => {
    mocks.getCurrentBranch.mockResolvedValueOnce(ok('feature/external'));
    mocks.isRegisteredWorktreePath.mockResolvedValueOnce(ok(true));

    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'worktree',
      worktreePath: '/tmp/external-my-app-worktree',
      prompt: 'Continue external worktree',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.isRegisteredWorktreePath).toHaveBeenCalledWith(
      '/projects/my-app',
      '/tmp/external-my-app-worktree',
    );
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreePath: '/tmp/external-my-app-worktree',
        branch: 'feature/external',
        status: 'pending',
      }),
    );
    expect(mocks.startAgent).toHaveBeenCalledWith(
      'fixed-thread-id',
      'Continue external worktree',
      '/tmp/external-my-app-worktree',
      expect.anything(),
      expect.anything(),
      undefined,
      undefined,
      undefined,
      'claude',
      undefined,
      true, // skipMessageInsert: stored before the create answered
      undefined,
    );
  });

  test('uses registered worktree for baseBranch instead of checking out inside supplied worktree', async () => {
    mocks.getCurrentBranch.mockResolvedValueOnce(ok('feature/current'));
    mocks.findWorktreeForBranch.mockResolvedValueOnce(ok('/tmp/existing-develop-worktree'));

    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'worktree',
      worktreePath: '/tmp/current-worktree',
      baseBranch: 'develop',
      prompt: 'Continue develop',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.git).not.toHaveBeenCalledWith(['checkout', 'develop'], expect.anything());
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreePath: '/tmp/existing-develop-worktree',
        branch: 'develop',
        status: 'pending',
      }),
    );
    expect(mocks.startAgent).toHaveBeenCalledWith(
      'fixed-thread-id',
      'Continue develop',
      '/tmp/existing-develop-worktree',
      expect.anything(),
      expect.anything(),
      undefined,
      undefined,
      undefined,
      'claude',
      undefined,
      true, // skipMessageInsert: stored before the create answered
      undefined,
    );
  });

  test('starts a local thread without branch info when the current branch cannot be read', async () => {
    mocks.getCurrentBranch.mockResolvedValue(err(new Error('not a git repo')));

    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'local',
      baseBranch: 'develop',
      prompt: 'Work anyway',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.git).not.toHaveBeenCalled();
    expect(mocks.findWorktreeForBranch).not.toHaveBeenCalled();
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({ branch: undefined, baseBranch: 'develop', status: 'pending' }),
    );
    expect(mocks.startAgent).toHaveBeenCalled();
  });

  test('checks out baseBranch in local mode when it differs from current branch', async () => {
    mocks.getCurrentBranch.mockResolvedValue(ok('main'));
    mocks.git.mockResolvedValue(ok(undefined));

    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'local',
      baseBranch: 'develop',
      prompt: 'Work on develop',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.git).toHaveBeenCalledWith(['fetch', 'origin', 'develop'], '/projects/my-app');
    expect(mocks.git).toHaveBeenCalledWith(['checkout', 'develop'], '/projects/my-app');
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({ branch: 'develop' }),
    );
    // The switch of the user's checkout is recorded.
    expect(mocks.recordCheckoutSwitch).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u-1',
        projectId: 'p-1',
        fromBranch: 'main',
        toBranch: 'develop',
        reason: 'thread-created',
        origin: 'implicit',
      }),
    );
    expect(mocks.recordCheckoutSwitch.mock.calls.at(-1)![0]).not.toHaveProperty('error');
  });

  test('a thread on the current branch records no checkout switch', async () => {
    mocks.recordCheckoutSwitch.mockClear();
    mocks.getCurrentBranch.mockResolvedValue(ok('main'));
    await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'local',
      baseBranch: 'main',
      prompt: 'Work on main',
    });
    expect(mocks.recordCheckoutSwitch).not.toHaveBeenCalled();
  });

  test('returns 400 when baseBranch checkout fails', async () => {
    mocks.getCurrentBranch.mockResolvedValue(ok('main'));
    mocks.git
      .mockResolvedValueOnce(ok(undefined))
      .mockResolvedValueOnce(err(new Error('branch missing')));

    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'local',
      baseBranch: 'missing-branch',
      prompt: 'Go',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.statusCode).toBe(400);
      expect(result.error.message).toContain('Failed to checkout branch');
    }
    // The failed switch is recorded too.
    expect(mocks.recordCheckoutSwitch).toHaveBeenCalledWith(
      expect.objectContaining({
        toBranch: 'missing-branch',
        switched: false,
        error: expect.any(String),
      }),
    );
  });

  describe('tool policy (openspec agent-tool-policy)', () => {
    const storedPolicy = () =>
      JSON.parse(mocks.tm.createThread.mock.calls.at(-1)![0].toolPolicy ?? 'null');
    const create = (extra: Record<string, unknown> = {}) =>
      createAndStartThread({
        projectId: 'p-1',
        userId: 'u-1',
        mode: 'local',
        prompt: 'Do it',
        ...extra,
      });

    test("no policy named: stores Default from the owner's stored permissions", async () => {
      mocks.profile.getProfile.mockResolvedValueOnce({
        toolPermissions: { Read: 'allow', Bash: 'ask', WebSearch: 'deny' },
      });
      const result = await create();
      expect(result.isOk()).toBe(true);
      expect(mocks.profile.getProfile).toHaveBeenCalledWith('u-1');
      expect(storedPolicy()).toEqual({
        id: 'default',
        allowedTools: ['Read'],
        disallowedTools: ['WebSearch'],
      });
    });

    test('an owner who never saved permissions allows every standard tool', async () => {
      await create();
      const policy = storedPolicy();
      expect(policy.id).toBe('default');
      expect(policy.allowedTools).toEqual(expect.arrayContaining(['Read', 'Edit', 'Bash']));
      expect(policy.disallowedTools).toEqual([]);
    });

    test('orchestrator: stores the id, for project and scratch threads', async () => {
      await create({ toolPolicy: 'orchestrator' });
      expect(storedPolicy()).toEqual({ id: 'orchestrator', allowedTools: [], disallowedTools: [] });
      await createAndStartThread({
        projectId: null,
        isScratch: true,
        userId: 'u-1',
        mode: 'local',
        prompt: 'Plan it',
        toolPolicy: 'orchestrator',
      });
      expect(storedPolicy().id).toBe('orchestrator');
    });

    test("an automation's limits are stored, so a later wake holds them too", async () => {
      await create({ source: 'automation', disallowedTools: ['Edit', 'Bash'] });
      const policy = storedPolicy();
      expect(policy).toMatchObject({ id: 'default', limitedBy: 'automation' });
      expect(policy.disallowedTools).toEqual(['Edit', 'Bash']);
      expect(policy.allowedTools).toContain('Read');
      expect(policy.allowedTools).not.toContain('Bash');
    });

    test('an automation-sourced thread without lists keeps the Default policy', async () => {
      await create({ source: 'automation' });
      expect(storedPolicy().limitedBy).toBeUndefined();
      expect(storedPolicy().disallowedTools).toEqual([]);
    });

    test('an unknown policy is refused and no thread row is written', async () => {
      const result = await create({ toolPolicy: 'admin' });
      expect(result.isErr()).toBe(true);
      if (result.isErr()) expect(result.error.statusCode).toBe(400);
      expect(mocks.tm.createThread).not.toHaveBeenCalled();
      expect(mocks.startAgent).not.toHaveBeenCalled();
    });

    test('a profile that cannot be read refuses the creation', async () => {
      mocks.profile.getProfile.mockRejectedValueOnce(new Error('data channel down'));
      const result = await create();
      expect(result.isErr()).toBe(true);
      expect(mocks.tm.createThread).not.toHaveBeenCalled();
    });

    test('the lists a creation request carries are a start override, never the stored copy', async () => {
      await create({ allowedTools: ['Edit'], disallowedTools: ['Bash'] });
      expect(storedPolicy().disallowedTools).toEqual([]);
      // No list of saved rules is built here: the start adds them (`effectiveToolLists`).
      expect(mocks.listPermissionRules).not.toHaveBeenCalled();
      const args = mocks.startAgent.mock.calls.at(-1)!;
      expect(args[6]).toEqual(['Bash']);
      expect(args[7]).toEqual(['Edit']);
    });
  });

  test('returns 400 for remote runtime without launcher URL', async () => {
    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'local',
      runtime: 'remote',
      prompt: 'Remote run',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.statusCode).toBe(400);
      expect(result.error.message).toContain('launcher URL');
    }
  });

  test('a member who does not own the project launches without their GitHub token', async () => {
    mocks.projects.getProject.mockResolvedValue({
      ...baseProject,
      userId: 'someone-else',
      launcherUrl: 'http://launcher:8080',
    });
    mocks.launchContainer.mockResolvedValue(
      ok({ containerUrl: 'http://container:3000', containerName: 'funny-t-fixed' }),
    );
    mocks.safeFetchUserUrl.mockResolvedValue({ ok: true, text: async () => '' });

    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'local',
      runtime: 'remote',
      prompt: 'Remote run',
    });

    expect(result.isOk()).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(mocks.launchContainer.mock.calls.at(-1)?.[0].githubToken).toBeUndefined();
  });

  test('launches remote container and forwards prompt in background', async () => {
    mocks.projects.getProject.mockResolvedValue({
      ...baseProject,
      launcherUrl: 'http://launcher:8080',
    });
    mocks.launchContainer.mockResolvedValue(
      ok({ containerUrl: 'http://container:3000', containerName: 'funny-t-fixed' }),
    );
    mocks.safeFetchUserUrl.mockResolvedValue({ ok: true, text: async () => '' });

    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'local',
      runtime: 'remote',
      prompt: 'Remote run',
    });

    expect(result.isOk()).toBe(true);
    await new Promise((r) => setTimeout(r, 0));

    expect(mocks.launchContainer).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: 'fixed-thread-id',
        launcherUrl: 'http://launcher:8080',
        githubToken: 'gh-token',
      }),
    );
    expect(mocks.tm.updateThread).toHaveBeenCalledWith(
      'fixed-thread-id',
      expect.objectContaining({
        status: 'running',
        containerUrl: 'http://container:3000',
      }),
    );
    expect(mocks.safeFetchUserUrl).toHaveBeenCalledWith(
      'http://container:3000/api/threads',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  test('marks remote thread failed when container launch fails', async () => {
    mocks.projects.getProject.mockResolvedValue({
      ...baseProject,
      launcherUrl: 'http://launcher:8080',
    });
    mocks.launchContainer.mockResolvedValue(err(new Error('no capacity')));

    const result = await createAndStartThread({
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'local',
      runtime: 'remote',
      prompt: 'Remote run',
    });

    expect(result.isOk()).toBe(true);
    await new Promise((r) => setTimeout(r, 0));

    expect(mocks.tm.updateThread).toHaveBeenCalledWith('fixed-thread-id', { status: 'failed' });
  });
});
