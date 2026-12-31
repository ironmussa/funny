import { describe, test, expect, vi, beforeAll, afterEach, mock } from 'bun:test';

import type { DomainError } from '@funny/shared/errors';
import { okAsync } from 'neverthrow';

import { clearGlobal, readGlobal } from '../helpers/builders.js';

const lifecycleMock = (() => ({
  stopAllAgents: vi.fn(async () => undefined),
  extractActiveAgentSnapshot: vi.fn(() => ({
    agents: new Map<string, unknown>(),
    resultReceived: new Set<string>(),
    lastActivityAt: new Map<string, number>(),
    lastOptions: new Map<string, unknown>(),
  })),
  startAgent: vi.fn((..._args: unknown[]) => okAsync<void, DomainError>(undefined)),
  stopAgent: vi.fn((..._args: unknown[]) => okAsync<void, DomainError>(undefined)),
  isAgentRunning: vi.fn(() => false),
  cleanupThreadState: vi.fn(),
  getRunSpans: vi.fn(() => new Map()),
  endRunSpan: vi.fn(),
}))();

interface ShutdownCapture {
  handler: null | ((mode: 'hotReload' | 'hard') => Promise<void>);
}

const shutdownCapture = ((): ShutdownCapture => ({ handler: null }))();

mock.module('../../services/shutdown-manager.js', () => ({
  shutdownManager: {
    register: (name: string, fn: (mode: 'hotReload' | 'hard') => Promise<void>) => {
      if (name === 'agent-runner') shutdownCapture.handler = fn;
    },
  },
  ShutdownPhase: { SERVICES: 1 },
}));

mock.module('../../services/agent-lifecycle.js', () => ({
  AgentLifecycleManager: vi.fn(function AgentLifecycleManager() {
    return lifecycleMock;
  }),
}));

mock.module('../../services/agent-event-router.js', () => ({
  AgentEventRouter: vi.fn(function AgentEventRouter() {
    return {
      setSpanContext: vi.fn(),
    };
  }),
}));

mock.module('../../services/agent-message-handler.js', () => ({
  AgentMessageHandler: vi.fn(function AgentMessageHandler() {
    return {};
  }),
}));

mock.module('../../services/agent-state.js', () => ({
  AgentStateTracker: vi.fn(function AgentStateTracker() {
    return { startAutoSweep: vi.fn() };
  }),
}));

mock.module('../../services/remote-thread-manager.js', () => ({
  createRemoteThreadManager: () => ({}),
}));

mock.module('../../services/ws-broker.js', () => ({
  wsBroker: { emit: vi.fn(), emitToUser: vi.fn() },
}));

mock.module('@funny/core', () => ({
  setLogSink: vi.fn(),
}));

mock.module('@funny/core/agents', () => ({
  AgentOrchestrator: vi.fn(function AgentOrchestrator() {
    return {};
  }),
  defaultProcessFactory: {},
}));

describe('AgentRunner shutdown handler', () => {
  beforeAll(async () => {
    await import('../../services/agent-runner.js');
    if (!shutdownCapture.handler) {
      throw new Error('agent-runner shutdown handler was not registered');
    }
  });

  afterEach(() => {
    clearGlobal('__funnyActiveAgentSnapshot');
    clearGlobal('__funnyActiveAgents');
    vi.clearAllMocks();
  });

  test('hotReload preserves active agent snapshot on globalThis when any are running', async () => {
    const snapshot = {
      agents: new Map([['t-1', { threadId: 't-1' }]]),
      resultReceived: new Set(['t-1']),
      lastActivityAt: new Map([['t-1', 123]]),
      lastOptions: new Map(),
    };
    lifecycleMock.extractActiveAgentSnapshot.mockReturnValue(snapshot);

    await shutdownCapture.handler!('hotReload');

    expect(readGlobal('__funnyActiveAgentSnapshot')).toBe(snapshot);
    expect(readGlobal('__funnyActiveAgents')).toBeUndefined();
    expect(lifecycleMock.stopAllAgents).not.toHaveBeenCalled();
  });

  test('hotReload stops all agents when none are active', async () => {
    lifecycleMock.extractActiveAgentSnapshot.mockReturnValue({
      agents: new Map(),
      resultReceived: new Set(),
      lastActivityAt: new Map(),
      lastOptions: new Map(),
    });

    await shutdownCapture.handler!('hotReload');

    expect(lifecycleMock.stopAllAgents).toHaveBeenCalled();
    expect(readGlobal('__funnyActiveAgentSnapshot')).toBeUndefined();
    expect(readGlobal('__funnyActiveAgents')).toBeUndefined();
  });

  test('hard shutdown always stops all agents', async () => {
    lifecycleMock.extractActiveAgentSnapshot.mockReturnValue({
      agents: new Map([['t-1', {}]]),
      resultReceived: new Set(),
      lastActivityAt: new Map(),
      lastOptions: new Map(),
    });

    await shutdownCapture.handler!('hard');

    expect(lifecycleMock.stopAllAgents).toHaveBeenCalled();
    expect(readGlobal('__funnyActiveAgentSnapshot')).toBeUndefined();
    expect(readGlobal('__funnyActiveAgents')).toBeUndefined();
  });
});
