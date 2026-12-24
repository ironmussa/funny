import { afterEach, describe, expect, test, vi, beforeEach, mock } from 'bun:test';
import { join, resolve, sep } from 'node:path';

import { stubEnv, unstubAllEnvs } from '@funny/test-kit';

const fsMocks = (() => ({
  readFile: vi.fn(),
  writeFile: vi.fn(),
}))();

const executeMock = (() => vi.fn())();

mock.module('node:fs/promises', () => ({
  readFile: fsMocks.readFile,
  writeFile: fsMocks.writeFile,
}));

mock.module('@funny/core/git', () => ({
  execute: executeMock,
  ProcessExecutionError: class ProcessExecutionError extends Error {
    exitCode: number;
    stderr: string;
    constructor(message: string, exitCode: number, stderr: string) {
      super(message);
      this.exitCode = exitCode;
      this.stderr = stderr;
    }
  },
}));

mock.module('../../utils/claude-executable.js', () => ({
  claudeBinaryPath: () => '/usr/bin/claude',
}));

import { loadProjectMcpServers } from '../../services/agent-startup/load-mcp-servers.js';
import { resetMcpListBackoffForTests } from '../../services/claude-mcp-list.js';
import { invalidateMcpListCache } from '../../services/mcp-list-cache.js';
import {
  listKnownMcpServers,
  listMcpServers,
  parseCodexMcpGetOutput,
  parseCodexMcpListOutput,
  toggleMcpServer,
} from '../../services/mcp-service.js';

const PROJECT = '/tmp/funny-project';
// The key the Claude CLI files a project under: '/' separators on Windows too.
const PROJECT_KEY = process.platform === 'win32' ? resolve(PROJECT).replaceAll(sep, '/') : PROJECT;
// Profile dirs are resolved to absolute paths (on Windows they gain the drive).
const WORK_PROFILE = resolve('/home/user/.claude-work');
const THREAD_ID = 'thread-mcp-integration';

function stubCliList(stdout: string) {
  executeMock.mockResolvedValue({ stdout, stderr: '', exitCode: 0 });
}

/** In-memory ~/.claude.json — writeFile updates what readFile returns on next read */
function useClaudeConfigStore(initial: Record<string, unknown>) {
  let config = structuredClone(initial);

  fsMocks.readFile.mockImplementation(async (path) => {
    if (String(path).endsWith('.mcp.json')) throw new Error('ENOENT');
    if (String(path).endsWith('.json')) return JSON.stringify(config);
    throw new Error(`unexpected read: ${path}`);
  });

  fsMocks.writeFile.mockImplementation(async (_path, data) => {
    config = JSON.parse(String(data));
  });

  return {
    getConfig: () => config,
  };
}

