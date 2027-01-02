import { describe, test, expect, vi, beforeEach, afterEach, mock, onTestFinished } from 'bun:test';

import type { IAgentProcess, ProcessOptionsSnapshot, StartAgentOptions } from '@funny/core/agents';
import type { Project } from '@funny/shared';
import type { DomainError } from '@funny/shared/errors';
import { mocked } from '@funny/test-kit';
import { err, ok, type Result } from 'neverthrow';

import type {
  LaunchEnvironment,
  LaunchEnvironmentRequest,
  LaunchTooling,
  LaunchToolingRequest,
} from '../../services/agent-startup/launch-inputs.js';

/** What the start loads, as a fake loader returns it: nothing to add by default. */
/** The lists of a Default thread whose owner allows every standard tool. */
const DEFAULT_TOOLS: LaunchTooling['tools'] = {
  policy: 'default',
  allowedTools: ['Read', 'Edit', 'Bash'],
  disallowedTools: [],
};

const noEnvironment: LaunchEnvironment = {
  readOnly: null,
  secrets: [],
  secretFileValues: [],
  secretFiles: [],
  baseEnv: undefined,
  factoryGit: null,
  sparseExcluded: [],
  worktreePorts: [],
};

/** A failed start is an `Err` carrying the cause, never a rejection (#230). */
function expectStartFailed(result: Result<void, DomainError>, message: string) {
  expect(result.isErr()).toBe(true);
  if (result.isErr()) expect(result.error.message).toContain(message);
}

const mocks = (() => ({
  orchestrator: {
    startAgent: vi.fn(async (_opts: StartAgentOptions) => undefined),
    stopAgent: vi.fn(async () => undefined),
    stopAll: vi.fn(async (): Promise<string[]> => []),
    isRunning: vi.fn(() => false),
    cleanupThread: vi.fn(),
    adoptProcess: vi.fn(),
    extractActiveAgentSnapshot: vi.fn(() => ({
      agents: new Map<string, IAgentProcess>(),
      resultReceived: new Set<string>(),
      lastActivityAt: new Map<string, number>(),
      lastOptions: new Map<string, ProcessOptionsSnapshot>(),
    })),
  },
  threadManager: {
    getThread: vi.fn(),
    getThreadWithMessages: vi.fn(),
    updateThread: vi.fn(async () => undefined),
    insertMessage: vi.fn(async () => 'msg-1'),
  },
  state: {
    clearRunState: vi.fn(),
    cleanupThread: vi.fn(),
    threadUserIds: new Map<string, string>(),
    runDiffBaselines: new Map(),
  },
  eventRouter: {
    expireStructuredPermission: vi.fn(async (_threadId: string) => false),
    emitWSToUser: vi.fn(),
    clearQueue: vi.fn(),
    destroy: vi.fn(),
    interruptForShutdown: vi.fn(async (_threadId: string) => undefined),
  },
  recoverThreadContext: vi.fn(
    async ({
      prompt,
      thread,
    }: {
      prompt: string;
      thread?: { sessionId?: string | null } | null;
    }) => ({
      effectivePrompt: prompt,
      effectiveSessionId: thread?.sessionId ?? undefined,
      needsRecovery: false,
    }),
  ),
  launchInputs: {
    loadTooling: vi.fn(async (_request: LaunchToolingRequest): Promise<LaunchTooling> => ({
      profile: { profile: null, env: {} },
      tooling: {},
      tools: DEFAULT_TOOLS,
    })),
    loadEnvironment: vi.fn(
      async (_request: LaunchEnvironmentRequest): Promise<LaunchEnvironment> => noEnvironment,
    ),
  },
  resolveThreadCwd: vi.fn(),
  mkdirSync: vi.fn(),
  spanEnd: vi.fn(),
  startSpan: vi.fn(),
  clearThreadTrace: vi.fn(),
  setThreadTrace: vi.fn(),
  metric: vi.fn(),
  getProject: vi.fn(),
  threadEventBusEmit: vi.fn(),
  threadEventBusOn: vi.fn(),
  syncClaudeProjectAssets: vi.fn(),
  captureGitCheckpoint: vi.fn(async (..._args: unknown[]) => undefined),
}))();

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

mock.module('../../lib/telemetry.js', () => ({
  startSpan: (...args: unknown[]) => mocks.startSpan(...args),
  clearThreadTrace: (...args: unknown[]) => mocks.clearThreadTrace(...args),
  setThreadTrace: (...args: unknown[]) => mocks.setThreadTrace(...args),
  metric: (...args: unknown[]) => mocks.metric(...args),
}));

mock.module('node:fs', () => ({
  mkdirSync: (...args: unknown[]) => mocks.mkdirSync(...args),
}));

mock.module('@funny/core/ports', () => ({
  portVariables: () => ({}),
  readWorktreePorts: () => [],
  worktreePortEnv: () => ({}),
  syncClaudeProjectAssets: (...args: unknown[]) => mocks.syncClaudeProjectAssets(...args),
}));

mock.module('../../services/agent-startup/recover-context.js', () => ({
  recoverThreadContext: (opts: any) => mocks.recoverThreadContext(opts),
}));

mock.module('../../services/assets-dir.js', () => ({
  usableAssetsDir: (userId: string) => `/tmp/funny-${userId}`,
}));
const actualThreadContext = { ...(await import('../../services/thread-context.js')) };
mock.module('../../services/thread-context.js', () => ({
  ...actualThreadContext,
  resolveThreadCwd: (...args: unknown[]) => mocks.resolveThreadCwd(...args),
}));

mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({
    projects: { getProject: mocks.getProject },
  }),
}));

mock.module('../../services/thread-event-bus.js', () => ({
  threadEventBus: {
    emit: (...args: unknown[]) => mocks.threadEventBusEmit(...args),
    on: (...args: unknown[]) => mocks.threadEventBusOn(...args),
    off: vi.fn(),
  },
}));

mock.module('../../services/git-checkpoints.js', () => ({
  captureGitCheckpoint: (...args: unknown[]) => mocks.captureGitCheckpoint(...args),
}));

import { AgentOrchestrator } from '@funny/core/agents';

