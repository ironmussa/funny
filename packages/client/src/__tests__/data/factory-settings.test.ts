import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { advanceTimersByTimeAsync, waitFor } from '@funny/test-kit';
import { act, renderHook, waitFor as rtlWaitFor } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';

import type { FactorySettings } from '@/lib/api/factory';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

// Not hoisted under bun test: mock first, then load the modules that read the API.
const api = { getSettings: vi.fn() };
mock.module('@/lib/api/factory', () => ({ factoryApi: { getSettings: api.getSettings } }));

const { retryFactorySettings } = await import('@/data/factory/actions');
const { useFactorySettings, useFactorySettingsFailed } = await import('@/data/factory/hooks');
const { applyFactoryChanged, FACTORY_SETTINGS_RETRY_MS } = await import('@/data/factory/queries');

const settings: FactorySettings = {
  projectId: 'p1',
  enabled: true,
  mode: 'manual',
  label: 'ready-for-agent',
  flowName: 'issue-to-merge',
  maxConcurrent: 2,
  usageHoldPercent: 90,
  autoMerge: 'low_risk',
  sensitivePaths: [],
  sizeGateEnabled: false,
  maxLowRiskLines: 400,
  approvalAdjustMaxLines: 0,
  sizeIgnoredPaths: [],
  overlapIgnoredPaths: [],
  stageLimits: {},
  stepOverrides: {},
  stageAgents: {},
  batch: { size: 5, waitSeconds: 60 },
  dependencies: 'wait',
  tooBig: 'ask',
  commitSpecPath: '',
  holdPathsAwaitingApproval: false,
  prComments: false,
  prCommentBots: [],
  prCommentsSince: null,
  baseBranch: '',
  laneLabelPrefix: 'feature:',
  laneBranchPrefix: 'feature/',
  laneFinishBranch: '',
  blockedReason: null,
  updatedAt: '2026-11-21T00:00:00.000Z',
};

const down = () => errAsync({ type: 'INTERNAL', message: 'server restarting' });

function useSettingsState() {
  return { settings: useFactorySettings('p1'), failed: useFactorySettingsFailed('p1') };
}

beforeEach(() => {
  vi.clearAllMocks();
  installTestDataLayer();
});
afterEach(() => {
  vi.useRealTimers();
  resetTestDataLayer();
});

describe('factory settings read', () => {
  // The server answers with the last definition it read and announces a newer one.
  test('a settings change reported by the server reads them again', async () => {
    api.getSettings.mockReturnValue(okAsync(settings));
    const { result } = renderHook(() => useSettingsState());
    await rtlWaitFor(() => expect(result.current.settings?.maxConcurrent).toBe(2));

    api.getSettings.mockReturnValue(okAsync({ ...settings, maxConcurrent: 7 }));
    act(() => applyFactoryChanged({ projectId: 'p1', runIds: [], kinds: ['settings'] }));
    await rtlWaitFor(() => expect(result.current.settings?.maxConcurrent).toBe(7));
  });

  test('a failed read is reported as failed, not as "no factory"', async () => {
    api.getSettings.mockReturnValue(down());
    const { result } = renderHook(() => useSettingsState());
    await rtlWaitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.settings).toBeUndefined();
  });

  test('regression: a failed read is retried while shown, without remounting', async () => {
    vi.useFakeTimers();
    api.getSettings.mockReturnValueOnce(down()).mockReturnValue(okAsync(settings));
    const { result } = renderHook(() => useSettingsState());
    await act(() => waitFor(() => expect(result.current.failed).toBe(true)));

    await act(() => advanceTimersByTimeAsync(FACTORY_SETTINGS_RETRY_MS));
    await act(() => waitFor(() => expect(result.current.settings).toEqual(settings)));
    expect(result.current.failed).toBe(false);
  });

  test('a successful read does not poll', async () => {
    vi.useFakeTimers();
    api.getSettings.mockReturnValue(okAsync(null));
    const { result } = renderHook(() => useSettingsState());
    await act(() => waitFor(() => expect(result.current.settings).toBeNull()));

    await act(() => advanceTimersByTimeAsync(FACTORY_SETTINGS_RETRY_MS * 3));
    expect(api.getSettings).toHaveBeenCalledTimes(1);
  });

  test('retryFactorySettings reads them again at once', async () => {
    api.getSettings.mockReturnValueOnce(down()).mockReturnValue(okAsync(settings));
    const { result } = renderHook(() => useSettingsState());
    await rtlWaitFor(() => expect(result.current.failed).toBe(true));

    await act(() => retryFactorySettings('p1'));
    expect(result.current.settings).toEqual(settings);
  });
});