describe('MCP list + toggle integration', () => {
  afterEach(() => {
    unstubAllEnvs();
  });

  beforeEach(() => {
    // Hermetic: funny's runner exports CODEX_BINARY_PATH (bundled SDK binary),
    // which would otherwise replace the bare `codex` command these tests assert.
    stubEnv('CODEX_BINARY_PATH', '');
    stubEnv('CODEX_BIN', '');
    fsMocks.readFile.mockReset();
    fsMocks.writeFile.mockReset();
    executeMock.mockReset();
    resetMcpListBackoffForTests();
    invalidateMcpListCache();
    stubCliList('No MCP servers configured');
  });

  test('a timed-out `claude mcp list` lists the configured servers instead of none', async () => {
    useClaudeConfigStore({
      mcpServers: { neon: { type: 'http', url: 'https://mcp.neon.tech/mcp' } },
      projects: { [PROJECT_KEY]: {} },
    });
    executeMock.mockRejectedValue(new Error('Command timed out after 15000ms: claude mcp list'));

    const result = await listMcpServers(PROJECT);

    expect(result._unsafeUnwrap()).toEqual([
      {
        name: 'neon',
        provider: 'claude',
        type: 'http',
        source: 'user',
        url: 'https://mcp.neon.tech/mcp',
      },
    ]);
  });

  test('the known servers come from the config files, then from the last list', async () => {
    useClaudeConfigStore({
      mcpServers: { neon: { type: 'http', url: 'https://mcp.neon.tech/mcp' } },
      projects: { [PROJECT_KEY]: {} },
    });

    const cold = (await listKnownMcpServers(PROJECT))._unsafeUnwrap();
    expect(executeMock).not.toHaveBeenCalled();
    expect(cold.provisional).toBe(true);
    expect(cold.servers.map((s) => s.name)).toEqual(['neon']);

    stubCliList('plugin:docs: https://docs.example/mcp (HTTP) - ✓ Connected');
    const listed = (await listMcpServers(PROJECT))._unsafeUnwrap();
    expect((await listKnownMcpServers(PROJECT))._unsafeUnwrap()).toEqual({
      servers: listed,
      provisional: false,
    });

    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 10 * 60_000);
    try {
      // Expired: still what is known, but the CLI is worth asking again.
      expect((await listKnownMcpServers(PROJECT))._unsafeUnwrap()).toEqual({
        servers: listed,
        provisional: true,
      });
    } finally {
      clock.mockRestore();
    }
    expect(executeMock).toHaveBeenCalledTimes(1);
  });

  test('after `claude mcp list` fails, the next list does not run it again', async () => {
    useClaudeConfigStore({ projects: { [PROJECT_KEY]: {} } });
    executeMock.mockResolvedValue({ stdout: '', stderr: 'boom', exitCode: 1 });

    await listMcpServers(PROJECT);
    await listMcpServers(PROJECT);

    expect(executeMock).toHaveBeenCalledTimes(1);
  });

  test('listMcpServers surfaces user servers disabled only at root disabledMcpServers', async () => {
    useClaudeConfigStore({
      mcpServers: {
        codegraph: { type: 'stdio', command: 'codegraph', args: ['serve', '--mcp'] },
      },
      disabledMcpServers: ['codegraph'],
      projects: { [PROJECT_KEY]: {} },
    });

    const result = await listMcpServers(PROJECT);
    expect(result.isOk()).toBe(true);
    if (!result.isOk()) return;

    const codegraph = result.value.find((s) => s.name === 'codegraph');
    expect(codegraph).toMatchObject({
      disabled: true,
      source: 'user',
      type: 'stdio',
      command: 'codegraph',
    });
  });

  test('listMcpServers marks CLI-listed user server disabled when root disabledMcpServers matches', async () => {
    useClaudeConfigStore({
      mcpServers: {
        neon: { type: 'http', url: 'https://mcp.neon.tech/mcp' },
      },
      disabledMcpServers: ['neon'],
      projects: { [PROJECT_KEY]: {} },
    });

    stubCliList('neon: https://mcp.neon.tech/mcp (HTTP) - ✓ Connected\n');

    const result = await listMcpServers(PROJECT);
    expect(result.isOk()).toBe(true);
    if (!result.isOk()) return;

    expect(result.value).toHaveLength(1);
    expect(result.value[0]).toMatchObject({
      name: 'neon',
      disabled: true,
      source: 'user',
    });
  });

  test('disable → list → loadProjectMcpServers excludes server from agent config', async () => {
    useClaudeConfigStore({
      mcpServers: {
        codegraph: { type: 'stdio', command: 'codegraph', args: ['serve', '--mcp'] },
      },
      projects: { [PROJECT_KEY]: {} },
    });

    stubCliList('codegraph: codegraph serve --mcp - ✓ Connected\n');

    const disable = await toggleMcpServer({
      name: 'codegraph',
      projectPath: PROJECT,
      disabled: true,
    });
    expect(disable.isOk()).toBe(true);

    const listAfterDisable = await listMcpServers(PROJECT);
    expect(listAfterDisable.isOk()).toBe(true);
    if (!listAfterDisable.isOk()) return;
    expect(listAfterDisable.value.find((s) => s.name === 'codegraph')?.disabled).toBe(true);

    const loaded = await loadProjectMcpServers(THREAD_ID, PROJECT, 'claude');
    expect(loaded).toBeUndefined();
  });

  test('root disable → re-enable → list → loadProjectMcpServers includes server again', async () => {
    const store = useClaudeConfigStore({
      mcpServers: {
        codegraph: { type: 'stdio', command: 'codegraph', args: ['serve', '--mcp'] },
      },
      disabledMcpServers: ['codegraph'],
      projects: { [PROJECT_KEY]: {} },
    });

    stubCliList('No MCP servers configured');

    let listDisabled = await listMcpServers(PROJECT);
    expect(listDisabled.isOk()).toBe(true);
    if (!listDisabled.isOk()) return;
    expect(listDisabled.value.find((s) => s.name === 'codegraph')?.disabled).toBe(true);

    const enable = await toggleMcpServer({
      name: 'codegraph',
      projectPath: PROJECT,
      disabled: false,
    });
    expect(enable.isOk()).toBe(true);
    expect(store.getConfig().disabledMcpServers ?? []).toEqual([]);

    stubCliList('codegraph: codegraph serve --mcp - ✓ Connected\n');

    const listEnabled = await listMcpServers(PROJECT);
    expect(listEnabled.isOk()).toBe(true);
    if (!listEnabled.isOk()) return;
    const codegraph = listEnabled.value.find((s) => s.name === 'codegraph');
    expect(codegraph?.disabled).not.toBe(true);

    const loaded = await loadProjectMcpServers(THREAD_ID, PROJECT, 'claude');
    expect(loaded).toEqual({
      codegraph: {
        type: 'stdio',
        command: 'codegraph',
        args: ['serve', '--mcp'],
      },
    });
  });

  test('listMcpServers includes disabled .mcp.json server omitted from CLI output', async () => {
    fsMocks.readFile.mockImplementation(async (path) => {
      if (String(path).endsWith('.claude.json')) {
        return JSON.stringify({
          projects: {
            [PROJECT_KEY]: { disabledMcpjsonServers: ['supabase'] },
          },
        });
      }
      if (String(path).endsWith('.mcp.json')) {
        return JSON.stringify({
          mcpServers: {
            supabase: { type: 'stdio', command: 'npx', args: ['-y', 'mcp-supabase'] },
          },
        });
      }
      throw new Error(`unexpected read: ${path}`);
    });

    stubCliList('No MCP servers configured');

    const result = await listMcpServers(PROJECT);
    expect(result.isOk()).toBe(true);
    if (!result.isOk()) return;

    expect(result.value).toHaveLength(1);
    expect(result.value[0]).toMatchObject({
      name: 'supabase',
      disabled: true,
      source: 'project',
      type: 'stdio',
      command: 'npx',
      args: ['-y', 'mcp-supabase'],
    });
  });

  test('parseCodexMcpListOutput reads Codex table output without Claude servers', () => {
    const servers = parseCodexMcpListOutput(
      [
        'Name    Url                         Bearer Token Env Var  Status   Auth ',
        'linear  https://mcp.linear.app/mcp  -                     enabled  OAuth',
      ].join('\n'),
    );

    expect(servers).toEqual([
      expect.objectContaining({
        name: 'linear',
        provider: 'codex',
        type: 'http',
        url: 'https://mcp.linear.app/mcp',
        status: 'ok',
        source: 'user',
        toggleable: false,
      }),
    ]);
  });

  test('parseCodexMcpListOutput marks Codex OAuth servers that are not logged in', () => {
    const servers = parseCodexMcpListOutput(
      [
        'Name     Url                         Bearer Token Env Var  Status   Auth',
        'railway  https://mcp.railway.com      -                     enabled  Not logged in',
      ].join('\n'),
    );

    expect(servers).toEqual([
      expect.objectContaining({
        name: 'railway',
        provider: 'codex',
        type: 'http',
        url: 'https://mcp.railway.com',
        status: 'needs_auth',
        source: 'user',
        toggleable: false,
      }),
    ]);
  });

  test('parseCodexMcpGetOutput maps streamable_http to HTTP MCP config', () => {
    const server = parseCodexMcpGetOutput(
      'linear',
      [
        'linear',
        '  enabled: true',
        '  transport: streamable_http',
        '  url: https://mcp.linear.app/mcp',
        '  bearer_token_env_var: -',
      ].join('\n'),
    );

    expect(server).toMatchObject({
      name: 'linear',
      provider: 'codex',
      type: 'http',
      url: 'https://mcp.linear.app/mcp',
      status: 'ok',
      source: 'user',
      toggleable: false,
    });
  });

  test('listMcpServers uses Codex CLI when provider is codex', async () => {
    executeMock.mockImplementation(async (binary, args) => {
      expect(binary).toBe('codex');
      if (args[0] === 'mcp' && args[1] === 'list') {
        return {
          stdout:
            'Name    Url                         Bearer Token Env Var  Status   Auth \nlinear  https://mcp.linear.app/mcp  -                     enabled  OAuth\n',
          stderr: '',
          exitCode: 0,
        };
      }
      if (args[0] === 'mcp' && args[1] === 'get' && args[2] === 'linear') {
        return {
          stdout:
            'linear\n  enabled: true\n  transport: streamable_http\n  url: https://mcp.linear.app/mcp\n',
          stderr: '',
          exitCode: 0,
        };
      }
      throw new Error(`unexpected command: ${args.join(' ')}`);
    });

    const result = await listMcpServers(PROJECT, 'codex');

    expect(result.isOk()).toBe(true);
    if (!result.isOk()) return;
    expect(result.value).toEqual([
      expect.objectContaining({
        name: 'linear',
        provider: 'codex',
        type: 'http',
        url: 'https://mcp.linear.app/mcp',
      }),
    ]);
    expect(fsMocks.readFile).not.toHaveBeenCalled();
  });

  test('listMcpServers preserves Codex needs_auth status after reading details', async () => {
    executeMock.mockImplementation(async (binary, args) => {
      expect(binary).toBe('codex');
      if (args[0] === 'mcp' && args[1] === 'list') {
        return {
          stdout:
            'Name     Url                     Bearer Token Env Var  Status   Auth\nrailway  https://mcp.railway.com  -                     enabled  Not logged in\n',
          stderr: '',
          exitCode: 0,
        };
      }
      if (args[0] === 'mcp' && args[1] === 'get' && args[2] === 'railway') {
        return {
          stdout:
            'railway\n  enabled: true\n  transport: streamable_http\n  url: https://mcp.railway.com\n',
          stderr: '',
          exitCode: 0,
        };
      }
      throw new Error(`unexpected command: ${args.join(' ')}`);
    });

    const result = await listMcpServers(PROJECT, 'codex');

    expect(result.isOk()).toBe(true);
    if (!result.isOk()) return;
    expect(result.value).toEqual([
      expect.objectContaining({
        name: 'railway',
        provider: 'codex',
        type: 'http',
        url: 'https://mcp.railway.com',
        status: 'needs_auth',
      }),
    ]);
  });

  test('listMcpServers uses the selected Claude profile env and config file', async () => {
    useClaudeConfigStore({
      mcpServers: {
        work: { type: 'http', url: 'https://mcp.example.test/mcp' },
      },
      projects: { [PROJECT_KEY]: {} },
    });

    stubCliList('work: https://mcp.example.test/mcp (HTTP) - ✓ Connected\n');

    const result = await listMcpServers(PROJECT, 'claude', {
      claudeConfigDir: '/home/user/.claude-work',
    });

    expect(result.isOk()).toBe(true);
    expect(executeMock).toHaveBeenCalledWith(
      '/usr/bin/claude',
      ['mcp', 'list'],
      expect.objectContaining({
        cwd: PROJECT,
        env: { CLAUDE_CONFIG_DIR: WORK_PROFILE },
      }),
    );
    expect(fsMocks.readFile).toHaveBeenCalledWith(join(WORK_PROFILE, '.claude.json'), 'utf-8');
  });

  test('toggleMcpServer writes profile-specific Claude config', async () => {
    useClaudeConfigStore({
      mcpServers: {
        codegraph: { type: 'stdio', command: 'codegraph', args: ['serve', '--mcp'] },
      },
      projects: { [PROJECT_KEY]: {} },
    });

    const result = await toggleMcpServer({
      name: 'codegraph',
      projectPath: PROJECT,
      disabled: true,
      claudeConfigDir: '/home/user/.claude-work',
    });

    expect(result.isOk()).toBe(true);
    expect(fsMocks.writeFile).toHaveBeenCalledWith(
      join(WORK_PROFILE, '.claude.json'),
      expect.any(String),
      'utf-8',
    );
  });
});
