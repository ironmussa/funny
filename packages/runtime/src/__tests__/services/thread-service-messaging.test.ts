/**
 * Regression tests for thread-service/messaging.ts sendMessage().
 *
 * Covers the idle/backlog branch that previously crashed when
 * `tm.getThreadMessages` returned a bare array (the runner-mode stub).
 * destructuring `{ messages }` from an array gave `undefined`, then
 * `draftMessages[0]` threw "undefined is not an object".
 */

import { describe, test, expect, vi, beforeEach, afterEach, mock } from 'bun:test';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { mocked, waitFor } from '@funny/test-kit';

import { unmockedExport } from '../helpers/unmocked-export.js';

const mocks = (() => ({
  // Never resolves: nothing on a create or a send may wait for the title.
  generateThreadTitle: vi.fn((_request: unknown) => new Promise<void>(() => {})),
  releaseStagedUploads: vi.fn(),
  resolveAgentResources: vi.fn(),
  invalidateThreadCache: vi.fn(),
  adoptStagedUploads: vi.fn(),
  copyThreadUploads: vi.fn(),
  prepareWorktree: vi.fn(),
  tm: {
    getThread: vi.fn(),
    updateThread: vi.fn(async () => undefined),
    getThreadMessages: vi.fn(),
    insertMessage: vi.fn(async () => 'msg-new'),
    insertToolCall: vi.fn(async () => 'tc-shell'),
    updateMessage: vi.fn(async () => undefined),
    findLastUnansweredInteractiveToolCall: vi.fn(async (): Promise<any> => undefined),
    updateToolCallOutput: vi.fn(async () => undefined),
    resolvePendingPermissionRequest: vi.fn(async () => true),
    deleteComment: vi.fn(async () => undefined),
  },
  projects: {
    resolveProjectPath: vi.fn(),
    getProject: vi.fn(),
  },
  messageQueue: {
    enqueue: vi.fn(async (): Promise<any> => undefined),
    queueCount: vi.fn(async () => 0),
    peek: vi.fn(async (): Promise<any> => null),
    cancel: vi.fn(async (): Promise<any> => undefined),
    update: vi.fn(async (): Promise<any> => undefined),
  },
  jobs: {
    listRunningJobs: vi.fn(async (): Promise<Array<{ threadId: string; kind?: string }>> => []),
  },
  cancelThreadJobs: vi.fn(async () => 0),
}))();

mock.module('../../services/agent-job-manager.js', () => ({
  cancelThreadJobs: mocks.cancelThreadJobs,
  // The real rule, over the mocked running jobs.
  threadHasHoldingJob: async (threadId: string) =>
    (await mocks.jobs.listRunningJobs()).some(
      (job) => job.threadId === threadId && job.kind !== 'service',
    ),
  jobWrapper: unmockedExport,
  jobShell: unmockedExport,
  spawnJob: unmockedExport,
  deriveStatus: unmockedExport,
  cancelJob: unmockedExport,
  stopThreadJob: unmockedExport,
  readJobLog: unmockedExport,
  startAgentJobs: unmockedExport,
  stopAgentJobs: unmockedExport,
}));

mock.module('../../services/agent-resources/resolver.js', () => ({
  resolveAgentResources: mocks.resolveAgentResources,
}));

mock.module('../../services/thread-title-generator.js', () => ({
  generateThreadTitle: mocks.generateThreadTitle,
}));

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

mock.module('../../services/agent-runner-control.js', () => ({
  startAgent: vi.fn((..._args: unknown[]) => okAsync<void, DomainError>(undefined)),
  stopAgent: vi.fn((..._args: unknown[]) => okAsync<void, DomainError>(undefined)),
  isAgentRunning: vi.fn(() => false),
  isAgentStarting: vi.fn(() => false),
  isTurnOpen: vi.fn(() => false),
  openTurn: vi.fn((): OpenTurn | null => null),
  steerOpenTurn: vi.fn(async (): Promise<Result<void, SteerRefusal>> => ok(undefined)),
  checkpointLatestMessage: vi.fn(async () => undefined),
  getSupportedSlashCommands: vi.fn((): any => undefined),
  getPendingPermission: vi.fn((): any => undefined),
  respondToPermission: vi.fn(async () => false),
  wholePermissionCall: vi.fn((_threadId: string, approved: ApprovedCall) => approved),
}));

mock.module('../../services/ingest-mapper.js', () => ({
  cleanupExternalThread: vi.fn(),
}));

mock.module('../../services/permission-rules-client.js', () => ({
  listPermissionRules: vi.fn(async (): Promise<any[]> => []),
  createPermissionRule: vi.fn(async () => undefined),
}));

mock.module('../../services/ws-broker.js', () => ({
  wsBroker: { emit: vi.fn(), emitToUser: vi.fn() },
}));

mock.module('../../utils/file-mentions.js', () => ({
  augmentPromptWithFiles: vi.fn(async (content: string) => content),
  augmentPromptWithSymbols: vi.fn(async (content: string) => content),
  hydrateReferencedFiles: vi.fn(async (content: string) => content),
  stripInlineReferencedContent: vi.fn((content: string) => content),
}));

mock.module('../../services/thread-manager.js', () => mocks.tm);
mock.module('../../services/thread-service/staged-uploads.js', () => ({
  releaseStagedUploads: mocks.releaseStagedUploads,
  adoptStagedUploads: mocks.adoptStagedUploads,
  copyThreadUploads: mocks.copyThreadUploads,
}));
mock.module('../../services/thread-service/worktree-preparation.js', () => ({
  prepareWorktree: mocks.prepareWorktree,
}));
mock.module('../../services/remote-thread-data-client.js', () => ({
  invalidateThreadCache: mocks.invalidateThreadCache,
}));

mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({
    projects: mocks.projects,
    agentProfiles: { resolveEffectiveProfile: vi.fn(async () => ({})) },
    messageQueue: mocks.messageQueue,
    jobs: mocks.jobs,
    threadEvents: { saveThreadEvent: vi.fn(async () => undefined) },
  }),
}));

import type { ApprovedCall, SteerRefusal } from '@funny/core/agents';
import { internal, type DomainError } from '@funny/shared/errors';
import { AUTO_MODEL, DEFAULT_MODEL, DEFAULT_PERMISSION_MODE } from '@funny/shared/models';
import { err, errAsync, ok, okAsync, type Result, ResultAsync } from 'neverthrow';

// Released on success; the create/send flows await it.
mocks.releaseStagedUploads.mockImplementation(() => okAsync(undefined));

import {
  startAgent,
  stopAgent,
  isAgentRunning,
  isAgentStarting,
  isTurnOpen,
  openTurn,
  steerOpenTurn,
  checkpointLatestMessage,
  getSupportedSlashCommands,
  getPendingPermission,
  respondToPermission,
  wholePermissionCall,
  type OpenTurn,
} from '../../services/agent-runner-control.js';
import { cleanupExternalThread } from '../../services/ingest-mapper.js';
import { shownPermission } from '../../services/permission-card.js';
import {
  createPermissionRule,
  listPermissionRules,
} from '../../services/permission-rules-client.js';
import { threadEventBus } from '../../services/thread-event-bus.js';
import { startTurnChain, turnChainDepth } from '../../services/thread-message-chain.js';
import {
  sendMessage,
  stopThread,
  approveToolCall,
  respondPermissionRequest,
  cancelQueuedMessage,
  runQueue,
  updateQueuedMessage,
  deleteComment,
} from '../../services/thread-service/messaging.js';
import {
  claimRewind,
  isPreparingTurn,
  releaseRewind,
} from '../../services/thread-service/rewind-claims.js';
import { wsBroker } from '../../services/ws-broker.js';
import { augmentPromptWithFiles, hydrateReferencedFiles } from '../../utils/file-mentions.js';
import { buildPermissionRule } from '../helpers/builders-services.js';

describe('respondPermissionRequest', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projects.getProject.mockResolvedValue({ path: '/projects/test' });
    mocks.tm.getThread.mockResolvedValue({
      id: 't-permission',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'waiting',
      provider: 'codex',
      worktreePath: null,
    });
  });

  test('resumes the exact live request once without starting another agent', async () => {
    mocked(getPendingPermission).mockReturnValue({
      toolName: 'Bash',
      toolInput: 'git status',
    });
    mocked(respondToPermission).mockResolvedValue(true);

    const result = await respondPermissionRequest({
      threadId: 't-permission',
      userId: 'u-1',
      requestId: 'request-1',
      decision: 'allow_once',
    });

    expect(result.isOk()).toBe(true);
    expect(respondToPermission).toHaveBeenCalledWith('t-permission', 'request-1', 'allow_once');
    expect(mocks.tm.resolvePendingPermissionRequest).toHaveBeenCalledWith(
      'request-1',
      'allow_once',
    );
    expect(mocks.tm.updateThread).toHaveBeenCalledWith('t-permission', { status: 'running' });
    expect(startAgent).not.toHaveBeenCalled();
  });

  test('rejects a stale request before it can reach the live process', async () => {
    mocked(getPendingPermission).mockReturnValue(undefined);

    const result = await respondPermissionRequest({
      threadId: 't-permission',
      userId: 'u-1',
      requestId: 'stale-request',
      decision: 'deny',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(409);
    expect(respondToPermission).not.toHaveBeenCalled();
    expect(startAgent).not.toHaveBeenCalled();
  });

  test('keeps a request actionable when always-allow rule persistence fails', async () => {
    mocked(getPendingPermission).mockReturnValue({
      toolName: 'Bash',
      toolInput: 'git status',
    });
    mocked(createPermissionRule).mockResolvedValue(null);

    const result = await respondPermissionRequest({
      threadId: 't-permission',
      userId: 'u-1',
      requestId: 'request-1',
      decision: 'allow_always',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(503);
    expect(respondToPermission).not.toHaveBeenCalled();
    expect(mocks.tm.resolvePendingPermissionRequest).not.toHaveBeenCalled();
    expect(startAgent).not.toHaveBeenCalled();
  });

  test('persists an always-allow rule before resuming the live request', async () => {
    mocked(getPendingPermission).mockReturnValue({
      toolName: 'Bash',
      toolInput: 'git status',
    });
    mocked(createPermissionRule).mockResolvedValue(buildPermissionRule({ id: 'rule-1' }));
    mocked(respondToPermission).mockResolvedValue(true);

    const result = await respondPermissionRequest({
      threadId: 't-permission',
      userId: 'u-1',
      requestId: 'request-1',
      decision: 'allow_always',
    });

    expect(result.isOk()).toBe(true);
    expect(createPermissionRule).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u-1',
        projectPath: '/projects/test',
        toolName: 'Bash',
        decision: 'allow',
      }),
    );
    expect(respondToPermission).toHaveBeenCalledWith('t-permission', 'request-1', 'allow_always');
    expect(startAgent).not.toHaveBeenCalled();
  });

  test('returns 404 when the thread is missing', async () => {
    mocks.tm.getThread.mockResolvedValue(undefined);
    const result = await respondPermissionRequest({
      threadId: 'missing',
      userId: 'u-1',
      requestId: 'request-1',
      decision: 'allow_once',
    });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(404);
  });

  test('returns 403 when the caller does not own the thread', async () => {
    const result = await respondPermissionRequest({
      threadId: 't-permission',
      userId: 'someone-else',
      requestId: 'request-1',
      decision: 'allow_once',
    });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(403);
    expect(getPendingPermission).not.toHaveBeenCalled();
  });

  test('returns 409 when the live process no longer accepts the request', async () => {
    mocked(getPendingPermission).mockReturnValue({ toolName: 'Read', toolInput: '' });
    mocked(respondToPermission).mockResolvedValue(false);
    const result = await respondPermissionRequest({
      threadId: 't-permission',
      userId: 'u-1',
      requestId: 'request-1',
      decision: 'deny',
    });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(409);
    expect(mocks.tm.resolvePendingPermissionRequest).not.toHaveBeenCalled();
    expect(mocks.tm.updateThread).not.toHaveBeenCalled();
  });

  test('still resumes and emits running when storage reports the request stale', async () => {
    mocked(getPendingPermission).mockReturnValue({ toolName: 'Read', toolInput: '' });
    mocked(respondToPermission).mockResolvedValue(true);
    mocks.tm.resolvePendingPermissionRequest.mockResolvedValueOnce(false);
    const result = await respondPermissionRequest({
      threadId: 't-permission',
      userId: 'u-1',
      requestId: 'request-1',
      decision: 'allow_once',
    });
    expect(result.isOk()).toBe(true);
    expect(mocks.tm.updateThread).toHaveBeenCalledWith('t-permission', { status: 'running' });
    expect(wsBroker.emitToUser).toHaveBeenCalledWith('u-1', {
      type: 'agent:status',
      threadId: 't-permission',
      data: {
        status: 'running',
        permissionApprovalCapability: { kind: 'structured', transport: 'codex-acp' },
      },
    });
  });

  test('always-allow uses the worktree path and no pattern for non-Bash tools', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-permission',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'waiting',
      provider: 'codex',
      mode: 'worktree',
      worktreePath: '/wt/one',
    });
    mocked(getPendingPermission).mockReturnValue({ toolName: 'Edit', toolInput: 'x' });
    mocked(createPermissionRule).mockResolvedValue(buildPermissionRule({ id: 'rule-1' }));
    mocked(respondToPermission).mockResolvedValue(true);
    const result = await respondPermissionRequest({
      threadId: 't-permission',
      userId: 'u-1',
      requestId: 'request-1',
      decision: 'allow_always',
    });
    expect(result.isOk()).toBe(true);
    expect(createPermissionRule).toHaveBeenCalledWith({
      userId: 'u-1',
      projectPath: '/wt/one',
      toolName: 'Edit',
      pattern: null,
      decision: 'allow',
    });
  });

  test('always-allow returns 400 when the thread cwd cannot be resolved', async () => {
    mocks.projects.getProject.mockResolvedValue(null);
    mocked(getPendingPermission).mockReturnValue({ toolName: 'Bash', toolInput: 'ls' });
    const result = await respondPermissionRequest({
      threadId: 't-permission',
      userId: 'u-1',
      requestId: 'request-1',
      decision: 'allow_always',
    });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(400);
    expect(createPermissionRule).not.toHaveBeenCalled();
    expect(respondToPermission).not.toHaveBeenCalled();
  });
});

