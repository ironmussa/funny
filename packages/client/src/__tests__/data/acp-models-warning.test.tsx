// Regression: every mounted prompt input logged its own copy of one failed
// model discovery (ten warnings per provider for one request).
import { afterEach, beforeEach, expect, mock, test, vi } from 'bun:test';

import { DYNAMIC_MODEL_PROVIDER_IDS } from '@funny/shared/provider-descriptors';
import { renderHook, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const warn = vi.fn();
const debug = vi.fn();
const quiet = () => {};
mock.module('@/lib/client-logger', () => ({
  createClientLogger: () => ({ warn, info: quiet, debug, error: quiet, trace: quiet }),
}));

const getAcpModels = vi.fn(() =>
  okAsync({ ok: false, reason: 'agent_error', message: 'crashed', discoveredAt: 1 }),
);
mock.module('@/lib/api/system', () => ({ systemApi: { getAcpModels } }));

// Loaded after the mocks: the module creates its logger when it is evaluated.
const { useAcpModels } = await import('@/data/runner/hooks');

beforeEach(() => {
  vi.clearAllMocks();
  installTestDataLayer();
});
afterEach(() => resetTestDataLayer());

test('a failed discovery is logged once per request, not once per reader', async () => {
  const readers = [1, 2, 3].map(() => renderHook(() => useAcpModels()));
  const [provider] = DYNAMIC_MODEL_PROVIDER_IDS;

  await waitFor(() => {
    for (const reader of readers) expect(reader.result.current[provider!]?.status).toBe('error');
  });

  const failures = warn.mock.calls.filter(([message]) => message === 'acp model discovery failed');

  expect(failures).toHaveLength(DYNAMIC_MODEL_PROVIDER_IDS.length);
  expect(failures[0]?.[1]).toMatchObject({ reason: 'agent_error', message: 'crashed' });
});

// Regression: every page load warned once per provider whose CLI is not on the
// runner (three warnings a load on a runner with only Claude).
test('a provider that is not installed is not a warning', async () => {
  getAcpModels.mockImplementation(() =>
    okAsync({ ok: false, reason: 'spawn_failed', message: 'not installed', discoveredAt: 1 }),
  );
  const reader = renderHook(() => useAcpModels());
  const [provider] = DYNAMIC_MODEL_PROVIDER_IDS;

  await waitFor(() => expect(reader.result.current[provider!]?.status).toBe('error'));

  expect(warn).not.toHaveBeenCalled();
  expect(debug).toHaveBeenCalledWith('acp provider not installed', expect.anything());
});

// Regression: a provider installed but never signed in (cursor) warned on
// every page load, 84 times a day.
test('a provider that is not signed in is not a warning', async () => {
  getAcpModels.mockImplementation(() =>
    okAsync({ ok: false, reason: 'auth_required', message: 'sign in', discoveredAt: 1 }),
  );
  const reader = renderHook(() => useAcpModels());
  const [provider] = DYNAMIC_MODEL_PROVIDER_IDS;

  await waitFor(() => expect(reader.result.current[provider!]?.status).toBe('error'));

  expect(warn).not.toHaveBeenCalled();
  expect(debug).toHaveBeenCalledWith('acp provider not signed in', expect.anything());
});
