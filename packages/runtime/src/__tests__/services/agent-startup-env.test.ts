/**
 * The variables funny sets for an agent (`buildAgentEnv`): the user's
 * provider keys and git identity. Moved from agent-lifecycle.test.ts
 * (openspec `agent-launch-plan`); where they go among the other layers is
 * agent-startup-launch-plan.test.ts.
 */
import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

const mocks = {
  getProviderKey: vi.fn(
    async (_userId?: string, _keyId?: string): Promise<string | undefined> => undefined,
  ),
  getGitIdentity: vi.fn(async (): Promise<{ name: string; email: string } | null> => null),
};

mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({
    profile: { getProviderKey: mocks.getProviderKey, getGitIdentity: mocks.getGitIdentity },
  }),
}));
mock.module('../../services/browser-automation/open-url-bridge.js', () => ({
  browserOpenEnv: () => ({}),
}));

import { buildAgentEnv } from '../../services/agent-startup/agent-env.js';

const start = (provider: 'claude' | 'gemini' | 'codex' | 'deepagent', userId?: string) =>
  buildAgentEnv({ threadId: 't1', userId, provider });

describe('buildAgentEnv', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getProviderKey.mockResolvedValue(undefined);
    mocks.getGitIdentity.mockResolvedValue(null);
  });

  test('injects provider API keys into agent env for gemini', async () => {
    mocks.getProviderKey.mockImplementation(async (_userId, keyId) =>
      keyId === 'gemini' ? 'gemini-secret' : undefined,
    );

    expect(await start('gemini', 'user-1')).toEqual({ GEMINI_API_KEY: 'gemini-secret' });
    expect(mocks.getProviderKey).toHaveBeenCalledWith('user-1', 'gemini');
  });

  test('injects multiple deepagent keys when configured', async () => {
    mocks.getProviderKey.mockImplementation(async (_userId, keyId) => {
      const keys: Record<string, string> = {
        gemini: 'gemini-key',
        openai: 'openai-key',
        minimax: 'minimax-key',
      };
      return keyId === undefined ? undefined : keys[keyId];
    });

    expect(await start('deepagent', 'user-1')).toEqual({
      GEMINI_API_KEY: 'gemini-key',
      OPENAI_API_KEY: 'openai-key',
      MINIMAX_API_KEY: 'minimax-key',
    });
  });

  test('omits env when provider keys are not configured', async () => {
    expect(await start('codex', 'user-1')).toBeUndefined();
    expect(mocks.getProviderKey).toHaveBeenCalledWith('user-1', 'openai');
  });

  test('injects git identity env vars from user profile', async () => {
    mocks.getGitIdentity.mockResolvedValue({ name: 'Ada', email: 'ada@example.com' });

    expect(await start('claude', 'user-1')).toEqual({
      GIT_AUTHOR_NAME: 'Ada',
      GIT_AUTHOR_EMAIL: 'ada@example.com',
      GIT_COMMITTER_NAME: 'Ada',
      GIT_COMMITTER_EMAIL: 'ada@example.com',
    });
    expect(mocks.getGitIdentity).toHaveBeenCalledWith('user-1');
  });

  test('merges git identity env with provider keys', async () => {
    mocks.getProviderKey.mockImplementation(async (_userId, keyId) =>
      keyId === 'gemini' ? 'gemini-secret' : undefined,
    );
    mocks.getGitIdentity.mockResolvedValue({ name: 'Ada', email: 'ada@example.com' });

    expect(await start('gemini', 'user-1')).toEqual({
      GEMINI_API_KEY: 'gemini-secret',
      GIT_AUTHOR_NAME: 'Ada',
      GIT_AUTHOR_EMAIL: 'ada@example.com',
      GIT_COMMITTER_NAME: 'Ada',
      GIT_COMMITTER_EMAIL: 'ada@example.com',
    });
  });

  test('skips env injection when thread has no userId', async () => {
    expect(await start('gemini')).toBeUndefined();
    expect(mocks.getProviderKey).not.toHaveBeenCalled();
  });
});
