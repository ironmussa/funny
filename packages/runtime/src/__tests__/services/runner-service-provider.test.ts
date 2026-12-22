import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

const mocks = (() => ({
  remoteListProjectThreads: vi.fn(),
  remoteGetGithubToken: vi.fn(),
}))();

mock.module('../../services/remote-project-identity-client.js', () => ({
  remoteListProjectThreads: mocks.remoteListProjectThreads,
  remoteGetGithubToken: mocks.remoteGetGithubToken,
}));

import { createRunnerServiceProvider } from '../../services/runner-service-provider.js';

describe('runner service provider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.remoteListProjectThreads.mockResolvedValue([
      { id: 't1', projectId: 'p1', branch: 'main' },
      { id: 't2', projectId: 'p1', branch: 'feature' },
      { id: 't3', projectId: 'p1', branch: 'other' },
    ]);
  });

  test('loads project threads through the server data channel', async () => {
    const provider = createRunnerServiceProvider();

    const result = await provider.threads.listThreads({
      projectId: 'p1',
      userId: 'u1',
      isScratch: 'exclude',
      limit: 2,
      offset: 1,
    });

    expect(mocks.remoteListProjectThreads).toHaveBeenCalledWith('p1');
    expect(result).toEqual({
      threads: [
        { id: 't2', projectId: 'p1', branch: 'feature' },
        { id: 't3', projectId: 'p1', branch: 'other' },
      ],
      total: 3,
    });
  });

  describe('the owner’s GitHub token', () => {
    const proxyToken = process.env.FUNNY_LLM_PROXY_TOKEN;
    afterEach(() => {
      if (proxyToken === undefined) delete process.env.FUNNY_LLM_PROXY_TOKEN;
      else process.env.FUNNY_LLM_PROXY_TOKEN = proxyToken;
    });

    test('is not asked for on a sandbox runner, whose refusal failed every git view', async () => {
      process.env.FUNNY_LLM_PROXY_TOKEN = 'proxy-token';
      mocks.remoteGetGithubToken.mockRejectedValue(new Error('PERMISSION_DENIED'));

      const token = await createRunnerServiceProvider().profile.getGithubToken('u1', 'p1');

      expect(token).toBeNull();
      expect(mocks.remoteGetGithubToken).not.toHaveBeenCalled();
    });

    test('comes from the server on any other runner', async () => {
      delete process.env.FUNNY_LLM_PROXY_TOKEN;
      mocks.remoteGetGithubToken.mockResolvedValue('ghp_owner');

      const token = await createRunnerServiceProvider().profile.getGithubToken('u1', 'p1');

      expect(token).toBe('ghp_owner');
      expect(mocks.remoteGetGithubToken).toHaveBeenCalledWith('u1', 'p1');
    });
  });
});
