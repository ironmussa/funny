import { describe, expect, test, vi } from 'bun:test';

import type { AgentSettings } from '@funny/shared/contracts/agent-settings';

import { settingsToolDefinition } from '../../services/agent-settings-tool.js';

const SETTINGS: AgentSettings = {
  project: {
    name: 'Shop',
    newThreadMode: 'sandbox',
    provider: 'claude',
    model: 'sonnet',
    effort: null,
    permissionMode: 'autoEdit',
  },
  sandbox: {
    connection: {
      label: 'Machines',
      provider: 'railway',
      status: 'ready',
      size: 'small',
      variant: 'base',
    },
    factorySandbox: false,
    connections: [{ label: 'Machines', provider: 'railway', lastValidatedAt: null }],
    unavailable: null,
  },
  credentials: {
    claudeForSandboxes: true,
    github: false,
    providers: [{ id: 'openai', configured: false }],
  },
  githubApp: { access: 'not-installed' },
  factory: { enabled: true, flow: 'issue-to-merge' },
};

function settingsTool(answer: () => unknown) {
  const request = vi.fn(async (_type: string, _data: unknown) => answer());
  const definition = settingsToolDefinition({ threadId: 'current', userId: 'u1' }, request);
  const run = async (args: Record<string, unknown> = {}) => {
    const result = await definition.run(args, undefined);
    const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    return { isError: !!result.isError, text };
  };
  return { run, request };
}

describe('funny_settings_get', () => {
  test('asks as this thread, whatever the model sends, and says what is set up', async () => {
    const { run, request } = settingsTool(() => ({ settings: SETTINGS }));
    const { isError, text } = await run({ threadId: 'spoofed', userId: 'spoofed' });
    expect(request).toHaveBeenCalledWith('data:get_settings', { threadId: 'current' });
    expect(isError).toBe(false);
    for (const line of [
      '- new threads run in: sandbox',
      '- effort: (funny default)',
      '- connection: "Machines" (railway); size small, variant base',
      '- Claude for sandboxes: configured',
      '- GitHub connection or token: not configured',
      'GitHub App: connected, but not installed on the repository',
      'Issue factory: on, flow issue-to-merge',
    ]) {
      expect(text.split('\n')).toContain(line);
    }
  });

  test('says why no sandbox can start', async () => {
    const { run } = settingsTool(() => ({
      settings: {
        ...SETTINGS,
        sandbox: { ...SETTINGS.sandbox, unavailable: 'Commit not pushed.' },
      },
    }));
    expect((await run()).text).toContain('- can start: no. Commit not pushed.');
  });

  test('a refusal is returned as the server worded it', async () => {
    const { run } = settingsTool(() => ({ error: 'refused', message: 'This thread is shared.' }));
    expect(await run()).toEqual({ isError: true, text: 'This thread is shared.' });
  });

  test.each([
    [
      'a transport failure',
      () => {
        throw new Error('offline');
      },
    ],
    ['an answer of another shape', () => ({ settings: { project: {} } })],
    ['no answer', () => null],
  ])('%s is a short tool error', async (_name, answer) => {
    expect(await settingsTool(answer).run()).toEqual({
      isError: true,
      text: 'Could not read the settings.',
    });
  });
});
