/**
 * A running job's last output line is polled; a job that prints nothing is
 * read less and less often instead of every 5 seconds.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { okAsync } from 'neverthrow';

import { jobLastLineQuery, jobLogPollMs, type JobLastLine } from '@/data/background/job-log';
import type { DataLayer } from '@/data/data-layer';
import { jobsApi } from '@/lib/api/jobs';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

let layer: DataLayer;
let output = '';
let readLog: ReturnType<typeof spyOn>;
beforeEach(() => {
  layer = installTestDataLayer();
  output = '';
  readLog = spyOn(jobsApi, 'readLog').mockImplementation(() =>
    okAsync({
      output,
      offset: output.length,
      size: output.length,
      status: 'running',
      exitCode: null,
    }),
  );
});
afterEach(() => {
  readLog.mockRestore();
  resetTestDataLayer();
});

const read = (): Promise<JobLastLine> =>
  layer.queryClient.fetchQuery({ ...jobLastLineQuery('job-1'), staleTime: 0 });

describe('job log poll', () => {
  test('waits longer after each read that found the log unchanged, up to 30 s', () => {
    expect([0, 1, 2, 3, 4, 20].map(jobLogPollMs)).toEqual([
      5_000, 10_000, 20_000, 30_000, 30_000, 30_000,
    ]);
  });

  test('counts unchanged reads and starts over when the log grows', async () => {
    output = 'building\n';
    expect((await read()).unchangedReads).toBe(0);
    expect((await read()).unchangedReads).toBe(1);
    expect((await read()).unchangedReads).toBe(2);

    output = 'building\ndone\n';
    const grown = await read();
    expect(grown).toMatchObject({ line: 'done', unchangedReads: 0 });
  });

  test('the query polls at the pace its last read set', async () => {
    output = 'building\n';
    const query = jobLastLineQuery('job-1');
    const pace = async () =>
      query.refetchInterval({ state: { status: 'success', data: await read() } });
    expect(await pace()).toBe(5_000);
    expect(await pace()).toBe(10_000);
  });
});
