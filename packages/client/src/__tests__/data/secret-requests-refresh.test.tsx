// Regression: a secret request's card read its request every 4 s for as long
// as it waited (three waiting cards: 45 requests a minute). It now reads again
// when its thread's status changes, with a slow interval as a fallback.
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { waitFor } from '@funny/test-kit';
import { renderHook } from '@testing-library/react';
import { ResultAsync } from 'neverthrow';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const get = (() => vi.fn())();
mock.module('@/lib/api/secret-requests', () => ({ secretRequestsApi: { get } }));

import { useSecretRequest } from '@/data/secret-requests/hooks';
import {
  POLL_WHILE_PENDING_MS,
  refreshPendingSecretRequests,
} from '@/data/secret-requests/queries';

const answer = (state: string) => (threadId: string, id: string) =>
  ResultAsync.fromSafePromise(Promise.resolve({ id, threadId, state }));

describe('secret request refresh', () => {
  beforeEach(() => {
    installTestDataLayer();
    get.mockReset();
  });
  afterEach(() => resetTestDataLayer());

  test("a waiting request is read again when its thread's status changes", async () => {
    get.mockImplementation(answer('pending'));
    const { result } = renderHook(() => useSecretRequest('t1', 'r1'));
    await waitFor(() => expect(result.current.request?.state).toBe('pending'));
    expect(get).toHaveBeenCalledTimes(1);

    get.mockImplementation(answer('saved'));
    refreshPendingSecretRequests('t1');

    await waitFor(() => expect(result.current.request?.state).toBe('saved'));
    expect(get).toHaveBeenCalledTimes(2);
  });

  test('a decided request, or one of another thread, is left alone', async () => {
    get.mockImplementation(answer('saved'));
    const { result } = renderHook(() => useSecretRequest('t1', 'r1'));
    await waitFor(() => expect(result.current.request?.state).toBe('saved'));

    refreshPendingSecretRequests('t1');
    refreshPendingSecretRequests('t2');
    await Promise.resolve();

    expect(get).toHaveBeenCalledTimes(1);
  });

  test('the fallback interval is not a poll every few seconds', () => {
    expect(POLL_WHILE_PENDING_MS).toBeGreaterThanOrEqual(30_000);
  });
});
