import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { renderHook, waitFor } from '@testing-library/react';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { useAcpPromptModels, type ModelGroup } from '@/hooks/use-acp-prompt-models';

import { deferred, installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const api = (() => ({ getAcpModels: vi.fn() }))();
mock.module('@/lib/api/system', () => ({ systemApi: { getAcpModels: api.getAcpModels } }));

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const BASE_GROUPS: ModelGroup[] = [
  {
    provider: 'claude',
    providerLabel: 'Claude',
    models: [{ value: 'claude:sonnet', label: 'Sonnet' }],
  },
  {
    provider: 'pi',
    providerLabel: 'Pi',
    models: [{ value: 'pi:default', label: 'Pi (configured default)' }],
  },
  {
    provider: 'cursor',
    providerLabel: 'Cursor',
    models: [{ value: 'cursor:default', label: 'Cursor (configured default)' }],
  },
  {
    provider: 'antigravity',
    providerLabel: 'Antigravity',
    models: [{ value: 'antigravity:default', label: 'Antigravity (configured default)' }],
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  installTestDataLayer();
});

afterEach(() => resetTestDataLayer());

describe('useAcpPromptModels', () => {
  test('omits synthetic discovery error options when provider discovery fails', async () => {
    api.getAcpModels.mockImplementation((provider: string) => {
      if (provider === 'pi') {
        return okAsync({
          ok: true,
          models: [{ modelId: 'm1', name: 'Model 1' }],
          currentModelId: 'm1',
          discoveredAt: 1,
        });
      }
      if (provider === 'cursor') {
        return okAsync({
          ok: false,
          reason: 'auth_required',
          message: 'Not signed in',
          discoveredAt: 1,
        });
      }
      return errAsync({ type: 'INTERNAL', message: 'discovery failed' });
    });

    const { result } = renderHook(() => useAcpPromptModels(BASE_GROUPS));

    await waitFor(() => {
      const pi = result.current.find((g) => g.provider === 'pi');
      const cursor = result.current.find((g) => g.provider === 'cursor');
      const antigravity = result.current.find((g) => g.provider === 'antigravity');
      expect(pi?.models.map((m) => m.value)).toEqual(['pi:default', 'pi:m1']);
      expect(cursor?.models.map((m) => m.value)).toEqual(['cursor:default']);
      expect(antigravity?.models.map((m) => m.value)).toEqual(['antigravity:default']);
    });

    const cursor = result.current.find((g) => g.provider === 'cursor');
    const antigravity = result.current.find((g) => g.provider === 'antigravity');
    const claude = result.current.find((g) => g.provider === 'claude');

    expect(cursor?.models).toEqual([
      { value: 'cursor:default', label: 'Cursor (configured default)' },
    ]);
    expect(antigravity?.models).toEqual([
      { value: 'antigravity:default', label: 'Antigravity (configured default)' },
    ]);
    expect(claude?.models).toEqual([{ value: 'claude:sonnet', label: 'Sonnet' }]);
    // Each says why its models are missing.
    expect(cursor?.modelsProblem).toBe('signed-out');
    expect(antigravity?.modelsProblem).toBe('not-loaded');
    expect(claude?.modelsProblem).toBeUndefined();
  });

  test('a provider that is not installed reports no problem with its models', async () => {
    api.getAcpModels.mockImplementation(() =>
      okAsync({ ok: false, reason: 'spawn_failed', message: 'not installed', discoveredAt: 1 }),
    );
    const { result } = renderHook(() => useAcpPromptModels(BASE_GROUPS));
    await waitFor(() =>
      expect(result.current.find((g) => g.provider === 'pi')?.models).toHaveLength(1),
    );
    expect(result.current.every((g) => g.modelsProblem === undefined)).toBe(true);
  });

  test('disables the loading placeholder so it cannot be selected as a model', () => {
    const pending = deferred<{
      ok: true;
      models: [];
      currentModelId: null;
      discoveredAt: number;
    }>();
    api.getAcpModels.mockImplementation(() => ResultAsync.fromSafePromise(pending.promise));

    const { result } = renderHook(() => useAcpPromptModels(BASE_GROUPS));

    const antigravity = result.current.find((g) => g.provider === 'antigravity');
    expect(antigravity?.models).toEqual([
      { value: 'antigravity:default', label: 'Antigravity (configured default)' },
      { value: 'antigravity:__loading__', label: 'Loading models…', disabled: true },
    ]);
  });
});