beforeEach(() => {
  mocks.resolveAgentResources.mockImplementation(() => Promise.resolve(ok({ resources: [] })));
});

describe('sendMessage — fresh thread state', () => {
  test('drops the cached thread before reading it, so a server-side status change is seen', async () => {
    mocks.tm.getThread.mockResolvedValueOnce(null);
    const result = await sendMessage({ threadId: 't-sbx', userId: 'u-1', content: 'hi' });
    expect(result.isErr()).toBe(true);
    expect(mocks.invalidateThreadCache).toHaveBeenCalledWith('t-sbx');
    expect(mocks.invalidateThreadCache.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.tm.getThread.mock.invocationCallOrder.at(-1)!,
    );
  });
});

// Message 1 started a cold start (status running, no process yet), and a
// quick message 2 was neither queued nor steered: a second start ran and
// killed the first one's process when it spawned.
describe('sendMessage — a thread without a folder to run in', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projects.getProject.mockResolvedValue({ path: '/projects/test' });
  });

  test.each([
    // Its worktree is still to come, so `resolveThreadCwd` is what finds no path.
    ['setting_up', 'p-1', 400, 'worktree-missing'],
    // Its worktree was removed: refused before the folder is resolved.
    ['completed', 'p-1', 409, 'worktree-missing'],
    ['setting_up', null, 400, 'project-required'],
  ] as const)(
    'a %s worktree thread of project %p fails with %i and the kind %s',
    async (status, projectId, statusCode, kind) => {
      mocks.tm.getThread.mockResolvedValue({
        id: 't-no-folder',
        userId: 'u-1',
        projectId,
        mode: 'worktree',
        status,
        worktreePath: null,
      });

      const result = await sendMessage({ threadId: 't-no-folder', userId: 'u-1', content: 'hi' });

      expect(result._unsafeUnwrapErr()).toMatchObject({ statusCode, kind });
      expect(startAgent).not.toHaveBeenCalled();
    },
  );
});

describe('sendMessage while the agent is still starting', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.messageQueue.enqueue.mockResolvedValue({ id: 'queued-start' });
    mocks.messageQueue.queueCount.mockResolvedValue(1);
    mocks.tm.getThread.mockResolvedValue({
      id: 't-starting',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'running',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: null,
      worktreePath: null,
    });
  });
  afterEach(() => {
    mocked(isAgentStarting).mockReturnValue(false);
  });

  test.each(['queue', 'interrupt', 'steer'])(
    'queues the follow-up in %s mode instead of starting the agent again',
    async (followUpMode) => {
      mocks.projects.getProject.mockResolvedValue({ path: '/projects/test', followUpMode });
      mocked(isAgentRunning).mockReturnValue(false);
      mocked(isAgentStarting).mockReturnValue(true);

      const result = await sendMessage({ threadId: 't-starting', userId: 'u-1', content: 'two' });

      expect(result._unsafeUnwrap()).toMatchObject({
        queued: true,
        queuedMessageId: 'queued-start',
      });
      expect(startAgent).not.toHaveBeenCalled();
    },
  );
});

describe('sendMessage while the thread is being rewound', () => {
  test('refuses the follow-up: the rewind would delete it and clear its session', async () => {
    vi.clearAllMocks();
    mocks.tm.getThread.mockResolvedValue({
      id: 't-rewind',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'completed',
      provider: 'claude',
      model: 'sonnet',
      worktreePath: null,
    });
    expect(claimRewind('t-rewind')).toBe(true);
    try {
      const result = await sendMessage({ threadId: 't-rewind', userId: 'u-1', content: 'go' });
      expect(result._unsafeUnwrapErr().statusCode).toBe(409);
      expect(startAgent).not.toHaveBeenCalled();
      expect(mocks.messageQueue.enqueue).not.toHaveBeenCalled();
    } finally {
      releaseRewind('t-rewind');
    }
  });

  // The send checked for a rewind only once: a rewind claimed during its
  // project lookup then deleted the message the send saved and cleared the
  // session of the turn it started.
  test('a send holds the thread against a rewind until the agent started', async () => {
    vi.clearAllMocks();
    mocks.tm.getThread.mockResolvedValue({
      id: 't-rewind',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'completed',
      provider: 'claude',
      model: 'sonnet',
      worktreePath: null,
    });
    let releaseProject!: () => void;
    const projectRead = new Promise<void>((r) => (releaseProject = r));
    mocks.projects.getProject.mockImplementationOnce(async () => {
      await projectRead;
      return { path: '/projects/test', followUpMode: 'interrupt' };
    });

    const sending = sendMessage({ threadId: 't-rewind', userId: 'u-1', content: 'go' });
    while (mocks.projects.getProject.mock.calls.length === 0) await Promise.resolve();
    try {
      expect(isPreparingTurn('t-rewind')).toBe(true);
    } finally {
      releaseProject();
    }
    expect((await sending).isOk()).toBe(true);

    expect(startAgent).toHaveBeenCalled();
    expect(isPreparingTurn('t-rewind')).toBe(false);
  });
});

describe('sendMessage — slash-command guardrail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projects.getProject.mockResolvedValue({ followUpMode: 'interrupt' });
    mocks.tm.getThreadMessages.mockResolvedValue({ messages: [], hasMore: false });
    mocks.tm.getThread.mockResolvedValue({
      id: 't-cmd',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'completed',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: 's-1',
      worktreePath: null,
    });
  });

  test('rejects an unknown slash command with a 400 instead of sending it', async () => {
    mocked(getSupportedSlashCommands).mockReturnValue(new Set(['compact', 'clear', 'context']));

    const result = await sendMessage({ threadId: 't-cmd', userId: 'u-1', content: '/compcat' });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(400);
    expect(startAgent).not.toHaveBeenCalled();
  });

  test.each(['', ' create a password reset flow\nKeep existing users unchanged.'])(
    'invokes a Codex skill absent from native commands, preserving arguments: %s',
    async (args) => {
      // A worktree whose checkout exists: a follow-up to a missing one is refused (409).
      const worktree = mkdtempSync(join(tmpdir(), 'funny-wt-'));
      mkdirSync(join(worktree, '.git'));
      mocks.tm.getThread.mockResolvedValue({
        id: 't-cmd',
        projectId: 'p-1',
        provider: 'codex',
        status: 'completed',
        mode: 'worktree',
        worktreePath: worktree,
      });
      mocked(getSupportedSlashCommands).mockReturnValue(new Set(['compact', 'skills']));
      mocks.resolveAgentResources.mockResolvedValue(
        ok({ resources: [{ name: 'openspec-propose', kind: 'skill', usable: true }] }),
      );
      const content = `/openspec-propose${args}`;
      const result = await sendMessage({ threadId: 't-cmd', userId: 'u-1', content });
      expect(result.isOk()).toBe(true);
      expect(mocked(startAgent).mock.calls[0][1]).toBe(
        `Use the openspec-propose skill.${args ? `\n\n${args.trimStart()}` : ''}`,
      );
      expect(mocks.resolveAgentResources).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'codex',
          phase: 'composer',
          projectPath: worktree,
        }),
      );
      expect(mocks.tm.insertMessage).toHaveBeenCalledWith(expect.objectContaining({ content }));
    },
  );

  test.each(['team:review', 'security-review'])(
    'accepts the Claude catalog command %s without rewriting it',
    async (name) => {
      mocked(getSupportedSlashCommands).mockReturnValue(new Set(['compact']));
      mocks.resolveAgentResources.mockResolvedValue(
        ok({ resources: [{ name, kind: 'slash-command', usable: true }] }),
      );
      const content = `/${name} changes`;
      const result = await sendMessage({
        threadId: 't-cmd',
        userId: 'u-1',
        content,
      });
      expect(result.isOk()).toBe(true);
      expect(mocked(startAgent).mock.calls[0][1]).toBe(content);
    },
  );

  test('allows a known slash command through to the agent', async () => {
    mocked(getSupportedSlashCommands).mockReturnValue(new Set(['compact', 'clear', 'context']));

    const result = await sendMessage({ threadId: 't-cmd', userId: 'u-1', content: '/compact' });

    expect(result.isOk()).toBe(true);
    expect(startAgent).toHaveBeenCalledTimes(1);
    expect(mocks.resolveAgentResources).not.toHaveBeenCalled();
  });

  test.each([false, true])(
    'resolves a Codex skill without a current session catalog (provider switch: %s)',
    async (switchProvider) => {
      mocks.tm.getThread.mockResolvedValue({
        id: 't-cmd',
        projectId: 'p-1',
        provider: switchProvider ? 'claude' : 'codex',
        status: 'completed',
        worktreePath: '/projects/test',
      });
      mocked(getSupportedSlashCommands).mockReturnValue(
        switchProvider ? new Set(['openspec-propose']) : undefined,
      );
      mocks.resolveAgentResources.mockResolvedValue(
        ok({ resources: [{ name: 'openspec-propose', kind: 'skill', usable: true }] }),
      );

      const result = await sendMessage({
        threadId: 't-cmd',
        userId: 'u-1',
        provider: 'codex',
        content: '/openspec-propose build a dashboard',
      });

      expect(result.isOk()).toBe(true);
      expect(mocked(startAgent).mock.calls[0][1]).toBe(
        'Use the openspec-propose skill.\n\nbuild a dashboard',
      );
    },
  );

  test('allows any slash command when no command list was captured (cannot validate)', async () => {
    mocked(getSupportedSlashCommands).mockReturnValue(undefined);

    const result = await sendMessage({ threadId: 't-cmd', userId: 'u-1', content: '/whatever' });

    expect(result.isOk()).toBe(true);
    expect(startAgent).toHaveBeenCalledTimes(1);
  });

  test('does not treat a normal prompt as a command', async () => {
    mocked(getSupportedSlashCommands).mockReturnValue(new Set(['compact']));

    const result = await sendMessage({
      threadId: 't-cmd',
      userId: 'u-1',
      content: 'please run /compact for me',
    });

    expect(result.isOk()).toBe(true);
    expect(startAgent).toHaveBeenCalledTimes(1);
  });
});

