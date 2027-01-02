import { expect, mock, test, vi } from 'bun:test';

import { renderHook } from '@testing-library/react';

const state = { available: false };
mock.module('@/data/model-router/hooks', () => ({
  useAutoModelAvailable: () => state.available,
}));
mock.module('@/data/runner/hooks', () => ({
  useProjectSandbox: () => ({ loading: false, sandbox: null }),
  useRunnerProviders: () => ({ activeBuiltins: null }),
}));
mock.module('@/hooks/use-unified-prompt-model-groups', () => ({
  useUnifiedPromptModelGroups: () => [
    {
      provider: 'claude',
      providerLabel: 'Claude',
      models: [{ value: 'claude:sonnet', label: 'Sonnet' }],
    },
  ],
}));

import { usePromptSelection } from '@/hooks/use-prompt-model-state';

/** The composer of an open sandbox thread. */
const composerOf = (activeThreadModel: string) =>
  renderHook(() =>
    usePromptSelection({
      isNewThread: false,
      effectiveThreadId: 't1',
      project: {
        resolvedProjectId: 'p1',
        defaultProvider: 'claude',
        defaultModel: 'sonnet',
        defaultEffort: 'high',
        defaultPermissionMode: 'autoEdit',
        defaultThreadMode: 'local',
      },
      active: {
        activeThreadProvider: 'claude',
        activeThreadModel,
        activeThreadLastEffort: null,
        activeThreadRuntime: 'sandbox',
        activeThreadPermissionMode: 'autoEdit',
        updateThreadPermissionMode: vi.fn(async () => true),
      },
    }),
  ).result.current.model;

test('a thread set to Auto keeps it before the server says it offers it', () => {
  expect(composerOf('funny-auto').unifiedModel).toBe('claude:funny-auto');
  // Nobody else is offered it meanwhile.
  const offered = composerOf('sonnet').unifiedModelGroups.map((group) => group.provider);
  expect(offered).toEqual(['claude']);
});
