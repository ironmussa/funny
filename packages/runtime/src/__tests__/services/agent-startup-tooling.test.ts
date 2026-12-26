/**
 * The tools a start resolves: project MCP servers. How they reach the agent's options and system prefix is
 * agent-startup-launch-plan.test.ts.
 */
import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

const mocks = {
  loadProjectMcpServers: vi.fn(async (..._args: unknown[]) => ({
    'test-server': { name: 'test-server' },
  })),
};

mock.module('../../services/agent-startup/load-mcp-servers.js', () => ({
  loadProjectMcpServers: (...args: unknown[]) => mocks.loadProjectMcpServers(...args),
}));
mock.module('../../services/agent-startup/signed-in-servers.js', () => ({
  loadSignedInServers: async () => undefined,
}));
mock.module('../../services/remote-thread-data-client.js', () => ({
  remoteUpdateThread: vi.fn(async () => undefined),
}));

import { resolveAgentTooling } from '../../services/agent-startup/agent-tooling.js';
import type { RuntimeThreadRecord } from '../../services/server-interfaces.js';

/** A thread with no user: funny's own servers (which need one) stay out of these cases. */
function thread(overrides: Partial<RuntimeThreadRecord> = {}): RuntimeThreadRecord {
  return {
    id: 't1',
    projectId: 'proj-1',
    mode: 'local',
    status: 'pending',
    ...overrides,
  } as RuntimeThreadRecord;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('resolveAgentTooling — project MCP servers', () => {
  test('loads project MCP servers from the active Claude profile config directory', async () => {
    await resolveAgentTooling({
      threadId: 'thread-1',
      thread: thread(),
      projectPath: '/tmp/repo',
      provider: 'claude',
      claudeConfigDir: '/tmp/claude-work',
      cwd: '/tmp/repo',
    });

    expect(mocks.loadProjectMcpServers).toHaveBeenCalledWith('thread-1', '/tmp/repo', 'claude', {
      claudeConfigDir: '/tmp/claude-work',
      cwd: '/tmp/repo',
    });
  });

  test('a scratch thread (no project) loads no project MCP servers', async () => {
    await resolveAgentTooling({
      threadId: 'scratch-1',
      thread: thread({ isScratch: true, projectId: '' }),
      projectPath: undefined,
      provider: 'claude',
      cwd: '/tmp/scratch',
    });

    expect(mocks.loadProjectMcpServers).not.toHaveBeenCalled();
  });
});
