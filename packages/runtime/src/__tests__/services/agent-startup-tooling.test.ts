/**
 * The tools a start resolves: project MCP servers and the Deep Agent
 * template. Moved from agent-lifecycle.test.ts (openspec `agent-launch-plan`);
 * how they reach the agent's options and system prefix is
 * agent-startup-launch-plan.test.ts.
 */
import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

const mocks = {
  loadProjectMcpServers: vi.fn(async (..._args: unknown[]) => ({
    'test-server': { name: 'test-server' },
  })),
  remoteGetAgentTemplate: vi.fn(),
};

mock.module('../../services/agent-startup/load-mcp-servers.js', () => ({
  loadProjectMcpServers: (...args: unknown[]) => mocks.loadProjectMcpServers(...args),
}));
mock.module('../../services/remote-thread-data-client.js', () => ({
  remoteGetAgentTemplate: (...args: unknown[]) => mocks.remoteGetAgentTemplate(...args),
  remoteUpdateThread: vi.fn(async () => undefined),
}));

import { resolveAgentTooling } from '../../services/agent-startup/agent-tooling.js';
import { resolveAgentTemplate } from '../../services/agent-startup/resolve-agent-template.js';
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

const deepagent = (overrides: Partial<RuntimeThreadRecord>, provider = 'deepagent' as const) =>
  resolveAgentTemplate({
    threadId: 't1',
    thread: thread(overrides),
    provider,
    mcpServers: { 'test-server': { name: 'test-server' } } as never,
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.remoteGetAgentTemplate.mockResolvedValue(undefined);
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

describe('resolveAgentTemplate — deep agent templates', () => {
  test('resolves builtin template tools and system prompt for deepagent', async () => {
    const tooling = await deepagent({ agentTemplateId: '__builtin__code-reviewer' });

    expect(mocks.remoteGetAgentTemplate).not.toHaveBeenCalled();
    expect(tooling.disallowedTools).toEqual(
      expect.arrayContaining(['write_file', 'edit_file', 'execute']),
    );
    expect(tooling.systemPrompt).toEqual(expect.stringContaining('You are a code reviewer'));
  });

  test('loads remote template, interpolates variables, and wires runtime fields', async () => {
    mocks.remoteGetAgentTemplate.mockResolvedValue({
      id: 'custom-template',
      name: 'Custom Agent',
      systemPrompt: 'Hello {{NAME}} from {{MISSING}}',
      systemPromptMode: 'prepend',
      disallowedTools: JSON.stringify(['bash']),
      mcpServers: JSON.stringify([{ name: 'remote-mcp', command: 'node' }]),
      builtinSkillsDisabled: JSON.stringify(['search']),
      customSkillPaths: JSON.stringify(['/skills/custom']),
      agentName: 'custom-agent',
    });

    const tooling = await deepagent({
      agentTemplateId: 'custom-template',
      templateVariables: { NAME: 'Funny' },
    });

    expect(mocks.remoteGetAgentTemplate).toHaveBeenCalledWith('custom-template');
    expect(tooling.disallowedTools).toEqual(['bash']);
    expect(tooling.mcpServers).toEqual(
      expect.objectContaining({
        'test-server': { name: 'test-server' },
        'remote-mcp': { name: 'remote-mcp', command: 'node' },
      }),
    );
    expect(tooling.systemPrompt).toBe('Hello Funny from {{MISSING}}');
    expect(tooling.builtinSkillsDisabled).toEqual(['search']);
    expect(tooling.customSkillPaths).toEqual(['/skills/custom']);
    expect(tooling.agentName).toBe('custom-agent');
  });

  test('continues startup when remote template lookup fails', async () => {
    mocks.remoteGetAgentTemplate.mockRejectedValue(new Error('network down'));

    const tooling = await deepagent({ agentTemplateId: 'broken-template' });

    expect(tooling.systemPrompt).toBeUndefined();
    expect(tooling.disallowedTools).toBeUndefined();
  });

  test('keeps already-merged template tools when template variables are malformed', async () => {
    mocks.remoteGetAgentTemplate.mockResolvedValue({
      id: 'custom-template',
      name: 'Custom Agent',
      systemPrompt: 'Hello {{NAME}}',
      disallowedTools: JSON.stringify(['bash']),
      builtinSkillsDisabled: JSON.stringify(['search']),
    });

    const tooling = await deepagent({
      agentTemplateId: 'custom-template',
      templateVariables: '{not-json',
    });

    expect(tooling.disallowedTools).toEqual(['bash']);
    expect(tooling.systemPrompt).toBeUndefined();
    expect(tooling.builtinSkillsDisabled).toBeUndefined();
  });

  test('ignores template resolution for non-deepagent providers', async () => {
    const tooling = await deepagent(
      { agentTemplateId: '__builtin__code-reviewer' },
      'claude' as never,
    );

    expect(mocks.remoteGetAgentTemplate).not.toHaveBeenCalled();
    expect(tooling.systemPrompt).toBeUndefined();
    expect(tooling.disallowedTools).toBeUndefined();
  });
});
