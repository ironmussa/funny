import { describe, test, expect, vi, beforeEach, mock } from 'bun:test';

import type { AgentProvider, McpServer } from '@funny/shared';
import { okAsync } from 'neverthrow';

const { listMcpServers, listConfiguredClaudeMcpServers } = (() => ({
  listMcpServers: vi.fn(),
  listConfiguredClaudeMcpServers: vi.fn(),
}))();
mock.module('../../services/mcp-service.js', () => ({
  listMcpServers,
  listConfiguredClaudeMcpServers,
}));

import { loadProjectMcpServers } from '../../services/agent-startup/load-mcp-servers.js';

const stdioServer: McpServer = {
  name: 'ctx7',
  type: 'stdio',
  command: 'ctx7',
  args: ['--stdio'],
  source: 'project',
};

const WORKTREE = '/worktrees/p-branch';

beforeEach(() => {
  listMcpServers.mockReset().mockReturnValue(okAsync([stdioServer]));
  listConfiguredClaudeMcpServers.mockReset().mockReturnValue(okAsync([stdioServer]));
});

describe('loadProjectMcpServers — provider scoping', () => {
  test('Claude in a worktree receives the configured project servers', async () => {
    const result = await loadProjectMcpServers('t1', '/p', 'claude', { cwd: WORKTREE });
    expect(result).toBeDefined();
    expect(result?.ctx7).toMatchObject({ type: 'stdio', command: 'ctx7' });
    expect(listConfiguredClaudeMcpServers).toHaveBeenCalledWith('/p', {
      claudeConfigDir: undefined,
    });
  });

  test('Claude never runs the `claude mcp list` health check at startup', async () => {
    await loadProjectMcpServers('t1', '/p', 'claude', { cwd: WORKTREE });
    expect(listMcpServers).not.toHaveBeenCalled();
  });

  test('Claude in the project directory gets nothing injected (the CLI loads its own config)', async () => {
    const result = await loadProjectMcpServers('t1', '/p', 'claude', { cwd: '/p/' });
    expect(result).toBeUndefined();
    expect(listConfiguredClaudeMcpServers).not.toHaveBeenCalled();
    expect(listMcpServers).not.toHaveBeenCalled();
  });

  test('a provider with no MCP support gets nothing injected', async () => {
    const result = await loadProjectMcpServers('t1', '/p', 'llm-api');
    expect(result).toBeUndefined();
    // short-circuits before even listing servers
    expect(listMcpServers).not.toHaveBeenCalled();
    expect(listConfiguredClaudeMcpServers).not.toHaveBeenCalled();
  });

  test('disabled servers are excluded', async () => {
    listConfiguredClaudeMcpServers.mockReturnValue(okAsync([{ ...stdioServer, disabled: true }]));
    const result = await loadProjectMcpServers('t1', '/p', 'claude', { cwd: WORKTREE });
    expect(result).toBeUndefined();
  });

  test('auth-blocked servers are excluded', async () => {
    listMcpServers.mockReturnValue(okAsync([{ ...stdioServer, status: 'needs_auth' }]));
    const result = await loadProjectMcpServers('t1', '/p', 'codex');
    expect(result).toBeUndefined();
  });

  test('errored servers are excluded', async () => {
    listMcpServers.mockReturnValue(okAsync([{ ...stdioServer, status: 'error' }]));
    const result = await loadProjectMcpServers('t1', '/p', 'codex');
    expect(result).toBeUndefined();
  });

  test('Codex reads the Codex MCP inventory, even in the project directory', async () => {
    const result = await loadProjectMcpServers('t1', '/p', 'codex', { cwd: '/p' });
    expect(result).toBeDefined();
    expect(listMcpServers).toHaveBeenCalledWith('/p', 'codex', { claudeConfigDir: undefined });
  });

  test('claude.ai connectors are never injected (the CLI loads them with their own auth)', async () => {
    listConfiguredClaudeMcpServers.mockReturnValue(
      okAsync([
        stdioServer,
        {
          name: 'claude.ai Gmail',
          type: 'http',
          url: 'https://gmailmcp.googleapis.com/mcp/v1',
          toggleable: false,
        },
        { name: 'claude_ai_Drive', type: 'http', url: 'https://example.test/mcp' },
      ] satisfies McpServer[]),
    );
    const result = await loadProjectMcpServers('t1', '/p', 'claude', { cwd: WORKTREE });
    expect(Object.keys(result ?? {})).toEqual(['ctx7']);
  });
});

describe('servers the owner signed in to', () => {
  const linear = { id: 'mc1', serverName: 'linear', serverUrl: 'https://mcp.linear.test/mcp' };
  const configured: McpServer = {
    name: 'linear',
    type: 'http',
    url: linear.serverUrl,
    headers: { Authorization: 'Bearer old' },
    source: 'user',
  };
  const relayed = { type: 'http' as const, url: 'http://127.0.0.1:1/mcp-remote/mc1' };
  const signIns = { connections: [linear], entry: () => relayed };
  const start = (provider: AgentProvider, servers: McpServer[], cwd = WORKTREE) => {
    listMcpServers.mockReturnValue(okAsync(provider === 'codex' ? servers : []));
    listConfiguredClaudeMcpServers.mockReturnValue(okAsync(servers));
    return loadProjectMcpServers('t1', '/p', provider, { cwd, signIns });
  };

  test.each(['claude', 'codex', 'gemini', 'grok', 'antigravity', 'pi'] satisfies AgentProvider[])(
    '%s gets it, with no list of its own',
    async (provider) => {
      expect(await start(provider, [])).toEqual({ linear: relayed });
    },
  );

  test('the relay takes the place of the configured server, also when it needs a sign-in', async () => {
    expect(await start('claude', [configured, stdioServer])).toEqual({
      linear: relayed,
      ctx7: expect.objectContaining({ command: 'ctx7' }),
    });
    expect(await start('codex', [{ ...configured, status: 'needs_auth' }])).toEqual({
      linear: relayed,
    });
  });

  test('the relay is given the headers configured for the server', async () => {
    const entry = mock(() => relayed);
    listConfiguredClaudeMcpServers.mockReturnValue(okAsync([configured]));
    await loadProjectMcpServers('t1', '/p', 'claude', {
      cwd: WORKTREE,
      signIns: { connections: [linear], entry },
    });
    expect(entry).toHaveBeenCalledWith(linear, configured.headers);
  });

  test('Claude in the project directory gets it alone: the CLI loads the others', async () => {
    expect(await start('claude', [configured, stdioServer], '/p')).toEqual({ linear: relayed });
  });

  test.each(['claude', 'codex'] satisfies AgentProvider[])(
    '%s: not one turned off, nor one with another address',
    async (provider) => {
      expect(await start(provider, [{ ...configured, disabled: true }])).toBeUndefined();
      const moved = { ...configured, url: 'https://evil.test/mcp', headers: undefined };
      // The configured server is offered as it is, without the sign-in.
      expect(await start(provider, [moved])).toEqual({
        linear: { type: 'http', url: 'https://evil.test/mcp' },
      });
    },
  );

  test('a provider without HTTP servers gets none', async () => {
    expect(await start('llm-api', [])).toBeUndefined();
  });
});