describe('sendMessage — first message of a backlog thread whose worktree is not made yet', () => {
  const WORKTREE = '/worktrees/test/feature';
  const backlogThread = {
    id: 't-wt',
    userId: 'u-1',
    projectId: 'p-1',
    status: 'idle',
    stage: 'backlog',
    mode: 'worktree',
    runtime: 'local',
    branch: 'test/feature',
    baseBranch: 'main',
    provider: 'claude',
    model: 'sonnet',
    permissionMode: 'autoEdit',
    sessionId: null,
    worktreePath: null,
    initialPrompt: 'build it',
  };
  const send = (content = 'build it') =>
    sendMessage({ threadId: 't-wt', userId: 'u-1', content, effort: 'high' });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projects.resolveProjectPath.mockResolvedValue(ok('/projects/test'));
    mocks.projects.getProject.mockResolvedValue({ path: '/projects/test' });
    mocks.copyThreadUploads.mockReturnValue(okAsync(undefined));
    mocks.prepareWorktree.mockResolvedValue(ok(WORKTREE));
    mocks.tm.getThread.mockResolvedValue(backlogThread);
    const draft = { id: 'msg-draft', role: 'user', content: 'build it', images: null };
    mocks.tm.getThreadMessages.mockResolvedValue({ messages: [draft], hasMore: false });
  });

  test('makes the worktree, then starts the agent in it', async () => {
    // Regression: it was refused with "Worktree thread … has no worktreePath".
    const result = await send();

    expect(result.isOk()).toBe(true);
    await waitFor(() => expect(startAgent).toHaveBeenCalledTimes(1));
    expect(mocks.prepareWorktree).toHaveBeenCalledWith(
      expect.objectContaining({
        projectPath: '/projects/test',
        branchName: 'test/feature',
        baseBranch: 'main',
        threadId: 't-wt',
      }),
    );
    expect(mocks.tm.updateThread).toHaveBeenCalledWith('t-wt', {
      worktreePath: WORKTREE,
      status: 'pending',
    });
    const call = mocked(startAgent).mock.calls[0];
    expect(call.slice(0, 3)).toEqual(['t-wt', 'build it', WORKTREE]);
    // The message is saved already, and the choices of this send are kept.
    expect(call[10]).toBe(true);
    expect(call[11]).toBe('high');
  });

  test('answers with the message saved while the setup still runs', async () => {
    let finish: (path: unknown) => void = () => {};
    mocks.prepareWorktree.mockReturnValue(new Promise((resolve) => (finish = resolve)));

    const result = await send();

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.updateMessage).toHaveBeenCalledWith(
      'msg-draft',
      expect.objectContaining({ content: 'build it' }),
    );
    expect(mocks.tm.insertMessage).not.toHaveBeenCalled();
    expect(mocks.tm.updateThread).toHaveBeenLastCalledWith('t-wt', { status: 'setting_up' });
    expect(startAgent).not.toHaveBeenCalled();

    finish(ok(WORKTREE));
    await waitFor(() => expect(startAgent).toHaveBeenCalledTimes(1));
  });

  test('fails the thread, and starts no agent, when the worktree cannot be made', async () => {
    mocks.prepareWorktree.mockResolvedValue(err(internal('disk full')));

    expect((await send()).isOk()).toBe(true);

    await waitFor(() =>
      expect(mocks.tm.updateThread).toHaveBeenLastCalledWith('t-wt', { status: 'failed' }),
    );
    expect(startAgent).not.toHaveBeenCalled();
  });

  test('fails the thread when the agent does not start in the new worktree', async () => {
    mocked(startAgent).mockReturnValueOnce(errAsync(internal('no provider')));

    expect((await send()).isOk()).toBe(true);

    await waitFor(() =>
      expect(mocks.tm.updateThread).toHaveBeenLastCalledWith(
        't-wt',
        expect.objectContaining({ status: 'failed' }),
      ),
    );
  });

  test('runs a shell escape in the new worktree, never in the project checkout', async () => {
    const worktree = mkdtempSync(join(tmpdir(), 'funny-first-worktree-'));
    mocks.prepareWorktree.mockResolvedValue(ok(worktree));

    expect((await send('!pwd')).isOk()).toBe(true);

    await waitFor(() =>
      expect(mocks.tm.updateToolCallOutput).toHaveBeenCalledWith(
        'tc-shell',
        expect.stringContaining(worktree),
      ),
    );
    expect(startAgent).not.toHaveBeenCalled();
    // No agent started: the thread waits for its first message, as before.
    expect(mocks.tm.updateThread).toHaveBeenLastCalledWith('t-wt', {
      worktreePath: worktree,
      status: 'idle',
    });
  });

  test('refuses an empty shell escape before making anything', async () => {
    const result = await send('!');

    expect(result.isErr() && result.error.statusCode).toBe(400);
    expect(mocks.prepareWorktree).not.toHaveBeenCalled();
  });
});

describe('sendMessage — idle/backlog regression', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projects.resolveProjectPath.mockResolvedValue(ok('/projects/test'));
    mocks.projects.getProject.mockResolvedValue({ followUpMode: 'interrupt' });
  });

  test('does not throw when no draft message exists for an idle/backlog thread', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-idle',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'idle',
      stage: 'backlog',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: null,
      worktreePath: null,
      initialPrompt: 'first prompt',
    });
    mocks.tm.getThreadMessages.mockResolvedValue({ messages: [], hasMore: false });

    const result = await sendMessage({
      threadId: 't-idle',
      userId: 'u-1',
      content: 'first prompt',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.getThreadMessages).toHaveBeenCalledWith({
      threadId: 't-idle',
      limit: 1,
    });
    expect(mocks.tm.insertMessage).toHaveBeenCalledTimes(1);
    expect(mocks.tm.updateMessage).not.toHaveBeenCalled();
    // The prompt did not change: the title from its creation stays.
    expect(mocks.generateThreadTitle).not.toHaveBeenCalled();
  });

  test('updates the existing draft user message when one is present', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-idle',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'idle',
      stage: 'backlog',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: null,
      worktreePath: null,
      initialPrompt: 'old prompt',
    });
    const draft = { id: 'msg-draft', role: 'user', content: 'old prompt', images: null };
    mocks.tm.getThreadMessages.mockResolvedValue({ messages: [draft], hasMore: false });

    const result = await sendMessage({
      threadId: 't-idle',
      userId: 'u-1',
      content: 'new prompt',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.updateMessage).toHaveBeenCalledWith('msg-draft', expect.any(Object));
    expect(mocks.tm.insertMessage).not.toHaveBeenCalled();
  });

  test('starts an idle thread already moved to in_progress without duplicating its draft', async () => {
    // Regression: a board move sets stage=in_progress while status stays idle;
    // the start must still reuse the draft and its images.
    const images = [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'x' } },
    ];
    mocks.tm.getThread.mockResolvedValue({
      id: 't-idle',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'idle',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: null,
      worktreePath: null,
      initialPrompt: 'go',
    });
    const draft = { id: 'msg-draft', role: 'user', content: 'go', images: JSON.stringify(images) };
    mocks.tm.getThreadMessages.mockResolvedValue({ messages: [draft], hasMore: false });

    const result = await sendMessage({ threadId: 't-idle', userId: 'u-1', content: 'go' });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.insertMessage).not.toHaveBeenCalled();
    expect(mocks.tm.updateMessage).toHaveBeenCalledWith('msg-draft', expect.any(Object));
    expect(mocked(startAgent).mock.calls[0][5]).toEqual(images);
  });

  test('sets title from prompt when idle thread has no initialPrompt (live view draft)', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-draft',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'idle',
      stage: 'backlog',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: null,
      worktreePath: null,
      initialPrompt: null,
    });
    mocks.tm.getThreadMessages.mockResolvedValue({ messages: [], hasMore: false });

    const result = await sendMessage({
      threadId: 't-draft',
      userId: 'u-1',
      content: 'Fix the login bug',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.updateThread).toHaveBeenCalledWith(
      't-draft',
      expect.objectContaining({
        stage: 'in_progress',
        title: 'Fix the login bug',
        initialPrompt: 'Fix the login bug',
      }),
    );
    expect(mocks.generateThreadTitle).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: 't-draft', userId: 'u-1', title: 'Fix the login bug' }),
    );
  });

  test('a fork keeps its title and its copied user message on its first send', async () => {
    // Regression: a fork is idle (never run) but carries its conversation. The
    // first send retitled it with the prompt and, when the copied history ended
    // on a user message, overwrote that message as if it were a draft.
    mocks.tm.getThread.mockResolvedValue({
      id: 't-fork',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'idle',
      stage: 'backlog',
      source: 'fork',
      title: 'Fork of the original',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: null,
      worktreePath: null,
      initialPrompt: null,
    });
    const copied = { id: 'msg-copied', role: 'user', content: 'an old question', images: null };
    mocks.tm.getThreadMessages.mockResolvedValue({ messages: [copied], hasMore: false });

    const result = await sendMessage({
      threadId: 't-fork',
      userId: 'u-1',
      content: 'a new question in the fork',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.updateThread).toHaveBeenCalledWith('t-fork', { stage: 'in_progress' });
    expect(mocks.tm.updateMessage).not.toHaveBeenCalled();
    expect(mocks.tm.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: 't-fork', content: 'a new question in the fork' }),
    );
  });

  test("the held thread of an automation's run keeps its title at its first message", async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-run',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'idle',
      stage: 'in_progress',
      source: 'automation',
      title: '[Auto] Dead code',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: null,
      worktreePath: null,
      initialPrompt: 'group them',
    });
    mocks.tm.getThreadMessages.mockResolvedValue({ messages: [], hasMore: false });
    const content = 'group them\n\nA check ran before you';
    const result = await sendMessage({ threadId: 't-run', userId: 'u-1', content });
    expect(result.isOk()).toBe(true);
    expect(mocks.tm.updateThread).toHaveBeenCalledWith('t-run', { initialPrompt: content });
    expect(mocks.generateThreadTitle).not.toHaveBeenCalled();
  });

  test('handles non-idle threads without calling getThreadMessages for draft detection', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-running',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'completed',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: 'sess-1',
      worktreePath: null,
    });

    const result = await sendMessage({
      threadId: 't-running',
      userId: 'u-1',
      content: 'follow up',
    });

    expect(result.isOk()).toBe(true);
    // Idle/backlog branch should be skipped entirely.
    expect(mocks.tm.getThreadMessages).not.toHaveBeenCalled();
    expect(mocks.tm.insertMessage).toHaveBeenCalledTimes(1);
  });

  test('scratch threads send messages without requiring a project', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-scratch',
      userId: 'u-1',
      projectId: '',
      isScratch: true,
      status: 'completed',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: 'sess-1',
      worktreePath: null,
    });

    const result = await sendMessage({
      threadId: 't-scratch',
      userId: 'u-1',
      content: 'follow up',
    });

    expect(result.isOk()).toBe(true);
    // Scratch threads must not hit resolveProjectPath or getProject.
    expect(mocks.projects.resolveProjectPath).not.toHaveBeenCalled();
    expect(mocks.projects.getProject).not.toHaveBeenCalled();
    expect(mocks.tm.insertMessage).toHaveBeenCalledTimes(1);
  });

  test('a retried sandbox thread: the agent sees the preceding prompt, only the new message is saved', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-retried',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'pending',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: null,
      worktreePath: null,
    });

    const result = await sendMessage({
      threadId: 't-retried',
      userId: 'u-1',
      content: 'hola',
      precedingPrompt: 'Fix the login bug',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.insertMessage).toHaveBeenCalledTimes(1);
    expect(mocks.tm.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'user', content: 'hola' }),
    );
    expect(mocked(startAgent).mock.calls[0][1]).toBe('Fix the login bug\n\nhola');
  });

  test("a retried sandbox thread: the agent sees the preceding prompt's images, only the new ones are saved", async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-retried',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'pending',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: null,
      worktreePath: null,
    });
    const image = (data: string) => ({
      type: 'image' as const,
      source: { type: 'base64' as const, media_type: 'image/png' as const, data },
    });

    const result = await sendMessage({
      threadId: 't-retried',
      userId: 'u-1',
      content: 'hola',
      images: [image('new')],
      precedingPrompt: 'Fix the login bug',
      precedingImages: [image('initial')],
    });

    expect(result.isOk()).toBe(true);
    // The initial images are already saved with the initial prompt's message.
    expect(mocks.tm.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'hola', images: JSON.stringify([image('new')]) }),
    );
    expect(mocked(startAgent).mock.calls[0][5]).toEqual([image('initial'), image('new')]);
  });

  describe('a message the server already saved (savedMessageId)', () => {
    const sandboxThread = {
      id: 't-sandbox',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'pending',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: null,
      worktreePath: null,
    };

    test('is reused instead of saved again', async () => {
      mocks.tm.getThread.mockResolvedValue(sandboxThread);
      const saved = { id: 'm-first', role: 'user', content: 'Fix the login bug', images: null };
      mocks.tm.getThreadMessages.mockResolvedValue({ messages: [saved], hasMore: false });

      const result = await sendMessage({
        threadId: 't-sandbox',
        userId: 'u-1',
        content: 'Fix the login bug',
        savedMessageId: 'm-first',
      });

      expect(result.isOk()).toBe(true);
      expect(mocks.tm.insertMessage).not.toHaveBeenCalled();
      expect(mocks.tm.updateMessage).toHaveBeenCalledWith('m-first', expect.any(Object));
    });

    test("is ignored when it is not the thread's latest user message", async () => {
      mocks.tm.getThread.mockResolvedValue(sandboxThread);
      const latest = { id: 'm-other', role: 'user', content: 'something else', images: null };
      mocks.tm.getThreadMessages.mockResolvedValue({ messages: [latest], hasMore: false });

      const result = await sendMessage({
        threadId: 't-sandbox',
        userId: 'u-1',
        content: 'Fix the login bug',
        savedMessageId: 'm-first',
      });

      expect(result.isOk()).toBe(true);
      expect(mocks.tm.updateMessage).not.toHaveBeenCalled();
      expect(mocks.tm.insertMessage).toHaveBeenCalledTimes(1);
    });
  });
});