import { log } from '../../lib/logger.js';
import { AgentEventRouter } from '../../services/agent-event-router.js';
import { AgentLifecycleManager } from '../../services/agent-lifecycle.js';
import {
  grantAgentMcpHttp,
  hasAgentMcpHttpGrant,
  stopAgentMcpHttp,
} from '../../services/agent-mcp-http.js';
import { AgentMessageHandler } from '../../services/agent-message-handler.js';
import { AgentStateTracker } from '../../services/agent-state.js';
import type { RuntimeThreadRecord } from '../../services/server-interfaces.js';
import { scratchPathFor } from '../../services/thread-context.js';
import { claimRewind, releaseRewind } from '../../services/thread-service/rewind-claims.js';
import { cleanupThreadActor } from '../../services/thread-status-machine.js';
import { reserveForRemoval } from '../../services/worktree-reservations.js';
import { expectDefined, FakeAgentProcess, stubMethods } from '../helpers/builders-agents.js';
import {
  clearGlobal,
  createThreadManagerFake,
  createWsBrokerFake,
  readGlobal,
  writeGlobal,
} from '../helpers/builders.js';

/** The orchestrator of the last `createManager()`, for tests that emit its events. */
let lastOrchestrator: AgentOrchestrator | undefined;

/** Real collaborators whose methods the tests observe are replaced by `mocks`. */
function createManager(): AgentLifecycleManager {
  const orchestrator = stubMethods(
    new AgentOrchestrator({
      create: () => {
        throw new Error('the orchestrator is stubbed; no process is spawned');
      },
    }),
    mocks.orchestrator,
  );
  lastOrchestrator = orchestrator;
  const threadManager = createThreadManagerFake(mocks.threadManager);
  const state = stubMethods(new AgentStateTracker(), mocks.state);
  const wsBroker = createWsBrokerFake();
  const eventRouter = stubMethods(
    new AgentEventRouter(
      orchestrator,
      state,
      new AgentMessageHandler(state, threadManager, wsBroker),
      threadManager,
      wsBroker,
    ),
    mocks.eventRouter,
  );
  return new AgentLifecycleManager(
    orchestrator,
    threadManager,
    state,
    eventRouter,
    mocks.launchInputs,
  );
}

function lastStartAgentCall(): StartAgentOptions {
  return expectDefined(mocks.orchestrator.startAgent.mock.calls.at(-1)?.[0]);
}

function seedProjectThread(
  overrides: Partial<RuntimeThreadRecord> = {},
  projectOverrides: Partial<Project> = {},
) {
  const threadId = overrides.id ?? 'thread-1';
  const thread = {
    id: threadId,
    userId: 'user-1',
    projectId: 'proj-1',
    status: 'pending',
    mode: 'local',
    sessionId: null,
    cost: 0,
    ...overrides,
  };
  mocks.threadManager.getThread.mockResolvedValue(thread);
  mocks.getProject.mockResolvedValue({
    id: 'proj-1',
    path: '/tmp/repo',
    systemPrompt: null,
    ...projectOverrides,
  });
  mocks.resolveThreadCwd.mockImplementation((_thread, project: { path: string } | null) =>
    ok(project?.path ?? '/tmp/repo'),
  );
  return thread;
}

async function startWithStatus(
  status: string,
  overrides: Partial<RuntimeThreadRecord> = {},
  provider: 'claude' | 'gemini' | 'codex' = 'claude',
  projectOverrides: Partial<Project> = {},
) {
  const threadId = overrides.id ?? `thread-${status}-${provider}`;
  cleanupThreadActor(threadId);
  seedProjectThread({ id: threadId, status, ...overrides }, projectOverrides);
  const manager = createManager();
  await manager.startAgent(
    threadId,
    'hello',
    '/tmp/repo',
    'sonnet',
    'autoEdit',
    undefined,
    undefined,
    undefined,
    provider,
  );
  return lastStartAgentCall();
}

