// Regression: every mount of a transcript re-read the progress file of each
// finished check (34 reads per mount for one thread, queued behind each other).
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { renderHook, waitFor } from '@testing-library/react';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { fetchProgressFile } from '@/data/progress/queries';
import { useProgressFile } from '@/hooks/use-progress-file';

import { deferred, installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const api = (() => ({ readFile: vi.fn() }))();
mock.module('@/lib/api/system', () => ({ systemApi: { readFile: api.readFile } }));

interface Run {
  status: 'running' | 'done';
}

const parse = (raw: string) => ({ ok: true as const, value: JSON.parse(raw) as Run });
const isRunning = (run: Run) => run.status === 'running';
const PATH = '/tmp/checks/run-1.json';

beforeEach(() => {
  vi.clearAllMocks();
  installTestDataLayer();
});
afterEach(() => resetTestDataLayer());

describe('useProgressFile', () => {
  test('a finished run is read once, however often its card mounts', async () => {
    api.readFile.mockImplementation(() => okAsync({ content: '{"status":"done"}' }));

    const first = renderHook(() => useProgressFile(PATH, parse, isRunning));
    await waitFor(() => expect(first.result.current.kind).toBe('ready'));
    first.unmount();

    const second = renderHook(() => useProgressFile(PATH, parse, isRunning));

    expect(second.result.current).toEqual({ kind: 'ready', progress: { status: 'done' } });
    expect(api.readFile).toHaveBeenCalledTimes(1);
  });

  test('a run that is still going is not remembered', async () => {
    api.readFile.mockImplementation(() => okAsync({ content: '{"status":"running"}' }));

    const first = renderHook(() => useProgressFile(PATH, parse, isRunning));
    await waitFor(() => expect(first.result.current.kind).toBe('ready'));
    first.unmount();
    const calls = api.readFile.mock.calls.length;

    const second = renderHook(() => useProgressFile(PATH, parse, isRunning));

    expect(second.result.current.kind).toBe('loading');
    await waitFor(() => expect(api.readFile.mock.calls.length).toBeGreaterThan(calls));
  });

  test('a file that cannot be read is asked for again on the next mount', async () => {
    api.readFile.mockImplementation(() => errAsync({ type: 'INTERNAL', message: 'down' }));

    const first = renderHook(() => useProgressFile(PATH, parse, isRunning));
    await waitFor(() => expect(first.result.current.kind).toBe('error'));
    first.unmount();
    const calls = api.readFile.mock.calls.length;

    renderHook(() => useProgressFile(PATH, parse, isRunning));

    await waitFor(() => expect(api.readFile.mock.calls.length).toBeGreaterThan(calls));
  });
});

describe('fetchProgressFile', () => {
  test('readers of one file at the same moment share a request', async () => {
    const pending = deferred<{ content: string }>();
    api.readFile.mockImplementation(() => ResultAsync.fromSafePromise(pending.promise));

    const reads = [fetchProgressFile(PATH), fetchProgressFile(PATH)];
    await Promise.resolve();
    pending.resolve({ content: 'x' });
    const results = await Promise.all(reads);

    expect(results.map((result) => result._unsafeUnwrap())).toEqual(['x', 'x']);
    expect(api.readFile).toHaveBeenCalledTimes(1);
  });

  test('a later read asks the runner again: a running file changes', async () => {
    api.readFile.mockImplementation(() => okAsync({ content: 'x' }));

    await fetchProgressFile(PATH);
    await fetchProgressFile(PATH);

    expect(api.readFile).toHaveBeenCalledTimes(2);
  });
});