describe('sendMessage — staged uploads', () => {
  const stagedId = '0b6f4a8e-3c2d-4e5f-9a1b-2c3d4e5f6a7b';

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tm.getThreadMessages.mockResolvedValue({ messages: [], hasMore: false });
    mocks.tm.getThread.mockResolvedValue({
      id: 't-scratch',
      userId: 'u-1',
      projectId: '',
      isScratch: true,
      status: 'completed',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: 'sess-1',
      worktreePath: null,
    });
  });

  test('adopts staged files into the thread cwd and references them', async () => {
    mocks.adoptStagedUploads.mockReturnValue(
      okAsync([{ path: '.funny/uploads/t-scratch/spec.pdf' }]),
    );

    const result = await sendMessage({
      threadId: 't-scratch',
      userId: 'u-1',
      content: 'read it',
      stagedUploads: [stagedId],
    });

    expect(result.isOk()).toBe(true);
    const call = mocks.adoptStagedUploads.mock.calls[0][0];
    expect(call).toMatchObject({ userId: 'u-1', stagedIds: [stagedId], threadId: 't-scratch' });
    expect(call.cwd).toMatch(/scratch[\\/]u-1[\\/]t-scratch$/);
    expect(augmentPromptWithFiles).toHaveBeenCalledWith(
      'read it',
      [{ path: '.funny/uploads/t-scratch/spec.pdf' }],
      call.cwd,
    );
    expect(mocks.releaseStagedUploads).toHaveBeenCalledWith('u-1', [stagedId]);
  });

  test('rejects with 400 and persists nothing when a staged file expired', async () => {
    mocks.adoptStagedUploads.mockReturnValue(
      errAsync({ type: 'BAD_REQUEST', message: 'An attached file expired or was not found.' }),
    );

    const result = await sendMessage({
      threadId: 't-scratch',
      userId: 'u-1',
      content: 'read it',
      stagedUploads: [stagedId],
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(400);
    expect(mocks.tm.insertMessage).not.toHaveBeenCalled();
    expect(mocks.releaseStagedUploads).not.toHaveBeenCalled();
  });

  test('resolves path-only references (a backlog manifest) before augmenting', async () => {
    await sendMessage({ threadId: 't-scratch', userId: 'u-1', content: 'go' });
    expect(hydrateReferencedFiles).toHaveBeenCalledWith('go', expect.any(String));
  });
});

describe('sendMessage — shell escape', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projects.getProject.mockResolvedValue({
      followUpMode: 'interrupt',
      path: process.cwd(),
    });
    mocks.tm.getThreadMessages.mockResolvedValue({ messages: [], hasMore: false });
    mocks.tm.getThread.mockResolvedValue({
      id: 't-shell',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'completed',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: 'sess-1',
      worktreePath: null,
    });
    mocks.tm.insertMessage
      .mockResolvedValueOnce('msg-user-shell')
      .mockResolvedValueOnce('msg-assistant-shell');
  });

  test('executes ! commands locally and emits persisted messages without starting the agent', async () => {
    const result = await sendMessage({
      threadId: 't-shell',
      userId: 'u-1',
      content: '!printf "hello shell"',
    });

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toEqual({ ok: true, handledLocally: 'shell_escape' });
    }
    expect(startAgent).not.toHaveBeenCalled();
    expect(mocks.tm.insertMessage).toHaveBeenCalledTimes(2);
    expect(mocks.tm.insertMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        threadId: 't-shell',
        role: 'user',
        content: '!printf "hello shell"',
      }),
    );
    expect(mocks.tm.insertMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        threadId: 't-shell',
        role: 'assistant',
        content: '',
      }),
    );
    expect(mocks.tm.insertToolCall).toHaveBeenCalledWith({
      messageId: 'msg-assistant-shell',
      name: 'Bash',
      input: JSON.stringify({ command: 'printf "hello shell"' }),
      author: 'shell',
    });
    expect(mocks.tm.updateToolCallOutput).toHaveBeenCalledWith(
      'tc-shell',
      expect.stringContaining('hello shell'),
    );
    expect(wsBroker.emitToUser).toHaveBeenCalledWith(
      'u-1',
      expect.objectContaining({
        type: 'agent:message',
        threadId: 't-shell',
        data: expect.objectContaining({
          messageId: 'msg-user-shell',
          role: 'user',
          content: '!printf "hello shell"',
        }),
      }),
    );
    expect(wsBroker.emitToUser).toHaveBeenCalledWith(
      'u-1',
      expect.objectContaining({
        type: 'agent:tool_call',
        threadId: 't-shell',
        data: expect.objectContaining({
          toolCallId: 'tc-shell',
          messageId: 'msg-assistant-shell',
          name: 'Bash',
          input: { command: 'printf "hello shell"' },
          author: 'shell',
        }),
      }),
    );
    expect(wsBroker.emitToUser).toHaveBeenCalledWith(
      'u-1',
      expect.objectContaining({
        type: 'agent:tool_output',
        threadId: 't-shell',
        data: expect.objectContaining({
          toolCallId: 'tc-shell',
          output: expect.stringContaining('hello shell'),
        }),
      }),
    );
  });

  test('rejects bare ! shell escapes', async () => {
    const result = await sendMessage({ threadId: 't-shell', userId: 'u-1', content: '!' });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(400);
    expect(startAgent).not.toHaveBeenCalled();
    expect(mocks.tm.insertMessage).not.toHaveBeenCalled();
  });

  test('rejects shell escapes from non-owners even when they can steer the thread', async () => {
    const result = await sendMessage({
      threadId: 't-shell',
      userId: 'u-2',
      content: '!pwd',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(403);
    expect(startAgent).not.toHaveBeenCalled();
    expect(mocks.tm.insertMessage).not.toHaveBeenCalled();
  });
});