describe('AgentLifecycleManager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanupThreadActor('thread-1');
    clearGlobal('__funnyActiveAgentSnapshot');
    clearGlobal('__funnyActiveAgents');
    mocks.orchestrator.startAgent.mockResolvedValue(undefined);
    mocks.launchInputs.loadTooling.mockResolvedValue({
      profile: { profile: null, env: {} },
      tooling: {},
      tools: DEFAULT_TOOLS,
    });
    mocks.launchInputs.loadEnvironment.mockResolvedValue(noEnvironment);
    mocks.startSpan.mockReturnValue({
      traceId: 'trace-1',
      spanId: 'span-1',
      end: mocks.spanEnd,
    });
    mocks.resolveThreadCwd.mockImplementation((_thread, project: { path: string } | null) =>
      ok(project?.path ?? '/tmp/repo'),
    );
  });

  afterEach(() => {
    clearGlobal('__funnyActiveAgentSnapshot');
    clearGlobal('__funnyActiveAgents');
  });

  describe('endRunSpan', () => {
    test('ends an active span, clears trace, and updates gauge metric', () => {
      const manager = createManager();
      manager.getRunSpans().set('thread-1', {
        traceId: 'trace-1',
        spanId: 'span-1',
        name: 'agent.run',
        attributes: {},
        durationMs: 0,
        end: mocks.spanEnd,
      });

      manager.endRunSpan('thread-1', 'error', 'boom');

      expect(mocks.spanEnd).toHaveBeenCalledWith('error', 'boom');
      expect(manager.getRunSpans().has('thread-1')).toBe(false);
      expect(mocks.clearThreadTrace).toHaveBeenCalledWith('thread-1');
      expect(mocks.metric).toHaveBeenCalledWith('agents.running', 0, { unit: '1', type: 'gauge' });
    });

    test('still clears trace when no span is registered', () => {
      const manager = createManager();

      manager.endRunSpan('missing-thread', 'ok');

      expect(mocks.spanEnd).not.toHaveBeenCalled();
      expect(mocks.clearThreadTrace).toHaveBeenCalledWith('missing-thread');
    });
  });

  describe('startAgent — cold path recovery', () => {
    test('marks process_lost when non-claude provider resumes a stale session', async () => {
      seedProjectThread({
        status: 'completed',
        sessionId: 'sess-stale',
      });
      mocks.orchestrator.isRunning.mockReturnValue(false);

      const manager = createManager();
      await manager.startAgent(
        'thread-1',
        'follow up',
        '/tmp/repo',
        'sonnet',
        'autoEdit',
        undefined,
        undefined,
        undefined,
        'gemini',
      );

      expect(mocks.threadManager.updateThread).toHaveBeenCalledWith(
        'thread-1',
        expect.objectContaining({ contextRecoveryReason: 'process_lost' }),
      );
      expect(mocks.orchestrator.startAgent).toHaveBeenCalled();
    });

    test('skips cold-path recovery for claude provider with existing session', async () => {
      seedProjectThread({
        status: 'completed',
        sessionId: 'sess-claude',
      });
      mocks.orchestrator.isRunning.mockReturnValue(false);

      const manager = createManager();
      await manager.startAgent(
        'thread-1',
        'follow up',
        '/tmp/repo',
        'sonnet',
        'autoEdit',
        undefined,
        undefined,
        undefined,
        'claude',
      );

      expect(mocks.threadManager.updateThread).not.toHaveBeenCalledWith(
        'thread-1',
        expect.objectContaining({ contextRecoveryReason: 'process_lost' }),
      );
    });

    test('skips cold-path recovery for antigravity provider with existing session', async () => {
      seedProjectThread({
        status: 'completed',
        sessionId: 'sess-antigravity',
      });
      mocks.orchestrator.isRunning.mockReturnValue(false);

      const manager = createManager();
      await manager.startAgent(
        'thread-1',
        'follow up',
        '/tmp/repo',
        'default',
        'autoEdit',
        undefined,
        undefined,
        undefined,
        'antigravity',
      );

      expect(mocks.threadManager.updateThread).not.toHaveBeenCalledWith(
        'thread-1',
        expect.objectContaining({ contextRecoveryReason: 'process_lost' }),
      );
    });

    test('skips cold-path recovery for codex provider with existing session', async () => {
      seedProjectThread({
        status: 'completed',
        sessionId: 'sess-codex',
      });
      mocks.orchestrator.isRunning.mockReturnValue(false);

      const manager = createManager();
      await manager.startAgent(
        'thread-1',
        'follow up',
        '/tmp/repo',
        'gpt-5.6-sol',
        'autoEdit',
        undefined,
        undefined,
        undefined,
        'codex',
      );

      expect(mocks.threadManager.updateThread).not.toHaveBeenCalledWith(
        'thread-1',
        expect.objectContaining({ contextRecoveryReason: 'process_lost' }),
      );
    });
  });

  // openspec thread-message-steer: a message from another thread joins or cuts it.
  describe('the open turn', () => {
    test('has the live process’s effort, and says when it waits on the user', () => {
      const manager = createManager();
      const orchestrator = expectDefined(lastOrchestrator);
      const liveTurn = vi.spyOn(orchestrator, 'liveTurn');
      liveTurn.mockReturnValue(null);
      expect(manager.openTurn('thread-1')).toBeNull();
      liveTurn.mockReturnValue({ effort: 'max', neverCut: true });
      expect(manager.openTurn('thread-1')).toEqual({
        effort: 'max',
        neverCut: true,
        awaitsUser: false,
      });
    });

    test('is redirected without starting anything', async () => {
      const manager = createManager();
      const steer = vi.spyOn(expectDefined(lastOrchestrator), 'steerLiveTurn');
      steer.mockResolvedValue(ok(undefined));
      expect((await manager.steerOpenTurn('thread-1', 'stop that')).isOk()).toBe(true);
      expect(steer).toHaveBeenCalledWith('thread-1', 'stop that');
      expect(mocks.orchestrator.startAgent).not.toHaveBeenCalled();
      expect(mocks.threadManager.updateThread).not.toHaveBeenCalled();
    });

    test('a message for a thread that is gone takes no checkpoint', async () => {
      const manager = createManager();
      mocks.threadManager.getThread.mockResolvedValue(undefined);
      await manager.checkpointLatestMessage('thread-1');
      expect(mocks.captureGitCheckpoint).not.toHaveBeenCalled();
    });
  });

  describe('startAgent — sandbox threads', () => {
    const start = () =>
      createManager().startAgent(
        'thread-1',
        'text the sandbox chose',
        '/tmp/repo',
        'default',
        'autoEdit',
        undefined,
        undefined,
        undefined,
        'claude',
      );
    afterEach(() => {
      delete process.env.FUNNY_LLM_PROXY_TOKEN;
    });

    test('are refused on a host runner, which writes nothing on the thread', async () => {
      seedProjectThread({ status: 'completed', runtime: 'sandbox' });
      expectStartFailed(await start(), 'runs in its own sandbox');
      expect(mocks.orchestrator.startAgent).not.toHaveBeenCalled();
      expect(mocks.threadManager.updateThread).not.toHaveBeenCalled();
      expect(mocks.threadManager.insertMessage).not.toHaveBeenCalled();
    });

    test('start on their sandbox runner', async () => {
      process.env.FUNNY_LLM_PROXY_TOKEN = 'tok';
      seedProjectThread({ status: 'completed', runtime: 'sandbox' });
      expect((await start()).isOk()).toBe(true);
      expect(mocks.orchestrator.startAgent).toHaveBeenCalledTimes(1);
    });
  });

  describe('startAgent — scratch threads', () => {
    test('creates scratch directory and skips project MCP loading', async () => {
      const scratchCwd = scratchPathFor('user-1', 'scratch-1');
      mocks.threadManager.getThread.mockResolvedValue({
        id: 'scratch-1',
        userId: 'user-1',
        projectId: '',
        isScratch: true,
        status: 'pending',
        mode: 'local',
        sessionId: null,
        cost: 0,
      });
      mocks.getProject.mockResolvedValue(null);
      mocks.resolveThreadCwd.mockReturnValue(ok(scratchCwd));

      const manager = createManager();
      await manager.startAgent('scratch-1', 'try regex', '/ignored', 'sonnet');

      expect(mocks.mkdirSync).toHaveBeenCalledWith(scratchCwd, { recursive: true });
      expect(mocks.launchInputs.loadTooling).toHaveBeenCalledWith(
        expect.objectContaining({ projectPath: undefined, cwd: scratchCwd }),
      );
      // No git in a scratch thread: no rewind checkpoint either.
      expect(mocks.captureGitCheckpoint).not.toHaveBeenCalled();
      expect(mocks.orchestrator.startAgent).toHaveBeenCalledWith(
        expect.objectContaining({ cwd: scratchCwd }),
      );
      expect(mocks.threadEventBusEmit).toHaveBeenCalledWith(
        'agent:started',
        expect.objectContaining({ threadId: 'scratch-1', cwd: scratchCwd }),
      );
    });

    test('fails scratch start when mkdirSync throws', async () => {
      const scratchCwd = scratchPathFor('user-1', 'scratch-2');
      mocks.threadManager.getThread.mockResolvedValue({
        id: 'scratch-2',
        userId: 'user-1',
        isScratch: true,
        status: 'pending',
        mode: 'local',
        sessionId: null,
        cost: 0,
      });
      mocks.resolveThreadCwd.mockReturnValue(ok(scratchCwd));
      mocks.mkdirSync.mockImplementation(() => {
        throw new Error('permission denied');
      });

      const manager = createManager();

      expectStartFailed(
        await manager.startAgent('scratch-2', 'hello', '/ignored'),
        'permission denied',
      );
      expect(mocks.orchestrator.startAgent).not.toHaveBeenCalled();
      // The workspace-prep throw must not leave the thread `running` (#195).
      expect(mocks.threadManager.updateThread).toHaveBeenCalledWith(
        'scratch-2',
        expect.objectContaining({ status: 'failed' }),
      );
    });
  });

  describe('startAgent — agent execution profile', () => {
    test('records the profile the run uses on the thread', async () => {
      mocks.launchInputs.loadTooling.mockResolvedValue({
        profile: {
          profile: { id: 'profile-1', name: 'Work', provider: 'claude' },
          env: { CLAUDE_CONFIG_DIR: '/tmp/claude-work' },
        },
        tooling: {},
        tools: DEFAULT_TOOLS,
      });

      const call = await startWithStatus('pending', { id: 'thread-profile-match' }, 'claude');

      expect(call.env).toEqual({ CLAUDE_CONFIG_DIR: '/tmp/claude-work' });
      expect(mocks.threadManager.updateThread).toHaveBeenCalledWith('thread-profile-match', {
        agentProfileId: 'profile-1',
        agentProfileName: 'Work',
        agentProfileProvider: 'claude',
      });
    });

    test('clears the recorded profile when none applies', async () => {
      await startWithStatus('pending', { id: 'thread-profile-none' }, 'gemini');

      expect(mocks.threadManager.updateThread).toHaveBeenCalledWith('thread-profile-none', {
        agentProfileId: null,
        agentProfileName: null,
        agentProfileProvider: null,
      });
    });
  });

  describe('startAgent — launch inputs reach the agent', () => {
    const FUNNY_MCP = { funny: { type: 'http' as const, url: 'http://mcp/funny' } };
    // How each input becomes an option is agent-startup-launch-plan.test.ts;
    // this case only checks the manager hands over what it loaded and planned.
    test('loads with the thread, cwd and assets dir, and passes the plan to the orchestrator', async () => {
      seedProjectThread({ mode: 'worktree', worktreePath: '/tmp/repo/.worktrees/feature' });
      mocks.resolveThreadCwd.mockReturnValue(ok('/tmp/repo/.worktrees/feature'));
      mocks.launchInputs.loadTooling.mockResolvedValue({
        profile: { profile: null, env: {} },
        tooling: { disallowedTools: ['Bash'], mcpServers: FUNNY_MCP },
        tools: DEFAULT_TOOLS,
      });
      mocks.launchInputs.loadEnvironment.mockResolvedValue({
        readOnly: null,
        secrets: [{ name: 'DATABASE_URL', value: 'postgres://project' }],
        secretFileValues: [],
        secretFiles: [],
        baseEnv: { GIT_AUTHOR_NAME: 'Ada' },
        factoryGit: null,
        sparseExcluded: [],
        worktreePorts: [],
      });
      const manager = createManager();

      await manager.startAgent('thread-1', 'hello', '/tmp/repo', 'sonnet', 'autoEdit');

      const cwd = '/tmp/repo/.worktrees/feature';
      expect(mocks.launchInputs.loadTooling).toHaveBeenCalledWith(
        expect.objectContaining({ threadId: 'thread-1', projectPath: '/tmp/repo', cwd }),
      );
      expect(mocks.launchInputs.loadEnvironment).toHaveBeenCalledWith(
        expect.objectContaining({
          threadId: 'thread-1',
          cwd,
          provider: 'claude',
          assetsDir: expect.any(String),
        }),
      );
      const call = lastStartAgentCall();
      expect(call.env).toEqual({ DATABASE_URL: 'postgres://project', GIT_AUTHOR_NAME: 'Ada' });
      expect(call.disallowedTools).toEqual(['Bash']);
      expect(call.mcpServers).toEqual(FUNNY_MCP);
      expect(call.permissionRuleLookup).toBeDefined();
      expect(call.bypassExecutor).toBeDefined();
    });

    // agent-secret-access: a follow-up is a new start, so a secret saved from a
    // secret request card reaches the agent's environment and system prompt.
    test('every start loads the secrets again: the next one sees a secret saved meanwhile', async () => {
      seedProjectThread();
      const environment = (secrets: { name: string; value: string; description?: string }[]) => ({
        readOnly: null,
        secrets,
        secretFileValues: [],
        secretFiles: [],
        baseEnv: undefined,
        factoryGit: null,
        sparseExcluded: [],
        worktreePorts: [],
      });
      mocks.launchInputs.loadEnvironment
        .mockResolvedValueOnce(environment([]))
        .mockResolvedValueOnce(
          environment([{ name: 'STRIPE_KEY', value: 'sk_test_123456', description: 'Billing' }]),
        );
      const manager = createManager();

      await manager.startAgent('thread-1', 'hello', '/tmp/repo');
      expect(lastStartAgentCall().env?.STRIPE_KEY).toBeUndefined();
      expect(lastStartAgentCall().systemPrefix ?? '').not.toContain('STRIPE_KEY');

      await manager.startAgent('thread-1', 'the secret was saved', '/tmp/repo');
      const call = lastStartAgentCall();
      expect(mocks.launchInputs.loadEnvironment).toHaveBeenCalledTimes(2);
      expect(call.env?.STRIPE_KEY).toBe('sk_test_123456');
      expect(call.systemPrefix).toContain('- STRIPE_KEY: Billing');
      expect(call.systemPrefix).not.toContain('sk_test_123456');
    });

    test('a thread with no user gets no permission-rule lookup', async () => {
      cleanupThreadActor('thread-no-user');
      seedProjectThread({ id: 'thread-no-user', userId: undefined });

      await createManager().startAgent('thread-no-user', 'hello', '/tmp/repo');

      const call = lastStartAgentCall();
      expect(call.env).toBeUndefined();
      expect(call.permissionRuleLookup).toBeUndefined();
    });
  });

  describe('startAgent — Git checkpoints', () => {
    test('captures a Git checkpoint for the newest user message before Codex starts', async () => {
      const thread = seedProjectThread();
      mocks.threadManager.getThreadWithMessages.mockResolvedValue({
        ...thread,
        messages: [
          { id: 'user-1', role: 'user' },
          { id: 'assistant-1', role: 'assistant' },
          { id: 'user-2', role: 'user' },
        ],
      });

      const manager = createManager();
      await manager.startAgent(
        'thread-1',
        'follow up',
        '/tmp/repo',
        'gpt-5.6-sol',
        'autoEdit',
        undefined,
        undefined,
        undefined,
        'codex',
      );

      expect(mocks.captureGitCheckpoint).toHaveBeenCalledWith({
        threadId: 'thread-1',
        messageId: 'user-2',
        cwd: '/tmp/repo',
      });
      expect(mocks.threadManager.updateThread).toHaveBeenCalledWith('thread-1', {
        fileCheckpointingEnabled: 1,
      });
    });

    test('reads one message and checkpoints the latest user message the answer carries', async () => {
      const thread = seedProjectThread();
      mocks.threadManager.getThreadWithMessages.mockResolvedValue({
        ...thread,
        messages: [{ id: 'assistant-9', role: 'assistant' }],
        lastUserMessage: { id: 'user-7', role: 'user' },
      });

      const manager = createManager();
      await manager.startAgent('thread-1', 'hello', '/tmp/repo', 'sonnet', 'autoEdit');

      expect(mocks.threadManager.getThreadWithMessages).toHaveBeenCalledWith('thread-1', 1);
      expect(mocks.captureGitCheckpoint).toHaveBeenCalledWith({
        threadId: 'thread-1',
        messageId: 'user-7',
        cwd: '/tmp/repo',
      });
    });

    test('captures a Git checkpoint before a Claude turn too', async () => {
      const thread = seedProjectThread();
      mocks.threadManager.getThreadWithMessages.mockResolvedValue({
        ...thread,
        messages: [{ id: 'user-1', role: 'user' }],
      });

      const manager = createManager();
      await manager.startAgent('thread-1', 'hello', '/tmp/repo', 'sonnet', 'autoEdit');

      expect(mocks.captureGitCheckpoint).toHaveBeenCalledWith({
        threadId: 'thread-1',
        messageId: 'user-1',
        cwd: '/tmp/repo',
      });
    });

    test('keeps rewind disabled when checkpoint capture fails', async () => {
      const thread = seedProjectThread();
      mocks.threadManager.getThreadWithMessages.mockResolvedValue({
        ...thread,
        messages: [{ id: 'user-1', role: 'user' }],
      });
      mocks.captureGitCheckpoint.mockRejectedValueOnce(new Error('not a Git worktree'));

      const manager = createManager();
      await manager.startAgent(
        'thread-1',
        'hello',
        '/tmp/repo',
        'gpt-5.6-sol',
        'autoEdit',
        undefined,
        undefined,
        undefined,
        'codex',
      );

      expect(mocks.threadManager.updateThread).toHaveBeenCalledWith('thread-1', {
        fileCheckpointingEnabled: 0,
      });
      expect(mocks.orchestrator.startAgent).toHaveBeenCalled();
    });
  });

  describe('startAgent — cwd resolution failures', () => {
    test('syncs project Claude assets before starting a worktree thread', async () => {
      seedProjectThread({
        mode: 'worktree',
        worktreePath: '/tmp/repo/.worktrees/feature',
      });
      mocks.resolveThreadCwd.mockReturnValue(ok('/tmp/repo/.worktrees/feature'));

      const manager = createManager();
      await manager.startAgent('thread-1', 'hello', '/tmp/repo');

      expect(mocks.syncClaudeProjectAssets).toHaveBeenCalledWith(
        '/tmp/repo',
        '/tmp/repo/.worktrees/feature',
      );
      expect(mocks.orchestrator.startAgent).toHaveBeenCalledWith(
        expect.objectContaining({ cwd: '/tmp/repo/.worktrees/feature' }),
      );
    });

    test('marks thread failed and emits error when cwd cannot be resolved', async () => {
      seedProjectThread({ mode: 'worktree', worktreePath: null });
      mocks.resolveThreadCwd.mockReturnValue(
        err({ kind: 'worktree-missing', message: 'Worktree thread thread-1 has no worktreePath' }),
      );

      const manager = createManager();
      await manager.startAgent('thread-1', 'hello', '/tmp/repo');

      expect(mocks.orchestrator.startAgent).not.toHaveBeenCalled();
      expect(mocks.threadManager.updateThread).toHaveBeenCalledWith(
        'thread-1',
        expect.objectContaining({ status: 'failed' }),
      );
      expect(mocks.eventRouter.emitWSToUser).toHaveBeenCalledWith(
        'thread-1',
        'user-1',
        'agent:error',
        expect.objectContaining({ error: expect.stringContaining('worktreePath') }),
      );
      expect(mocks.eventRouter.emitWSToUser).toHaveBeenCalledWith(
        'thread-1',
        'user-1',
        'agent:status',
        { status: 'failed' },
      );
    });
  });

  describe('startAgent — orchestrator errors', () => {
    // Service boundary (#230): even a failure before the thread turns
    // `running` (here: the thread lookup) is an Err, never a rejection.
    test('returns an Err when the running transition cannot read the thread', async () => {
      mocks.threadManager.getThread.mockRejectedValueOnce(new Error('tunnel down'));

      const result = await createManager().startAgent('thread-1', 'hello', '/tmp/repo');

      expectStartFailed(result, 'tunnel down');
      expect(mocks.orchestrator.startAgent).not.toHaveBeenCalled();
    });

    test('ends run span and marks thread failed when orchestrator start throws', async () => {
      seedProjectThread();
      mocks.orchestrator.startAgent.mockRejectedValue(new Error('spawn failed'));

      const manager = createManager();

      expectStartFailed(await manager.startAgent('thread-1', 'hello', '/tmp/repo'), 'spawn failed');

      expect(mocks.spanEnd).toHaveBeenCalledWith('error', 'spawn failed');
      expect(mocks.threadManager.updateThread).toHaveBeenCalledWith(
        'thread-1',
        expect.objectContaining({ status: 'failed' }),
      );
      expect(mocks.eventRouter.emitWSToUser).toHaveBeenCalledWith(
        'thread-1',
        'user-1',
        'agent:error',
        { error: 'spawn failed' },
      );
    });
  });

  describe('startAgent — early start failures (#195)', () => {
    // A throw before launchAgent (here: the user-message insert) used to leave
    // the thread stuck `running`. The whole start now shares one failure path.
    test('marks thread failed when a start phase throws before the agent launches', async () => {
      seedProjectThread();
      mocks.threadManager.insertMessage.mockRejectedValueOnce(new Error('db write failed'));

      const manager = createManager();

      expectStartFailed(
        await manager.startAgent('thread-1', 'hello', '/tmp/repo'),
        'db write failed',
      );

      // The agent process must never have been handed off...
      expect(mocks.orchestrator.startAgent).not.toHaveBeenCalled();
      // ...and the thread must not be left `running`.
      expect(mocks.threadManager.updateThread).toHaveBeenCalledWith(
        'thread-1',
        expect.objectContaining({ status: 'failed' }),
      );
      expect(mocks.eventRouter.emitWSToUser).toHaveBeenCalledWith(
        'thread-1',
        'user-1',
        'agent:error',
        { error: 'db write failed' },
      );
      expect(mocks.eventRouter.emitWSToUser).toHaveBeenCalledWith(
        'thread-1',
        'user-1',
        'agent:status',
        { status: 'failed' },
      );
    });
  });

  describe('startAgent — pickStartEvent resume prefixes', () => {
    test.each([
      ['waiting', 'responded to your question'],
      ['completed', 'follow-up message after your previous work completed'],
      ['interrupted', 'session resume after an interruption'],
      ['stopped', 'session resume after an interruption'],
      ['failed', 'session resume after an interruption'],
    ] as const)('uses %s status resume prefix', async (status, snippet) => {
      const call = await startWithStatus(status);
      expect(call.systemPrefix).toEqual(expect.stringContaining(snippet));
    });

    test('idle status falls back to START without resume prefix', async () => {
      const call = await startWithStatus('idle');
      // Idle adds no resume prefix. The previewable-assets announcement is
      // always present for a user-owned thread, so systemPrefix is that block
      // alone rather than undefined.
      expect(call.systemPrefix).toEqual(expect.stringContaining('[PREVIEWABLE ASSETS]'));
      expect(call.systemPrefix).not.toMatch(/resume|follow-up|responded to your question/i);
    });
  });

  describe('startAgent — logging', () => {
    test('never logs the prompt body (it can inline attached file contents)', async () => {
      seedProjectThread();
      const manager = createManager();
      const secret = 'SECRET-FILE-CONTENTS-' + 'x'.repeat(200);

      await manager.startAgent('thread-1', `look at this\n${secret}`, '/tmp/repo');

      const calls: unknown[][] = mocked(log.info).mock.calls;
      const call = calls.find(([message]) => message === 'startAgent called');
      expect(call).toBeDefined();
      const meta = call?.[1];
      expect(JSON.stringify(meta)).not.toContain('SECRET-FILE-CONTENTS');
      expect(meta).not.toHaveProperty('promptFull');
      expect(meta).toHaveProperty('promptLength', `look at this\n${secret}`.length);
    });
  });

  describe('startAgent — an abandoned permission request', () => {
    test('expires the waiting request before the run state forgets it', async () => {
      seedProjectThread();
      const manager = createManager();

      await manager.startAgent('thread-1', 'never mind, do something else', '/tmp/repo');

      expect(mocks.eventRouter.expireStructuredPermission).toHaveBeenCalledWith('thread-1');
      const [expiredAt] = mocks.eventRouter.expireStructuredPermission.mock.invocationCallOrder;
      const [clearedAt] = mocks.state.clearRunState.mock.invocationCallOrder;
      expect(expiredAt).toBeLessThan(clearedAt);
    });
  });

  describe('startAgent — message and project prompt', () => {
    test('skips user message insert when skipMessageInsert is true', async () => {
      seedProjectThread();
      const manager = createManager();

      await manager.startAgent(
        'thread-1',
        'hello',
        '/tmp/repo',
        'sonnet',
        'autoEdit',
        undefined,
        undefined,
        undefined,
        'claude',
        undefined,
        true,
      );

      expect(mocks.threadManager.insertMessage).not.toHaveBeenCalled();
    });

    test('prepends project instructions to prompt when there is no session id', async () => {
      const call = await startWithStatus(
        'pending',
        { sessionId: null, id: 'thread-project-prompt' },
        'claude',
        { systemPrompt: 'Always run tests' },
      );
      expect(call.prompt).toEqual(
        expect.stringContaining(
          '[PROJECT INSTRUCTIONS]\nAlways run tests\n[/PROJECT INSTRUCTIONS]',
        ),
      );
    });

    test('uses post-merge resume prefix when mergedAt is set', async () => {
      const call = await startWithStatus('completed', {
        mergedAt: '2025-01-01T00:00:00.000Z',
        id: 'thread-post-merge',
      });
      expect(call.systemPrefix).toEqual(
        expect.stringContaining('follow-up after your previous work was merged'),
      );
    });
  });

  describe('startAgent — project secrets', () => {
    test('a secret that cannot be read stops the start and the thread shows why', async () => {
      seedProjectThread();
      mocks.launchInputs.loadEnvironment.mockRejectedValue(
        new Error('The project secret STRIPE_KEY cannot be decrypted.'),
      );

      expectStartFailed(
        await createManager().startAgent('thread-1', 'hello', '/tmp/repo'),
        'STRIPE_KEY cannot be decrypted',
      );

      expect(mocks.orchestrator.startAgent).not.toHaveBeenCalled();
      expect(mocks.threadManager.updateThread).toHaveBeenCalledWith(
        'thread-1',
        expect.objectContaining({ status: 'failed' }),
      );
      expect(mocks.eventRouter.emitWSToUser).toHaveBeenCalledWith(
        'thread-1',
        'user-1',
        'agent:error',
        { error: 'The project secret STRIPE_KEY cannot be decrypted.' },
      );
    });
  });

  describe('extractActiveAgentSnapshot', () => {
    test('delegates to orchestrator', () => {
      const snapshot = {
        agents: new Map([['t-1', new FakeAgentProcess('t-1')]]),
        resultReceived: new Set(['t-1']),
        lastActivityAt: new Map([['t-1', 123]]),
        lastOptions: new Map<string, ProcessOptionsSnapshot>(),
      };
      mocks.orchestrator.extractActiveAgentSnapshot.mockReturnValue(snapshot);

      const manager = createManager();
      expect(manager.extractActiveAgentSnapshot()).toBe(snapshot);
    });

    // Unlike stopAllAgents: the next instance adopts these agents, so their
    // processes stay alive and their threads are not marked interrupted.
    test('hands the agents over without stopping them or interrupting their threads', async () => {
      const agent = new FakeAgentProcess('t-1');
      const kill = vi.spyOn(agent, 'kill');
      mocks.orchestrator.extractActiveAgentSnapshot.mockReturnValue({
        agents: new Map([['t-1', agent]]),
        resultReceived: new Set<string>(),
        lastActivityAt: new Map<string, number>(),
        lastOptions: new Map<string, ProcessOptionsSnapshot>(),
      });

      const { agents } = createManager().extractActiveAgentSnapshot();
      // A stop runs in the background: let one that was started get to its calls.
      await new Promise((resolve) => setImmediate(resolve));

      expect(agents.get('t-1')).toBe(agent);
      expect(kill).not.toHaveBeenCalled();
      expect(mocks.orchestrator.stopAgent).not.toHaveBeenCalled();
      expect(mocks.orchestrator.stopAll).not.toHaveBeenCalled();
      expect(mocks.eventRouter.interruptForShutdown).not.toHaveBeenCalled();
      expect(mocks.threadManager.updateThread).not.toHaveBeenCalled();
    });
  });

  // A Stop pressed while the start is still preparing (seconds: workspace,
  // tooling, environment) found no process to kill and was lost: the start
  // then spawned the agent anyway.
  describe('stop during a start', () => {
    function deferred() {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => (resolve = r));
      return { promise, resolve };
    }

    test('a stop while the start prepares ends it without a process', async () => {
      seedProjectThread();
      const tooling = deferred();
      let toolingStarted!: () => void;
      const reachedTooling = new Promise<void>((r) => (toolingStarted = r));
      mocks.launchInputs.loadTooling.mockImplementationOnce(async () => {
        toolingStarted();
        await tooling.promise;
        return { profile: { profile: null, env: {} }, tooling: {}, tools: DEFAULT_TOOLS };
      });
      const manager = createManager();

      const starting = manager.startAgent('thread-1', 'hello', '/tmp/repo');
      await reachedTooling;
      const stopping = manager.stopAgent('thread-1');
      // The stop waits for the start to settle before it stops the thread.
      await Promise.resolve();
      expect(mocks.orchestrator.stopAgent).not.toHaveBeenCalled();
      tooling.resolve();

      expect((await starting).isOk()).toBe(true);
      expect((await stopping).isOk()).toBe(true);
      expect(mocks.orchestrator.startAgent).not.toHaveBeenCalled();
      expect(mocks.orchestrator.stopAgent).toHaveBeenCalledWith('thread-1');
      expect(mocks.threadManager.updateThread).not.toHaveBeenCalledWith(
        'thread-1',
        expect.objectContaining({ status: 'failed' }),
      );
    });

    // A follow-up during the start saw no process (isAgentRunning false) and
    // started the agent a second time: the start itself counts as a turn.
    test('the thread counts as starting until the start settles', async () => {
      seedProjectThread();
      const tooling = deferred();
      let toolingStarted!: () => void;
      const reachedTooling = new Promise<void>((r) => (toolingStarted = r));
      mocks.launchInputs.loadTooling.mockImplementationOnce(async () => {
        toolingStarted();
        await tooling.promise;
        return { profile: { profile: null, env: {} }, tooling: {}, tools: DEFAULT_TOOLS };
      });
      const manager = createManager();

      expect(manager.isStarting('thread-1')).toBe(false);
      grantAgentMcpHttp(
        { name: 'funny', instructions: () => '', tools: () => [] },
        { threadId: 'thread-1', userId: 'user-1' },
      );
      onTestFinished(stopAgentMcpHttp);
      const starting = manager.startAgent('thread-1', 'hello', '/tmp/repo');
      await reachedTooling;
      expect(manager.isStarting('thread-1')).toBe(true);
      // The idle process of the last turn ends now: the next one may hold the same token.
      expectDefined(lastOrchestrator).emit('agent:reaped', 'thread-1', 'claude', 1);
      expect(hasAgentMcpHttpGrant('thread-1')).toBe(true);
      tooling.resolve();
      expect((await starting).isOk()).toBe(true);
      expect(manager.isStarting('thread-1')).toBe(false);
      expectDefined(lastOrchestrator).emit('agent:reaped', 'thread-1', 'claude', 1);
      expect(hasAgentMcpHttpGrant('thread-1')).toBe(false);
    });

    test('a stop during the hand-off stops the process once it is launched', async () => {
      seedProjectThread();
      const launch = deferred();
      const order: string[] = [];
      mocks.orchestrator.startAgent.mockImplementationOnce(async () => {
        await launch.promise;
        order.push('launched');
      });
      mocks.orchestrator.stopAgent.mockImplementationOnce(async () => {
        order.push('stopped');
      });
      const manager = createManager();

      const starting = manager.startAgent('thread-1', 'hello', '/tmp/repo');
      while (mocks.orchestrator.startAgent.mock.calls.length === 0) await Promise.resolve();
      const stopping = manager.stopAgent('thread-1');
      launch.resolve();
      await starting;
      await stopping;

      expect(order).toEqual(['launched', 'stopped']);
    });

    test("no start while the thread's worktree is being removed", async () => {
      seedProjectThread();
      const release = reserveForRemoval('thread-1', false)!;
      const manager = createManager();
      try {
        const refused = await manager.startAgent('thread-1', 'hello', '/tmp/repo');
        expect(refused.isErr()).toBe(true);
        expect(mocks.orchestrator.startAgent).not.toHaveBeenCalled();
      } finally {
        release();
      }
      expect((await manager.startAgent('thread-1', 'hello', '/tmp/repo')).isOk()).toBe(true);
    });

    test('no start while the thread is being rewound', async () => {
      seedProjectThread();
      const manager = createManager();
      claimRewind('thread-1');
      try {
        const refused = await manager.startAgent('thread-1', 'hello', '/tmp/repo');
        expect(refused.isErr()).toBe(true);
        expect(mocks.orchestrator.startAgent).not.toHaveBeenCalled();
      } finally {
        releaseRewind('thread-1');
      }
      expect((await manager.startAgent('thread-1', 'hello', '/tmp/repo')).isOk()).toBe(true);
    });

    test('a shutdown interrupts a starting thread only once its start settled', async () => {
      seedProjectThread();
      const tooling = deferred();
      let toolingStarted!: () => void;
      const reachedTooling = new Promise<void>((r) => (toolingStarted = r));
      const order: string[] = [];
      mocks.launchInputs.loadTooling.mockImplementationOnce(async () => {
        toolingStarted();
        await tooling.promise;
        order.push('start settled');
        return { profile: { profile: null, env: {} }, tooling: {}, tools: DEFAULT_TOOLS };
      });
      mocks.eventRouter.interruptForShutdown.mockImplementation(async (threadId: string) => {
        order.push(`interrupted ${threadId}`);
      });
      const manager = createManager();

      const starting = manager.startAgent('thread-1', 'hello', '/tmp/repo');
      await reachedTooling;
      const stopping = manager.stopAllAgents();
      await Promise.resolve();
      await Promise.resolve();
      // Still preparing: the interruption must not read the status yet.
      expect(order).toEqual([]);
      tooling.resolve();
      await starting;
      await stopping;

      expect(order).toEqual(['start settled', 'interrupted thread-1']);
      expect(mocks.orchestrator.startAgent).not.toHaveBeenCalled();
    });
  });

  describe('stop / cleanup helpers', () => {
    test('stopAgent no-ops for external provider threads', async () => {
      mocks.threadManager.getThread.mockResolvedValue({ provider: 'external' });

      const manager = createManager();
      await manager.stopAgent('external-1');

      expect(mocks.orchestrator.stopAgent).not.toHaveBeenCalled();
    });

    test('stopAgent delegates to orchestrator for normal threads', async () => {
      mocks.threadManager.getThread.mockResolvedValue({ provider: 'claude' });

      const manager = createManager();
      const result = await manager.stopAgent('thread-1');

      expect(result.isOk()).toBe(true);
      expect(mocks.orchestrator.stopAgent).toHaveBeenCalledWith('thread-1');
    });

    // Service boundary (#230): a failed stop is an Err, never a rejection.
    test('stopAgent returns an Err when the orchestrator cannot stop the process', async () => {
      mocks.threadManager.getThread.mockResolvedValue({ provider: 'claude' });
      mocks.orchestrator.stopAgent.mockRejectedValueOnce(new Error('kill failed'));

      const result = await createManager().stopAgent('thread-1');

      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error).toEqual({ type: 'INTERNAL', message: 'kill failed' });
      }
    });

    test('stopAgent returns an Err when the thread lookup fails', async () => {
      mocks.threadManager.getThread.mockRejectedValueOnce(new Error('tunnel down'));

      const result = await createManager().stopAgent('thread-1');

      expect(result.isErr()).toBe(true);
      expect(mocks.orchestrator.stopAgent).not.toHaveBeenCalled();
    });

    test('cleanupThreadState clears orchestrator, state, and event queue', () => {
      const manager = createManager();
      manager.cleanupThreadState('thread-1');

      expect(mocks.orchestrator.cleanupThread).toHaveBeenCalledWith('thread-1');
      expect(mocks.state.cleanupThread).toHaveBeenCalledWith('thread-1');
      expect(mocks.eventRouter.clearQueue).toHaveBeenCalledWith('thread-1');
    });

    test('isAgentRunning delegates to orchestrator', () => {
      mocks.orchestrator.isRunning.mockReturnValue(true);

      const manager = createManager();
      expect(manager.isAgentRunning('thread-1')).toBe(true);
    });

    test('stopAllAgents destroys router and stops orchestrator', async () => {
      const manager = createManager();
      await manager.stopAllAgents();

      expect(mocks.eventRouter.destroy).toHaveBeenCalled();
      expect(mocks.orchestrator.stopAll).toHaveBeenCalled();
    });

    test('stopAllAgents marks each stopped thread interrupted, not failed', async () => {
      mocks.orchestrator.stopAll.mockResolvedValueOnce(['t-a', 't-b']);
      const manager = createManager();
      await manager.stopAllAgents();

      expect(mocks.eventRouter.interruptForShutdown).toHaveBeenCalledWith('t-a');
      expect(mocks.eventRouter.interruptForShutdown).toHaveBeenCalledWith('t-b');
    });
  });

  describe('lost resumed session', () => {
    const flush = () => new Promise<void>((r) => setTimeout(r, 0));

    test('replays the message with the conversation history instead of failing', async () => {
      seedProjectThread({ status: 'completed', sessionId: 'sess-other-account' });
      const manager = createManager();
      await manager.startAgent('thread-1', 'hello', '/tmp/repo');
      expect(mocks.orchestrator.startAgent).toHaveBeenCalledTimes(1);

      expectDefined(lastOrchestrator).emit('agent:resume-lost', 'thread-1');
      await flush();

      expect(mocks.threadManager.updateThread).toHaveBeenCalledWith('thread-1', {
        sessionId: null,
        contextRecoveryReason: 'stale-session',
      });
      expect(mocks.orchestrator.startAgent).toHaveBeenCalledTimes(2);
      expect(lastStartAgentCall().prompt).toContain('hello');
      // The user message is stored once; the replay does not insert it again.
      expect(mocks.threadManager.insertMessage).toHaveBeenCalledTimes(1);
      // The replay recovers the context of the thread.
      expect(mocks.recoverThreadContext).toHaveBeenCalledTimes(2);
      expect(mocks.eventRouter.emitWSToUser).not.toHaveBeenCalledWith(
        'thread-1',
        'user-1',
        'agent:error',
        expect.anything(),
      );
    });

    test('a replay that loses its session again fails instead of looping', async () => {
      seedProjectThread({ status: 'completed', sessionId: 'sess-other-account' });
      const manager = createManager();
      await manager.startAgent('thread-1', 'hello', '/tmp/repo');
      const orchestrator = expectDefined(lastOrchestrator);

      orchestrator.emit('agent:resume-lost', 'thread-1');
      await flush();
      orchestrator.emit('agent:resume-lost', 'thread-1');
      await flush();

      expect(mocks.orchestrator.startAgent).toHaveBeenCalledTimes(2);
      expect(mocks.eventRouter.emitWSToUser).toHaveBeenCalledWith(
        'thread-1',
        'user-1',
        'agent:error',
        expect.objectContaining({ error: expect.stringContaining('Session resume failed') }),
      );
    });
  });

  describe('adoptSurvivingProcesses', () => {
    test('adopts non-exited processes from snapshot on construction', () => {
      const proc = { exited: false };
      writeGlobal('__funnyActiveAgentSnapshot', {
        agents: new Map([['t-survive', proc]]),
        resultReceived: new Set(['t-survive']),
        lastActivityAt: new Map([['t-survive', 123]]),
        lastOptions: new Map([['t-survive', { provider: 'codex' }]]),
      });

      createManager();

      expect(mocks.orchestrator.adoptProcess).toHaveBeenCalledWith('t-survive', proc, {
        resultReceived: true,
        lastActivityAt: 123,
        lastOptions: { provider: 'codex' },
      });
      expect(readGlobal('__funnyActiveAgentSnapshot')).toBeUndefined();
      expect(readGlobal('__funnyActiveAgents')).toBeUndefined();
    });

    test('adopts legacy non-exited processes from globalThis on construction', () => {
      const proc = { exited: false };
      writeGlobal('__funnyActiveAgents', new Map([['t-survive', proc]]));

      createManager();

      expect(mocks.orchestrator.adoptProcess).toHaveBeenCalledWith('t-survive', proc, {
        resultReceived: undefined,
        lastActivityAt: undefined,
        lastOptions: undefined,
      });
    });

    test('marks interrupted when surviving process already exited', async () => {
      mocks.threadManager.getThread.mockResolvedValue({
        id: 't-dead',
        status: 'running',
      });
      writeGlobal('__funnyActiveAgents', new Map([['t-dead', { exited: true }]]));

      createManager();
      await new Promise((r) => setTimeout(r, 0));

      expect(mocks.orchestrator.adoptProcess).not.toHaveBeenCalled();
      expect(mocks.threadManager.updateThread).toHaveBeenCalledWith(
        't-dead',
        expect.objectContaining({ status: 'interrupted' }),
      );
    });
  });
});
