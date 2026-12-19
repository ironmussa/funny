/**
 * The board's run list poll (`factory.runsSince`): the first read takes the
 * whole list, a poll that finds it unchanged keeps the cached list (the same
 * array, so nothing re-renders), and a local write makes the next poll ask for
 * the whole list again.
 */
import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { okAsync } from 'neverthrow';

import type { DataLayer } from '@/data/data-layer';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const api = { listRuns: vi.fn(), listRunsSince: vi.fn() };
mock.module('@/lib/api/factory', () => ({ factoryApi: api }));

const { factoryRunsQuery, writeFactoryRun } = await import('@/data/factory/queries');
const { buildFactoryRun } = await import('@/data/factory/testing');

let layer: DataLayer;
beforeEach(() => {
  vi.clearAllMocks();
  layer = installTestDataLayer();
});
afterEach(() => resetTestDataLayer());

const read = () =>
  layer.queryClient.fetchQuery({ ...factoryRunsQuery('p1', () => layer), staleTime: 0 });

describe('factory run list poll', () => {
  test('an unchanged poll keeps the cached list and sends its version', async () => {
    const runs = [buildFactoryRun({ id: 'r1' })];
    api.listRunsSince.mockReturnValueOnce(okAsync({ version: 'v1', runs }));
    const first = await read();
    expect(first).toEqual(runs);
    expect(api.listRunsSince).toHaveBeenLastCalledWith('p1', undefined);

    api.listRunsSince.mockReturnValueOnce(okAsync({ version: 'v1', runs: null }));
    const second = await read();
    expect(api.listRunsSince).toHaveBeenLastCalledWith('p1', 'v1');
    expect(second).toBe(first);
    expect(api.listRuns).not.toHaveBeenCalled();
  });

  test('a changed list replaces the cache and its version', async () => {
    api.listRunsSince.mockReturnValueOnce(
      okAsync({ version: 'v1', runs: [buildFactoryRun({ id: 'r1' })] }),
    );
    await read();
    const changed = [buildFactoryRun({ id: 'r1', state: 'stopped' })];
    api.listRunsSince.mockReturnValueOnce(okAsync({ version: 'v2', runs: changed }));
    expect((await read()).map((run) => run.state)).toEqual(['stopped']);

    api.listRunsSince.mockReturnValueOnce(okAsync({ version: 'v2', runs: null }));
    await read();
    expect(api.listRunsSince).toHaveBeenLastCalledWith('p1', 'v2');
  });

  test('after a local write the next poll sends no version', async () => {
    api.listRunsSince.mockReturnValueOnce(
      okAsync({ version: 'v1', runs: [buildFactoryRun({ id: 'r1' })] }),
    );
    await read();
    writeFactoryRun('p1', buildFactoryRun({ id: 'r1', state: 'stopped' }), layer);

    api.listRunsSince.mockReturnValueOnce(
      okAsync({ version: 'v2', runs: [buildFactoryRun({ id: 'r1', state: 'stopped' })] }),
    );
    await read();
    expect(api.listRunsSince).toHaveBeenLastCalledWith('p1', undefined);
  });

  test('an unchanged answer for a version dropped meanwhile reads the whole list', async () => {
    api.listRunsSince.mockReturnValueOnce(
      okAsync({ version: 'v1', runs: [buildFactoryRun({ id: 'r1' })] }),
    );
    await read();
    api.listRunsSince.mockImplementationOnce(() => {
      // A write lands while the poll is in flight.
      writeFactoryRun('p1', buildFactoryRun({ id: 'r1', state: 'stopped' }), layer);
      return okAsync({ version: 'v1', runs: null });
    });
    api.listRuns.mockReturnValueOnce(okAsync([buildFactoryRun({ id: 'r1', state: 'merged' })]));
    expect((await read()).map((run) => run.state)).toEqual(['merged']);
    expect(api.listRuns).toHaveBeenCalledWith('p1');
  });
});