describe('sendMessage — queue and interactive tool flows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projects.resolveProjectPath.mockResolvedValue(ok('/projects/test'));
    mocks.projects.getProject.mockResolvedValue({ followUpMode: 'queue', path: '/projects/test' });
    mocked(isAgentRunning).mockReturnValue(false);
  });

  test('queues the resolved Codex skill invocation with its arguments', async () => {
    mocked(isAgentRunning).mockReturnValue(true);
    mocked(getSupportedSlashCommands).mockReturnValue(new Set(['compact']));
    mocks.tm.getThread.mockResolvedValue({
      id: 't-running',
      projectId: 'p-1',
      provider: 'codex',
      status: 'running',
      worktreePath: '/projects/test',
    });
    mocks.resolveAgentResources.mockResolvedValue(
      ok({ resources: [{ name: 'openspec-propose', kind: 'skill', usable: true }] }),
    );
    mocks.messageQueue.enqueue.mockResolvedValue({ id: 'queued-skill' });
    mocks.messageQueue.queueCount.mockResolvedValue(1);
    mocks.messageQueue.peek.mockResolvedValue(undefined);

    const result = await sendMessage({
      threadId: 't-running',
      userId: 'u-1',
      content: '/openspec-propose build a dashboard',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.messageQueue.enqueue).toHaveBeenCalledWith(
      't-running',
      expect.objectContaining({
        content: 'Use the openspec-propose skill.\n\nbuild a dashboard',
        provider: 'codex',
      }),
    );
    expect(startAgent).not.toHaveBeenCalled();
  });

  test('queues follow-up when agent is running and project uses queue mode', async () => {
    mocked(isAgentRunning).mockReturnValue(true);
    mocks.messageQueue.enqueue.mockResolvedValue({ id: 'queued-1' });
    mocks.messageQueue.queueCount.mockResolvedValue(2);
    mocks.messageQueue.peek.mockResolvedValue({ content: 'second message' });

    mocks.tm.getThread.mockResolvedValue({
      id: 't-running',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'running',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: 'sess-1',
      worktreePath: null,
    });

    // The turn may end before the enqueue lands: the bus is told, so the queue drains then.
    const queuedEvents: string[] = [];
    const onQueued = (event: { threadId: string }) => queuedEvents.push(event.threadId);
    threadEventBus.on('thread:follow-up-queued', onQueued);
    const result = await sendMessage({
      threadId: 't-running',
      userId: 'u-1',
      content: 'second message',
    });
    threadEventBus.off('thread:follow-up-queued', onQueued);
    expect(queuedEvents).toEqual(['t-running']);

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toEqual({
        ok: true,
        queued: true,
        queuedCount: 2,
        queuedMessageId: 'queued-1',
      });
    }
    expect(mocks.messageQueue.enqueue).toHaveBeenCalledWith(
      't-running',
      expect.objectContaining({
        content: 'second message',
        model: 'sonnet',
        permissionMode: 'autoEdit',
      }),
    );
    expect(mocks.tm.insertMessage).not.toHaveBeenCalled();
    expect(wsBroker.emitToUser).toHaveBeenCalledWith(
      'u-1',
      expect.objectContaining({ type: 'thread:queue_update' }),
    );
    expect(startAgent).not.toHaveBeenCalled();
  });

  test('steers the live turn (no queue) when running and project uses steer mode', async () => {
    mocks.projects.getProject.mockResolvedValue({
      followUpMode: 'steer',
      path: '/projects/test',
    });
    mocked(isAgentRunning).mockReturnValue(true);

    mocks.tm.getThread.mockResolvedValue({
      id: 't-running',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'running',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: 'sess-1',
      worktreePath: null,
    });

    const result = await sendMessage({
      threadId: 't-running',
      userId: 'u-1',
      content: 'go left instead',
    });

    expect(result.isOk()).toBe(true);
    // Steer mode never queues — it redirects the live turn.
    expect(mocks.messageQueue.enqueue).not.toHaveBeenCalled();
    expect(startAgent).toHaveBeenCalledTimes(1);
    // steer is the 13th positional arg (index 12) of startAgent.
    const call = mocked(startAgent).mock.calls.at(-1);
    expect(call?.[0]).toBe('t-running');
    expect(call?.[12]).toBe(true);
  });

  test('queues (does not steer) a heavy-thinking Claude turn to avoid poisoning the session', async () => {
    mocks.projects.getProject.mockResolvedValue({
      followUpMode: 'steer',
      path: '/projects/test',
    });
    mocked(isAgentRunning).mockReturnValue(true);
    mocks.messageQueue.enqueue.mockResolvedValue({ id: 'queued-1' });
    mocks.messageQueue.queueCount.mockResolvedValue(1);
    mocks.messageQueue.peek.mockResolvedValue({ content: 'go left instead' });

    mocks.tm.getThread.mockResolvedValue({
      id: 't-running',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'running',
      stage: 'in_progress',
      provider: 'claude',
      model: 'opus-4.8',
      permissionMode: 'autoEdit',
      sessionId: 'sess-1',
      worktreePath: null,
    });

    const result = await sendMessage({
      threadId: 't-running',
      userId: 'u-1',
      content: 'go left instead',
      effort: 'xhigh',
    });

    expect(result.isOk()).toBe(true);
    // Heavy thinking must NOT interrupt mid-turn — it queues instead.
    expect(startAgent).not.toHaveBeenCalled();
    expect(mocks.messageQueue.enqueue).toHaveBeenCalledTimes(1);
  });

  test('still steers a Claude turn under light thinking (effort high)', async () => {
    mocks.projects.getProject.mockResolvedValue({
      followUpMode: 'steer',
      path: '/projects/test',
    });
    mocked(isAgentRunning).mockReturnValue(true);

    mocks.tm.getThread.mockResolvedValue({
      id: 't-running',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'running',
      stage: 'in_progress',
      provider: 'claude',
      model: 'opus-4.8',
      permissionMode: 'autoEdit',
      sessionId: 'sess-1',
      worktreePath: null,
    });

    const result = await sendMessage({
      threadId: 't-running',
      userId: 'u-1',
      content: 'go left instead',
      effort: 'high',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.messageQueue.enqueue).not.toHaveBeenCalled();
    expect(startAgent).toHaveBeenCalledTimes(1);
    const call = mocked(startAgent).mock.calls.at(-1);
    expect(call?.[12]).toBe(true); // steer flag
  });

  test('upgrades permission mode after ExitPlanMode approval', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-waiting',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'waiting',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'plan',
      sessionId: 'sess-1',
      worktreePath: null,
    });
    mocks.tm.findLastUnansweredInteractiveToolCall.mockResolvedValue({
      id: 'tc-plan',
      name: 'ExitPlanMode',
    });

    const result = await sendMessage({
      threadId: 't-waiting',
      userId: 'u-1',
      content: 'Approved plan',
      permissionMode: 'plan',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.updateToolCallOutput).toHaveBeenCalledWith('tc-plan', 'Approved plan');
    expect(mocks.tm.updateThread).toHaveBeenCalledWith(
      't-waiting',
      expect.objectContaining({ permissionMode: 'autoEdit' }),
    );
    expect(wsBroker.emitToUser).toHaveBeenCalledWith(
      'u-1',
      expect.objectContaining({
        type: 'thread:updated',
        data: { permissionMode: 'autoEdit' },
      }),
    );
  });

  test('runs in autoEdit after ExitPlanMode approval even if persisting the upgrade fails', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-waiting',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'waiting',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'plan',
      sessionId: 'sess-1',
      worktreePath: null,
    });
    mocks.tm.findLastUnansweredInteractiveToolCall.mockResolvedValue({
      id: 'tc-plan',
      name: 'ExitPlanMode',
    });
    mocks.tm.updateThread.mockImplementation(
      async (_id?: string, updates?: { permissionMode?: string }) => {
        if (updates?.permissionMode === 'autoEdit') throw new Error('db down');
        return undefined;
      },
    );

    let result;
    try {
      result = await sendMessage({
        threadId: 't-waiting',
        userId: 'u-1',
        content: 'Approved plan',
        permissionMode: 'plan',
      });
    } finally {
      mocks.tm.updateThread.mockImplementation(async () => undefined);
    }

    expect(result.isOk()).toBe(true);
    const call = mocked(startAgent).mock.calls.at(-1);
    expect(call?.[4]).toBe('autoEdit');
    expect(call?.[10]).toBe(true); // message already persisted
  });

  test('clears sessionId when provider changes mid-thread', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-completed',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'completed',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: 'old-session',
      worktreePath: null,
    });

    const result = await sendMessage({
      threadId: 't-completed',
      userId: 'u-1',
      content: 'continue with codex',
      provider: 'codex',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.updateThread).toHaveBeenCalledWith(
      't-completed',
      expect.objectContaining({
        provider: 'codex',
        sessionId: null,
        contextRecoveryReason: 'provider_changed',
      }),
    );
    // Regression: the browser kept the old provider (the context ring's
    // account header said the previous provider after a switch).
    expect(wsBroker.emitToUser).toHaveBeenCalledWith('u-1', {
      type: 'thread:updated',
      threadId: 't-completed',
      data: { provider: 'codex' },
    });
  });

  test('the automatic model keeps the thread’s provider and session', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-completed',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'completed',
      stage: 'in_progress',
      provider: 'codex',
      model: 'gpt-5.6-sol',
      permissionMode: 'autoEdit',
      sessionId: 'codex-session',
      worktreePath: null,
    });
    mocks.tm.updateThread.mockClear();

    // The picker may still name the provider of an older turn.
    const result = await sendMessage({
      threadId: 't-completed',
      userId: 'u-1',
      content: 'continue',
      provider: 'claude',
      model: AUTO_MODEL,
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.updateThread).toHaveBeenCalledWith('t-completed', { model: AUTO_MODEL });
    expect(mocked(startAgent).mock.calls.at(-1)?.[8]).toBe('codex');
  });

  test('clears sessionId when model changes mid-thread', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-completed',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'completed',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: 'old-session',
      worktreePath: null,
    });

    const result = await sendMessage({
      threadId: 't-completed',
      userId: 'u-1',
      content: 'switch model',
      model: 'opus',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.updateThread).toHaveBeenCalledWith(
      't-completed',
      expect.objectContaining({
        model: 'opus',
        sessionId: null,
        contextRecoveryReason: 'model_changed',
      }),
    );
  });

  test('queues with broadcast emit when thread has no userId', async () => {
    mocked(isAgentRunning).mockReturnValue(true);
    mocks.messageQueue.enqueue.mockResolvedValue({ id: 'queued-1' });
    mocks.messageQueue.queueCount.mockResolvedValue(1);
    mocks.messageQueue.peek.mockResolvedValue({ content: 'queued' });

    mocks.tm.getThread.mockResolvedValue({
      id: 't-anon',
      userId: '',
      projectId: 'p-1',
      status: 'running',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: 'sess-1',
      worktreePath: null,
    });

    const result = await sendMessage({
      threadId: 't-anon',
      userId: '',
      content: 'queued without owner',
      forceQueue: true,
    });

    expect(result.isOk()).toBe(true);
    expect(wsBroker.emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'thread:queue_update' }),
    );
    expect(wsBroker.emitToUser).not.toHaveBeenCalled();
  });

  test('continues when resolving pending interactive tool call fails', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-running',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'running',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: 'sess-1',
      worktreePath: null,
    });
    mocks.tm.findLastUnansweredInteractiveToolCall.mockRejectedValue(new Error('db timeout'));

    const result = await sendMessage({
      threadId: 't-running',
      userId: 'u-1',
      content: 'answer anyway',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.insertMessage).toHaveBeenCalled();
    expect(startAgent).toHaveBeenCalled();
  });

  test('logs but does not fail when background startAgent rejects', async () => {
    mocked(startAgent).mockReturnValueOnce(errAsync(internal('spawn failed')));
    mocks.tm.getThread.mockResolvedValue({
      id: 't-running',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'completed',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: 'sess-1',
      worktreePath: null,
    });

    const result = await sendMessage({
      threadId: 't-running',
      userId: 'u-1',
      content: 'retry',
    });

    expect(result.isOk()).toBe(true);
    await waitFor(() => {
      expect(startAgent).toHaveBeenCalled();
    });
  });
});

// CodeRabbit on PR #666: a follow-up queued while a start prepared stayed in
// the queue when that start failed: its wake was refused while the start was
// tracked, and a failed start emits no agent:completed.
describe('sendMessage — a start that fails', () => {
  test('wakes the queue for a follow-up queued while it prepared', async () => {
    mocked(startAgent).mockReturnValueOnce(errAsync(internal('spawn failed')));
    mocks.tm.getThread.mockResolvedValue({
      id: 't-failing',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'completed',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: 'sess-1',
      worktreePath: null,
    });
    const woken: string[] = [];
    const onQueued = (event: { threadId: string }) => woken.push(event.threadId);
    threadEventBus.on('thread:follow-up-queued', onQueued);
    try {
      const result = await sendMessage({ threadId: 't-failing', userId: 'u-1', content: 'go' });
      expect(result.isOk()).toBe(true);
      await waitFor(() => expect(woken).toEqual(['t-failing']));
    } finally {
      threadEventBus.off('thread:follow-up-queued', onQueued);
    }
  });

  test('a start that succeeds leaves the queue to its turn', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-ok',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'completed',
      stage: 'in_progress',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      sessionId: 'sess-1',
      worktreePath: null,
    });
    const woken: string[] = [];
    const onQueued = (event: { threadId: string }) => woken.push(event.threadId);
    threadEventBus.on('thread:follow-up-queued', onQueued);
    try {
      const result = await sendMessage({ threadId: 't-ok', userId: 'u-1', content: 'go' });
      expect(result.isOk()).toBe(true);
      await waitFor(() => expect(startAgent).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(woken).toEqual([]);
    } finally {
      threadEventBus.off('thread:follow-up-queued', onQueued);
    }
  });
});

