/**
 * The board's run list poll (`factory.runsSince`): the first read takes the
 * whole list, a poll that finds it unchanged keeps the cached list (the same
 * array, so nothing re-renders), and a local write makes the next poll ask for
 * the whole list again.
 */
import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { QueryObserver } from '@tanstack/query-core';
import { okAsync, ResultAsync } from 'neverthrow';

import type { DataLayer } from '@/data/data-layer';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const api = { listRuns: vi.fn(), listRunsSince: vi.fn() };
mock.module('@/lib/api/factory', () => ({ factoryApi: api }));

const { factoryRunsQuery, refreshFactoryRuns, writeFactoryRun } =
  await import('@/data/factory/queries');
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

  test('a poll that answers changes keeps the other runs, and drops the removed ones', async () => {
    const [r1, r2, r3] = ['r1', 'r2', 'r3'].map((id) => buildFactoryRun({ id }));
    api.listRunsSince.mockReturnValueOnce(okAsync({ version: 'v1', runs: [r1, r2, r3] }));
    await read();
    const changed = buildFactoryRun({ id: 'r2', state: 'stopped' });
    api.listRunsSince.mockReturnValueOnce(
      okAsync({ version: 'v2', runs: null, changes: { ids: ['r2', 'r1'], runs: [changed] } }),
    );
    const list = await read();
    expect(list.map((run) => [run.id, run.state])).toEqual([
      ['r2', 'stopped'],
      ['r1', r1!.state],
    ]);

    api.listRunsSince.mockReturnValueOnce(okAsync({ version: 'v2', runs: null }));
    const cached = layer.queryClient.getQueryData<unknown>(['factory', 'runs', 'p1']);
    expect(await read()).toBe(cached as typeof list);
    expect(api.listRunsSince).toHaveBeenLastCalledWith('p1', 'v2');
    expect(api.listRuns).not.toHaveBeenCalled();
  });

  test('changes to a list a local write replaced meanwhile read the whole list', async () => {
    const r1 = buildFactoryRun({ id: 'r1' });
    api.listRunsSince.mockReturnValueOnce(okAsync({ version: 'v1', runs: [r1] }));
    await read();
    api.listRunsSince.mockImplementationOnce(() => {
      writeFactoryRun('p1', buildFactoryRun({ id: 'r1', state: 'stopped' }), layer);
      return okAsync({ version: 'v2', runs: null, changes: { ids: ['r1'], runs: [] } });
    });
    api.listRuns.mockReturnValueOnce(okAsync([buildFactoryRun({ id: 'r1', state: 'merged' })]));
    expect((await read()).map((run) => run.state)).toEqual(['merged']);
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

  // Regression: several issues sent in a row left the list without them ("Send to
  // factory" on issues the factory worked on). A read that a newer one cancelled
  // left its version, so the next read took the old list for the current one.
  test('a cancelled read does not leave its version on the list it never replaced', async () => {
    const r1 = buildFactoryRun({ id: 'r1' });
    const r2 = buildFactoryRun({ id: 'r2' });
    api.listRunsSince.mockReturnValueOnce(okAsync({ version: 'v1', runs: [r1] }));
    await read();

    // The server: `v2` has both runs, whatever version the caller holds but `v2`.
    const answers: (() => void)[] = [];
    api.listRunsSince.mockImplementation((_projectId: string, version?: string) =>
      ResultAsync.fromSafePromise(
        new Promise((resolve) => {
          answers.push(() =>
            resolve(
              version === 'v2'
                ? { version: 'v2', runs: null }
                : { version: 'v2', runs: null, changes: { ids: ['r2', 'r1'], runs: [r2] } },
            ),
          );
        }),
      ),
    );
    api.listRuns.mockReturnValue(okAsync([r2, r1]));
    const observer = new QueryObserver(
      layer.queryClient,
      factoryRunsQuery('p1', () => layer),
    );
    const stop = observer.subscribe(() => {});
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    refreshFactoryRuns('p1', layer);
    refreshFactoryRuns('p1', layer);
    answers[0]();
    await settle();
    refreshFactoryRuns('p1', layer);
    // The newest answer comes before the one it cancelled.
    for (const answer of answers.toReversed()) answer();
    await settle();
    await settle();

    expect(observer.getCurrentResult().data?.map((run) => run.id)).toEqual(['r2', 'r1']);
    stop();
  });
});
