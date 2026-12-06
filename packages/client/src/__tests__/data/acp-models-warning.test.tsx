// Regression: every mounted prompt input logged its own copy of one failed
// model discovery (ten warnings per provider for one request).
import { afterEach, beforeEach, expect, mock, test, vi } from 'bun:test';

import { DYNAMIC_MODEL_PROVIDER_IDS } from '@funny/shared/provider-manifests';
import { renderHook, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const warn = vi.fn();
const quiet = () => {};
mock.module('@/lib/client-logger', () => ({
  createClientLogger: () => ({ warn, info: quiet, debug: quiet, error: quiet, trace: quiet }),
}));

const getAcpModels = vi.fn(() =>
  okAsync({ ok: false, reason: 'auth_required', message: 'sign in', discoveredAt: 1 }),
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
  expect(failures[0]?.[1]).toMatchObject({ reason: 'auth_required', message: 'sign in' });
});