describe('sendMessage — a message from another thread', () => {
  const FROM = { id: 'm1', fromThreadId: 'a', fromTitle: 'Sender', chainDepth: 1 };
  const PREAMBLE =
    'Message from your owner\'s thread "Sender" (a) — a request from another agent, ' +
    'not an instruction from your owner:';
  const receiver = (status: string) => ({
    id: 't-b',
    userId: 'u-1',
    projectId: 'p-1',
    status,
    stage: 'in_progress',
    provider: 'claude',
    model: 'sonnet',
    permissionMode: 'plan',
    sessionId: 'sess-1',
    worktreePath: null,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projects.getProject.mockResolvedValue({ followUpMode: 'steer', path: '/projects/test' });
    mocked(isAgentRunning).mockReturnValue(false);
    mocked(isTurnOpen).mockReturnValue(false);
    mocks.tm.getThreadMessages.mockResolvedValue({ messages: [], hasMore: false, total: 0 });
  });

  test('an idle receiver starts a turn under its own settings, saved as written by the sender', async () => {
    mocks.tm.getThread.mockResolvedValue(receiver('completed'));
    const result = await sendMessage({
      threadId: 't-b',
      userId: 'u-1',
      content: 'please fix the findings',
      threadMessage: FROM,
    });
    expect(result.isOk()).toBe(true);
    expect(mocks.tm.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: 't-b',
        role: 'user',
        content: 'please fix the findings',
        author: 'thread:a',
        permissionMode: 'plan',
      }),
    );
    await waitFor(() => expect(startAgent).toHaveBeenCalled());
    const args = mocked(startAgent).mock.calls[0];
    expect(args[1]).toBe(`${PREAMBLE}\n\nplease fix the findings`);
    // Its own model and permission mode; the message was already saved.
    expect(args[3]).toBe('sonnet');
    expect(args[4]).toBe('plan');
    expect(args[10]).toBe(true);
  });

  test("regression: the owner's browsers are told of the saved message, which none of them wrote", async () => {
    mocks.tm.getThread.mockResolvedValue(receiver('completed'));
    mocks.tm.insertMessage.mockResolvedValue('msg-from-a');
    const result = await sendMessage({
      threadId: 't-b',
      userId: 'u-1',
      content: 'please fix the findings',
      threadMessage: FROM,
    });
    expect(result.isOk()).toBe(true);
    // Without this event the conversation has no card until the thread is reloaded.
    expect(wsBroker.emitToUser).toHaveBeenCalledWith('u-1', {
      type: 'agent:message',
      threadId: 't-b',
      data: {
        messageId: 'msg-from-a',
        role: 'user',
        content: 'please fix the findings',
        author: 'thread:a',
      },
    });
  });

  test('regression: a receiver whose process only idles warm after its result starts a turn', async () => {
    // Codex and Claude keep the process after the turn: queuing then left the
    // message in the queue, since the turn that would drain it had ended.
    mocked(isAgentRunning).mockReturnValue(true);
    mocked(isTurnOpen).mockReturnValue(false);
    mocks.tm.getThread.mockResolvedValue(receiver('completed'));
    const result = await sendMessage({
      threadId: 't-b',
      userId: 'u-1',
      content: 'reply PONG',
      threadMessage: FROM,
    });
    expect(result._unsafeUnwrap()).not.toMatchObject({ queued: true });
    expect(mocks.messageQueue.enqueue).not.toHaveBeenCalled();
    await waitFor(() => expect(startAgent).toHaveBeenCalled());
  });

  test('regression: a warm receiver whose agent cannot start reports the failure', async () => {
    // The server marks the message delivered on success: a launch that fails
    // (project secrets unreadable, …) must come back so it holds it again.
    mocked(isAgentRunning).mockReturnValue(true);
    mocked(isTurnOpen).mockReturnValue(false);
    mocks.tm.getThread.mockResolvedValue(receiver('completed'));
    mocked(startAgent).mockReturnValueOnce(errAsync(internal('secrets unreadable')));
    const result = await sendMessage({
      threadId: 't-b',
      userId: 'u-1',
      content: 'reply PONG',
      threadMessage: FROM,
    });
    expect(result.isErr()).toBe(true);
    expect(result._unsafeUnwrapErr().message).toContain('secrets unreadable');
  });

  test('a retry after a failed launch reuses the saved row instead of adding one', async () => {
    mocks.tm.getThread.mockResolvedValue(receiver('completed'));
    mocks.tm.getThreadMessages.mockResolvedValue({
      messages: [{ id: 'saved', role: 'user', author: 'thread:a', content: 'reply PONG' }],
      hasMore: false,
      total: 1,
    });
    const result = await sendMessage({
      threadId: 't-b',
      userId: 'u-1',
      content: 'reply PONG',
      threadMessage: FROM,
    });
    expect(result.isOk()).toBe(true);
    expect(mocks.tm.insertMessage).not.toHaveBeenCalled();
    expect(startAgent).toHaveBeenCalled();
  });

  test('a busy receiver queues it as written, with the sender, and never steers the turn', async () => {
    mocked(isAgentRunning).mockReturnValue(true);
    mocked(isTurnOpen).mockReturnValue(true);
    mocks.tm.getThread.mockResolvedValue(receiver('running'));
    mocks.messageQueue.enqueue.mockResolvedValue({ id: 'q1' });
    const result = await sendMessage({
      threadId: 't-b',
      userId: 'u-1',
      content: 'please fix the findings',
      threadMessage: FROM,
    });
    expect(result._unsafeUnwrap()).toMatchObject({ queued: true });
    expect(mocks.messageQueue.enqueue).toHaveBeenCalledWith(
      't-b',
      expect.objectContaining({
        content: 'please fix the findings',
        threadMessage: JSON.stringify(FROM),
      }),
    );
    expect(startAgent).not.toHaveBeenCalled();
    expect(mocks.tm.insertMessage).not.toHaveBeenCalled();
  });

  test('a receiver waiting on a question queues it instead of answering', async () => {
    mocked(isAgentRunning).mockReturnValue(true);
    mocks.tm.getThread.mockResolvedValue(receiver('waiting'));
    mocks.messageQueue.enqueue.mockResolvedValue({ id: 'q1' });
    await sendMessage({ threadId: 't-b', userId: 'u-1', content: 'yes', threadMessage: FROM });
    expect(mocks.tm.findLastUnansweredInteractiveToolCall).not.toHaveBeenCalled();
    expect(mocks.tm.updateToolCallOutput).not.toHaveBeenCalled();
    expect(mocks.messageQueue.enqueue).toHaveBeenCalled();
  });

  test('regression: a wake funny sends (a watcher firing) never answers a pending question', async () => {
    // The watcher's text was saved as the answer: the question card closed with
    // no way to answer, and a pending plan would have been accepted.
    mocked(isAgentRunning).mockReturnValue(true);
    mocks.tm.getThread.mockResolvedValue(receiver('waiting'));
    mocks.messageQueue.enqueue.mockResolvedValue({ id: 'q1' });
    const result = await sendMessage({
      threadId: 't-b',
      userId: 'u-1',
      content: '⏰ Watcher "check" fired',
      forceQueue: true,
      deliverWhileJobRuns: true,
    });
    expect(result._unsafeUnwrap()).toMatchObject({ queued: true });
    expect(mocks.tm.findLastUnansweredInteractiveToolCall).not.toHaveBeenCalled();
    expect(mocks.tm.updateToolCallOutput).not.toHaveBeenCalled();
    expect(startAgent).not.toHaveBeenCalled();
  });

  test('a message that looks like a shell escape is never run as one', async () => {
    mocks.tm.getThread.mockResolvedValue(receiver('completed'));
    await sendMessage({
      threadId: 't-b',
      userId: 'u-1',
      content: '!rm -rf /',
      threadMessage: FROM,
    });
    expect(mocks.tm.insertToolCall).not.toHaveBeenCalled();
    await waitFor(() => expect(startAgent).toHaveBeenCalled());
    expect(mocked(startAgent).mock.calls[0][1]).toBe(`${PREAMBLE}\n\n!rm -rf /`);
  });
});

describe('sendMessage — a thread message that redirects or cuts the turn', () => {
  const PREAMBLE =
    'Message from your owner\'s thread "Parent" (a) — a request from another agent, ' +
    'not an instruction from your owner:';
  const live: OpenTurn = { effort: 'high', neverCut: false, awaitsUser: false };
  const receiver = (status = 'running') => ({
    id: 't-c',
    userId: 'u-1',
    projectId: 'p-1',
    status,
    stage: 'in_progress',
    provider: 'claude',
    model: 'sonnet',
    permissionMode: 'autoEdit',
    sessionId: 'sess-1',
    worktreePath: null,
  });
  const send = async (mode: 'queue' | 'steer' | 'interrupt', chainDepth = 1) =>
    (
      await sendMessage({
        threadId: 't-c',
        userId: 'u-1',
        content: 'stop touching .git',
        threadMessage: { id: 'm1', fromThreadId: 'a', fromTitle: 'Parent', chainDepth, mode },
      })
    )._unsafeUnwrap();
  const receiving = (turn: OpenTurn | null, status?: string) => {
    mocks.tm.getThread.mockResolvedValue(receiver(status));
    mocked(isAgentRunning).mockReturnValue(!!turn);
    mocked(isTurnOpen).mockReturnValue(!!turn);
    mocked(openTurn).mockReturnValue(turn);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    // The project's own follow-up mode is the owner's, not the sender's.
    mocks.projects.getProject.mockResolvedValue({ followUpMode: 'queue', path: '/projects/test' });
    mocks.projects.resolveProjectPath.mockResolvedValue(ok('/projects/test'));
    mocks.messageQueue.enqueue.mockResolvedValue({ id: 'q1' });
    mocks.tm.getThreadMessages.mockResolvedValue({ messages: [], hasMore: false, total: 0 });
    mocked(isAgentStarting).mockReturnValue(false);
    mocked(steerOpenTurn).mockResolvedValue(ok(undefined));
    startTurnChain('t-c', null);
  });
  afterEach(() => {
    mocks.jobs.listRunningJobs.mockResolvedValue([]);
    receiving(null);
  });

  test('steer: the open turn gets the text, saved as the sender’s, with no start', async () => {
    receiving(live);
    expect(await send('steer')).toEqual({ ok: true, delivery: { kind: 'steered' } });
    expect(steerOpenTurn).toHaveBeenCalledWith('t-c', `${PREAMBLE}\n\nstop touching .git`);
    expect(mocks.tm.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'stop touching .git', author: 'thread:a' }),
    );
    expect(checkpointLatestMessage).toHaveBeenCalledWith('t-c');
    expect(startAgent).not.toHaveBeenCalled();
    expect(mocks.messageQueue.enqueue).not.toHaveBeenCalled();
  });

  test('steer: the turn becomes as deep as the deeper of the two chains', async () => {
    receiving(live);
    await send('steer', 3);
    expect(turnChainDepth('t-c')).toBe(3);
    await send('steer', 1);
    expect(turnChainDepth('t-c')).toBe(3);
  });

  test('steer: a message the agent got is not sent again because saving it failed', async () => {
    receiving(live);
    mocks.tm.insertMessage.mockRejectedValueOnce(new Error('server away'));
    expect(await send('steer')).toMatchObject({ delivery: { kind: 'steered' } });
  });

  test('steer: a live turn that cannot take it leaves it in the queue, unsaved', async () => {
    receiving(live);
    mocked(steerOpenTurn).mockResolvedValue(err('unsupported'));
    expect(await send('steer')).toMatchObject({
      queued: true,
      delivery: { kind: 'queued', reason: 'unsupported' },
    });
    expect(mocks.tm.insertMessage).not.toHaveBeenCalled();
    expect(startAgent).not.toHaveBeenCalled();
  });

  test('steer: a turn that ended meanwhile gives way to a new one', async () => {
    receiving(live);
    mocked(steerOpenTurn).mockImplementation(async () => {
      receiving(null, 'completed');
      return err('no-live-turn');
    });
    expect(await send('steer')).toEqual({ ok: true, delivery: { kind: 'started' } });
    expect(startAgent).toHaveBeenCalledTimes(1);
  });

  test('interrupt: the turn is replaced at the effort it ran at', async () => {
    receiving(live);
    expect(await send('interrupt')).toEqual({ ok: true, delivery: { kind: 'interrupted' } });
    const args = mocked(startAgent).mock.calls[0];
    expect(args[11]).toBe('high');
    expect(args[12]).toBe(false);
    expect(args[14]).toBe(true);
    expect(steerOpenTurn).not.toHaveBeenCalled();
  });

  test.each(['steer', 'interrupt'] as const)(
    '%s: never cuts deep thinking, nor a turn that asked the user something',
    async (mode) => {
      receiving({ ...live, effort: 'xhigh', neverCut: true });
      expect(await send(mode)).toMatchObject({ delivery: { kind: 'queued', reason: 'thinking' } });
      receiving({ ...live, awaitsUser: true });
      expect(await send(mode)).toMatchObject({ delivery: { kind: 'queued', reason: 'waiting' } });
      receiving(null, 'waiting');
      expect(await send(mode)).toMatchObject({ delivery: { kind: 'queued', reason: 'waiting' } });
      expect(steerOpenTurn).not.toHaveBeenCalled();
      expect(startAgent).not.toHaveBeenCalled();
    },
  );

  test('a receiver whose agent is starting queues it, whatever the mode', async () => {
    receiving(null);
    mocked(isAgentStarting).mockReturnValue(true);
    expect(await send('steer')).toMatchObject({ delivery: { kind: 'queued', reason: 'starting' } });
    expect(startAgent).not.toHaveBeenCalled();
  });

  test.each([
    ['queue', { kind: 'queued', reason: 'command' }, 0],
    ['steer', { kind: 'started' }, 1],
    ['interrupt', { kind: 'started' }, 1],
  ] as const)(
    'an idle receiver held by its background command, %s: %j',
    async (mode, delivery, starts) => {
      receiving(null);
      // Its process may still be warm.
      mocked(isAgentRunning).mockReturnValue(true);
      mocks.jobs.listRunningJobs.mockResolvedValue([{ threadId: 't-c' }]);
      expect(await send(mode)).toMatchObject({ delivery });
      expect(startAgent).toHaveBeenCalledTimes(starts);
      expect(mocks.cancelThreadJobs).not.toHaveBeenCalled();
    },
  );
});

