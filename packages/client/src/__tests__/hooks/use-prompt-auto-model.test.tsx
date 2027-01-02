import { expect, mock, test, vi } from 'bun:test';

import { renderHook } from '@testing-library/react';

const state: { available: boolean; builtins: string[] | null } = {
  available: false,
  builtins: null,
};
mock.module('@/data/model-router/hooks', () => ({
  useAutoModelAvailable: () => state.available,
}));
mock.module('@/data/runner/hooks', () => ({
  useProjectSandbox: () => ({ loading: false, sandbox: null }),
  useRunnerProviders: () => ({ activeBuiltins: state.builtins }),
}));
mock.module('@/hooks/use-unified-prompt-model-groups', () => ({
  useUnifiedPromptModelGroups: () => [
    {
      provider: 'claude',
      providerLabel: 'Claude',
      models: [{ value: 'claude:sonnet', label: 'Sonnet' }],
      disabled: state.builtins?.includes('!claude'),
    },
    {
      provider: 'codex',
      providerLabel: 'Codex',
      models: [{ value: 'codex:gpt-5.6-sol', label: 'Sol' }],
    },
  ],
}));

import { usePromptSelection } from '@/hooks/use-prompt-model-state';
import { useSettingsStore } from '@/stores/settings-store';

useSettingsStore.setState({ hiddenPromptModels: [] });

/** The composer of an open thread, or of a new one. */
const composerOf = (activeThreadModel: string, isNewThread = false) =>
  renderHook(() =>
    usePromptSelection({
      isNewThread,
      effectiveThreadId: isNewThread ? undefined : 't1',
      project: {
        resolvedProjectId: 'p1',
        defaultProvider: 'claude',
        defaultModel: isNewThread ? activeThreadModel : 'sonnet',
        defaultEffort: 'high',
        defaultPermissionMode: 'autoEdit',
        defaultThreadMode: 'local',
      },
      active: {
        activeThreadProvider: 'claude',
        activeThreadModel,
        activeThreadLastEffort: null,
        activeThreadRuntime: 'local',
        activeThreadPermissionMode: 'autoEdit',
        updateThreadPermissionMode: vi.fn(async () => true),
      },
    }),
  ).result.current.model;

test('a thread set to Auto keeps it before the server says it offers it', () => {
  expect(composerOf('funny-auto').unifiedModel).toBe('claude:funny-auto');
  // Nobody else is offered it meanwhile.
  const offered = composerOf('sonnet').unifiedModelGroups.map((group) => group.provider);
  expect(offered).toEqual(['claude', 'codex']);
});

test('a new thread on Auto keeps it when the provider it names is turned off', () => {
  Object.assign(state, { available: true, builtins: ['!claude'] });
  expect(composerOf('funny-auto', true).unifiedModel).toBe('codex:funny-auto');
  expect(composerOf('sonnet', true).unifiedModel).toBe('codex:gpt-5.6-sol');
});