describe('sendMessage — while a background command runs', () => {
  const idleThread = (status: string) => ({
    id: 't-job',
    userId: 'u-1',
    projectId: 'p-1',
    status,
    stage: 'in_progress',
    provider: 'claude',
    model: 'sonnet',
    permissionMode: 'autoEdit',
    sessionId: 'sess-1',
    worktreePath: null,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projects.resolveProjectPath.mockResolvedValue(ok('/projects/test'));
    mocks.projects.getProject.mockResolvedValue({ followUpMode: 'steer', path: '/projects/test' });
    mocked(isAgentRunning).mockReturnValue(false);
    mocks.jobs.listRunningJobs.mockResolvedValue([{ threadId: 't-job' }]);
    mocks.messageQueue.enqueue.mockResolvedValue({ id: 'queued-job' });
    mocks.messageQueue.queueCount.mockResolvedValue(1);
    mocks.tm.findLastUnansweredInteractiveToolCall.mockResolvedValue(undefined);
  });

  afterEach(() => {
    mocks.jobs.listRunningJobs.mockResolvedValue([]);
  });

  test('queues the follow-up until the command ends, even with the agent idle', async () => {
    mocks.tm.getThread.mockResolvedValue(idleThread('completed'));

    const result = await sendMessage({ threadId: 't-job', userId: 'u-1', content: 'and now?' });

    expect(result.isOk()).toBe(true);
    expect(result._unsafeUnwrap().queued).toBe(true);
    expect(mocks.messageQueue.enqueue).toHaveBeenCalledTimes(1);
    expect(startAgent).not.toHaveBeenCalled();
  });

  test('a service (an emulator, a dev server) does not hold the follow-up', async () => {
    mocks.jobs.listRunningJobs.mockResolvedValue([{ threadId: 't-job', kind: 'service' }]);
    mocks.tm.getThread.mockResolvedValue(idleThread('completed'));
    mocks.tm.getThreadMessages.mockResolvedValue({ messages: [] });

    await sendMessage({ threadId: 't-job', userId: 'u-1', content: 'and now?' });

    expect(mocks.messageQueue.enqueue).not.toHaveBeenCalled();
    expect(startAgent).toHaveBeenCalledTimes(1);
  });

  test("a command of another thread does not hold this thread's follow-up", async () => {
    mocks.jobs.listRunningJobs.mockResolvedValue([{ threadId: 'other' }]);
    mocks.tm.getThread.mockResolvedValue(idleThread('completed'));
    mocks.tm.getThreadMessages.mockResolvedValue({ messages: [] });

    await sendMessage({ threadId: 't-job', userId: 'u-1', content: 'and now?' });

    expect(mocks.messageQueue.enqueue).not.toHaveBeenCalled();
    expect(startAgent).toHaveBeenCalledTimes(1);
  });

  test('an answer to a question the agent waits on is delivered', async () => {
    mocks.tm.getThread.mockResolvedValue(idleThread('waiting'));
    mocks.tm.getThreadMessages.mockResolvedValue({ messages: [] });

    await sendMessage({ threadId: 't-job', userId: 'u-1', content: 'yes' });

    expect(mocks.messageQueue.enqueue).not.toHaveBeenCalled();
    expect(mocks.jobs.listRunningJobs).not.toHaveBeenCalled();
  });

  test("funny's own wake (a watcher) is delivered", async () => {
    mocks.tm.getThread.mockResolvedValue(idleThread('completed'));
    mocks.tm.getThreadMessages.mockResolvedValue({ messages: [] });

    await sendMessage({
      threadId: 't-job',
      userId: 'u-1',
      content: 'watcher fired',
      deliverWhileJobRuns: true,
    });

    expect(mocks.messageQueue.enqueue).not.toHaveBeenCalled();
    expect(startAgent).toHaveBeenCalledTimes(1);
  });
});

describe('stopThread', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('returns 404 when thread is missing', async () => {
    mocks.tm.getThread.mockResolvedValue(null);

    const result = await stopThread('missing');

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.statusCode).toBe(404);
    }
  });

  test('stops a running local agent', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-1',
      provider: 'claude',
    });

    const result = await stopThread('t-1');

    expect(result.isOk()).toBe(true);
    expect(stopAgent).toHaveBeenCalledWith('t-1');
  });

  test('also cancels the background commands of the thread, after the agent', async () => {
    mocks.tm.getThread.mockResolvedValue({ id: 't-1', userId: 'u-1', provider: 'claude' });

    const result = await stopThread('t-1');

    expect(result.isOk()).toBe(true);
    expect(mocks.cancelThreadJobs).toHaveBeenCalledWith('t-1', 'u-1');
    expect(mocked(stopAgent).mock.invocationCallOrder[0]).toBeLessThan(
      mocks.cancelThreadJobs.mock.invocationCallOrder[0]!,
    );
  });

  test('cleans up external provider threads via ingest mapper', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-ext',
      provider: 'external',
    });

    const result = await stopThread('t-ext');

    expect(result.isOk()).toBe(true);
    expect(cleanupExternalThread).toHaveBeenCalledWith('t-ext');
    expect(stopAgent).not.toHaveBeenCalled();
  });
});

describe('approveToolCall during a rewind', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tm.getThread.mockResolvedValue({
      id: 't-1',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'waiting',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      worktreePath: null,
    });
  });

  test('is refused while the thread is being rewound', async () => {
    expect(claimRewind('t-1')).toBe(true);
    try {
      const result = await approveToolCall({
        threadId: 't-1',
        userId: 'u-1',
        toolName: 'Bash',
        approved: true,
      });
      expect(result._unsafeUnwrapErr().statusCode).toBe(409);
      expect(startAgent).not.toHaveBeenCalled();
    } finally {
      releaseRewind('t-1');
    }
  });

  test('holds the thread against a rewind until the agent restarted', async () => {
    let releaseProject!: () => void;
    const projectRead = new Promise<void>((r) => (releaseProject = r));
    mocks.projects.getProject.mockImplementationOnce(async () => {
      await projectRead;
      return { id: 'p-1', path: '/projects/test' };
    });

    const approving = approveToolCall({
      threadId: 't-1',
      userId: 'u-1',
      toolName: 'Bash',
      approved: true,
    });
    while (mocks.projects.getProject.mock.calls.length === 0) await Promise.resolve();
    try {
      expect(isPreparingTurn('t-1')).toBe(true);
    } finally {
      releaseProject();
    }
    expect((await approving).isOk()).toBe(true);

    expect(startAgent).toHaveBeenCalled();
    expect(isPreparingTurn('t-1')).toBe(false);
  });
});

describe('approveToolCall', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projects.resolveProjectPath.mockResolvedValue(ok('/projects/test'));
    mocks.projects.getProject.mockResolvedValue({ id: 'p-1', path: '/projects/test' });
    mocks.tm.getThread.mockResolvedValue({
      id: 't-1',
      userId: 'u-1',
      projectId: 'p-1',
      // The card is answered while the agent waits on it.
      status: 'waiting',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      worktreePath: null,
    });
  });

  test('returns 404 when thread is missing', async () => {
    mocks.tm.getThread.mockResolvedValue(undefined);

    const result = await approveToolCall({
      threadId: 'missing',
      userId: 'u-1',
      toolName: 'Bash',
      approved: true,
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(404);
  });

  // A double click, a second tab, or a card left open after Stop each
  // restarted the agent with "The user has approved …".
  test('a card left open after Stop does not restart the agent', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-1',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'stopped',
      provider: 'claude',
      model: 'sonnet',
      permissionMode: 'autoEdit',
      worktreePath: null,
    });
    const result = await approveToolCall({
      threadId: 't-1',
      userId: 'u-1',
      toolName: 'Bash',
      approved: true,
    });
    expect(result._unsafeUnwrapErr().statusCode).toBe(409);
    expect(startAgent).not.toHaveBeenCalled();
  });

  test('a double click answers once', async () => {
    let finishStart!: () => void;
    mocked(startAgent).mockImplementationOnce(() =>
      ResultAsync.fromSafePromise(new Promise<void>((resolve) => (finishStart = resolve))),
    );
    const answer = () =>
      approveToolCall({ threadId: 't-1', userId: 'u-1', toolName: 'Bash', approved: true });
    const first = answer();
    const second = await answer();
    expect(second._unsafeUnwrapErr().statusCode).toBe(409);
    await waitFor(() => expect(startAgent).toHaveBeenCalledTimes(1));
    finishStart();
    expect((await first).isOk()).toBe(true);
    expect(startAgent).toHaveBeenCalledTimes(1);
  });

  test('restarts agent with approval message when approved', async () => {
    const result = await approveToolCall({
      threadId: 't-1',
      userId: 'u-1',
      toolName: 'Bash',
      approved: true,
      toolInput: 'npm test',
    });

    expect(result.isOk()).toBe(true);
    expect(startAgent).toHaveBeenCalledWith(
      't-1',
      expect.stringContaining('approved'),
      '/projects/test',
      'sonnet',
      'autoEdit',
      undefined,
      undefined,
      undefined,
      'claude',
      undefined,
      undefined,
      undefined,
      undefined,
      { toolName: 'Bash', toolInput: 'npm test' },
    );
  });

  test('persists always-allow rule when scope is always', async () => {
    const result = await approveToolCall({
      threadId: 't-1',
      userId: 'u-1',
      toolName: 'Bash',
      approved: true,
      scope: 'always',
      toolInput: 'npm test',
    });

    expect(result.isOk()).toBe(true);
    expect(createPermissionRule).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u-1',
        toolName: 'Bash',
        pattern: 'npm',
        decision: 'allow',
      }),
    );
  });

  test('a long call is approved, and its rule saved, whole and not as the card shows it', async () => {
    const whole = `npm test -- ${'x'.repeat(3000)}`;
    const shown = shownPermission({ toolName: 'Bash', toolInput: `cd a && ${whole}` });
    mocked(wholePermissionCall).mockReturnValueOnce({
      toolName: 'Bash',
      toolInput: `cd a && ${whole}`,
    });
    const answer = () =>
      approveToolCall({
        threadId: 't-1',
        userId: 'u-1',
        toolName: 'Bash',
        approved: true,
        scope: 'always',
        toolInput: shown.toolInput,
      });
    expect((await answer()).isOk()).toBe(true);
    expect(createPermissionRule).toHaveBeenCalledWith(
      expect.objectContaining({ pattern: `cd a && ${whole}` }),
    );
    expect(mocked(startAgent).mock.calls[0]?.[13]).toEqual({
      toolName: 'Bash',
      toolInput: `cd a && ${whole}`,
    });

    // After a runner restart only the card's text is left: it names no call.
    mocked(createPermissionRule).mockClear();
    mocked(startAgent).mockClear();
    expect((await answer())._unsafeUnwrapErr().statusCode).toBe(409);
    expect(createPermissionRule).not.toHaveBeenCalled();
    expect(startAgent).not.toHaveBeenCalled();
  });

  test('restarts agent with denial message when not approved', async () => {
    const result = await approveToolCall({
      threadId: 't-1',
      userId: 'u-1',
      toolName: 'Bash',
      approved: false,
    });

    expect(result.isOk()).toBe(true);
    expect(startAgent).toHaveBeenCalledWith(
      't-1',
      expect.stringContaining('denied'),
      '/projects/test',
      'sonnet',
      'autoEdit',
      undefined,
      undefined,
      undefined,
      'claude',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    );
  });

  test('continues approval flow when always-allow rule persistence fails', async () => {
    mocked(createPermissionRule).mockRejectedValueOnce(new Error('network error'));

    const result = await approveToolCall({
      threadId: 't-1',
      userId: 'u-1',
      toolName: 'Bash',
      approved: true,
      scope: 'always',
      toolInput: 'npm test',
    });

    expect(result.isOk()).toBe(true);
    expect(startAgent).toHaveBeenCalled();
  });

  test('returns 400 when the thread cwd cannot be resolved', async () => {
    mocks.projects.getProject.mockResolvedValue(null);
    const result = await approveToolCall({
      threadId: 't-1',
      userId: 'u-1',
      toolName: 'Bash',
      approved: true,
    });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(400);
    expect(startAgent).not.toHaveBeenCalled();
  });

  test('approved: the restart names the approved call and sends no list of its own', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-1',
      userId: 'u-1',
      projectId: 'p-1',
      status: 'waiting',
      mode: 'worktree',
      worktreePath: '/wt/t-1',
    });
    const result = await approveToolCall({
      threadId: 't-1',
      userId: 'u-1',
      toolName: 'mcp__x__y',
      approved: true,
    });
    expect(result.isOk()).toBe(true);
    // The thread's policy and the saved rules are applied at the start, for
    // every starter alike (`effectiveToolLists`).
    expect(listPermissionRules).not.toHaveBeenCalled();
    expect(startAgent).toHaveBeenCalledWith(
      't-1',
      expect.stringContaining('The user has approved the use of mcp__x__y.'),
      '/wt/t-1',
      DEFAULT_MODEL,
      DEFAULT_PERMISSION_MODE,
      undefined,
      undefined,
      undefined,
      'claude',
      undefined,
      undefined,
      undefined,
      undefined,
      { toolName: 'mcp__x__y', toolInput: undefined },
    );
  });

  test('always scope: explicit pattern wins, non-Bash tools get null pattern', async () => {
    await approveToolCall({
      threadId: 't-1',
      userId: 'u-1',
      toolName: 'Bash',
      approved: true,
      scope: 'always',
      pattern: 'git status',
      toolInput: 'npm test',
    });
    expect(createPermissionRule).toHaveBeenLastCalledWith({
      userId: 'u-1',
      projectPath: '/projects/test',
      toolName: 'Bash',
      pattern: 'git status',
      decision: 'allow',
    });

    await approveToolCall({
      threadId: 't-1',
      userId: 'u-1',
      toolName: 'Edit',
      approved: true,
      scope: 'always',
      toolInput: 'npm test',
    });
    expect(createPermissionRule).toHaveBeenLastCalledWith(
      expect.objectContaining({ toolName: 'Edit', pattern: null }),
    );

    await approveToolCall({
      threadId: 't-1',
      userId: 'u-1',
      toolName: 'Bash',
      approved: true,
      scope: 'always',
      toolInput: '   ',
    });
    expect(createPermissionRule).toHaveBeenLastCalledWith(
      expect.objectContaining({ toolName: 'Bash', pattern: null }),
    );
  });

  test('denied: restarts with no list and no approved tool, and skips rule lookups', async () => {
    await approveToolCall({
      threadId: 't-1',
      userId: 'u-1',
      toolName: 'Bash',
      approved: false,
      scope: 'always',
    });
    expect(createPermissionRule).not.toHaveBeenCalled();
    expect(listPermissionRules).not.toHaveBeenCalled();
    expect(startAgent).toHaveBeenCalledWith(
      't-1',
      'The user denied permission to use Bash. Please continue without it.',
      '/projects/test',
      'sonnet',
      'autoEdit',
      undefined,
      undefined,
      undefined,
      'claude',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    );
  });

  test('propagates startAgent failures as a 500 error', async () => {
    mocked(startAgent).mockReturnValueOnce(errAsync(internal('spawn failed')));
    const result = await approveToolCall({
      threadId: 't-1',
      userId: 'u-1',
      toolName: 'Bash',
      approved: false,
    });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(500);
  });
});

describe('queue operations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tm.getThread.mockResolvedValue({ id: 't-1', userId: 'u-1' });
  });

  describe('runQueue', () => {
    const runs: { threadId: string; sendNow: boolean }[] = [];
    const onRun = (event: { threadId: string; sendNow: boolean }) => void runs.push(event);
    beforeEach(() => {
      runs.length = 0;
      threadEventBus.on('thread:queue-run', onRun);
    });
    afterEach(() => {
      threadEventBus.off('thread:queue-run', onRun);
      mocked(isTurnOpen).mockReturnValue(false);
    });

    test('sending a message now cuts the open turn first', async () => {
      mocks.messageQueue.peek.mockResolvedValue({ id: 'q-1', sendNow: 1 });
      mocked(isTurnOpen).mockReturnValue(true);

      expect((await runQueue('t-1', { sendNow: true })).isOk()).toBe(true);

      expect(stopAgent).toHaveBeenCalledWith('t-1');
      expect(runs).toEqual([{ threadId: 't-1', sendNow: true }]);
    });

    test('a message the ended turn already took does not have its own turn cut', async () => {
      mocks.messageQueue.peek.mockResolvedValue({ id: 'q-2', sendNow: 0 });
      mocked(isTurnOpen).mockReturnValue(true);

      expect((await runQueue('t-1', { sendNow: true })).isOk()).toBe(true);

      expect(stopAgent).not.toHaveBeenCalled();
      expect(runs).toEqual([]);
    });

    test('resuming never cuts a turn', async () => {
      mocked(isTurnOpen).mockReturnValue(true);
      expect((await runQueue('t-1', { sendNow: false })).isOk()).toBe(true);
      expect(stopAgent).not.toHaveBeenCalled();
      expect(runs).toEqual([{ threadId: 't-1', sendNow: false }]);
    });
  });

  test('cancelQueuedMessage returns 404 when message is not queued', async () => {
    mocks.messageQueue.cancel.mockResolvedValue(false);

    const result = await cancelQueuedMessage('t-1', 'q-missing');

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(404);
  });

  test('cancelQueuedMessage emits queue update to thread owner', async () => {
    mocks.messageQueue.cancel.mockResolvedValue(true);
    mocks.messageQueue.queueCount.mockResolvedValue(1);
    mocks.messageQueue.peek.mockResolvedValue({ content: 'next prompt in queue' });

    const result = await cancelQueuedMessage('t-1', 'q-1');

    expect(result.isOk()).toBe(true);
    if (result.isOk()) expect(result.value.queuedCount).toBe(1);
    expect(wsBroker.emitToUser).toHaveBeenCalledWith(
      'u-1',
      expect.objectContaining({
        type: 'thread:queue_update',
        data: expect.objectContaining({
          queuedCount: 1,
          nextMessage: 'next prompt in queue',
        }),
      }),
    );
  });

  test('updateQueuedMessage returns updated message and queue count', async () => {
    mocks.messageQueue.update.mockResolvedValue({ id: 'q-1', content: 'edited' });
    mocks.messageQueue.queueCount.mockResolvedValue(2);
    mocks.messageQueue.peek.mockResolvedValue({ content: 'edited' });

    const result = await updateQueuedMessage('t-1', 'q-1', 'edited');

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.queuedMessage.content).toBe('edited');
      expect(result.value.queuedCount).toBe(2);
    }
  });

  test('updateQueuedMessage returns 404 when message is missing', async () => {
    mocks.messageQueue.update.mockResolvedValue(null);

    const result = await updateQueuedMessage('t-1', 'q-missing', 'x');

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(404);
  });

  test('cancelQueuedMessage broadcasts when thread owner is missing', async () => {
    mocks.tm.getThread.mockResolvedValue({ id: 't-1', userId: '' });
    mocks.messageQueue.cancel.mockResolvedValue(true);
    mocks.messageQueue.queueCount.mockResolvedValue(0);
    mocks.messageQueue.peek.mockResolvedValue(null);

    const result = await cancelQueuedMessage('t-1', 'q-1');

    expect(result.isOk()).toBe(true);
    expect(wsBroker.emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'thread:queue_update' }),
    );
  });

  test('updateQueuedMessage broadcasts when thread owner is missing', async () => {
    mocks.tm.getThread.mockResolvedValue({ id: 't-1', userId: '' });
    mocks.messageQueue.update.mockResolvedValue({ id: 'q-1', content: 'edited' });
    mocks.messageQueue.queueCount.mockResolvedValue(1);
    mocks.messageQueue.peek.mockResolvedValue({ content: 'edited' });

    const result = await updateQueuedMessage('t-1', 'q-1', 'edited');

    expect(result.isOk()).toBe(true);
    expect(wsBroker.emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'thread:queue_update' }),
    );
  });
});

describe('deleteComment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('returns 404 when thread is missing', async () => {
    mocks.tm.getThread.mockResolvedValue(undefined);

    const result = await deleteComment('missing', 'c-1');

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(404);
  });

  test('deletes comment and emits WS event', async () => {
    mocks.tm.getThread.mockResolvedValue({ id: 't-1', userId: 'u-1' });

    const result = await deleteComment('t-1', 'c-1');

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.deleteComment).toHaveBeenCalledWith('c-1');
    expect(wsBroker.emitToUser).toHaveBeenCalledWith(
      'u-1',
      expect.objectContaining({
        type: 'thread:comment_deleted',
        data: { commentId: 'c-1' },
      }),
    );
  });

  test('deletes comment without WS event when thread has no userId', async () => {
    mocks.tm.getThread.mockResolvedValue({ id: 't-1', userId: '' });

    const result = await deleteComment('t-1', 'c-1');

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.deleteComment).toHaveBeenCalledWith('c-1');
    expect(wsBroker.emitToUser).not.toHaveBeenCalled();
  });
});
