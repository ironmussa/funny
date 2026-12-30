import { describe, expect, mock, test, vi } from 'bun:test';

import { waitFor } from '@funny/test-kit';

import * as telemetry from '../../lib/telemetry.js';

const metric = vi.fn();
mock.module('../../lib/telemetry.js', () => ({ ...telemetry, metric }));

const { gitPackBytesFromSmaps, parseSmapsRollup, startMemoryMonitor } =
  await import('../../services/memory-monitor.js');

describe('startMemoryMonitor', () => {
  test('every point names its process, so two runners are not one series', async () => {
    startMemoryMonitor();
    await waitFor(() =>
      expect(metric.mock.calls.map(([name]) => name)).toContain('runner.memory.heap_objects'),
    );
    for (const [, , options] of metric.mock.calls) {
      expect(options.attributes.pid).toBe(process.pid);
    }
    // How many symbol indexes the runner keeps (#887): a count, naming no project.
    expect(metric).toHaveBeenCalledWith('runner.memory.symbol_indexes', 0, {
      type: 'gauge',
      unit: '{index}',
      attributes: { pid: process.pid },
    });
  });
});

describe('parseSmapsRollup', () => {
  test('reads RSS, anonymous and file pages in bytes', () => {
    const text = [
      '00400000-7fff [rollup]',
      'Rss:             1456772 kB',
      'Pss_File:          37097 kB',
      'Anonymous:        947396 kB',
    ].join('\n');
    expect(parseSmapsRollup(text)).toEqual({
      rssBytes: 1456772 * 1024,
      anonBytes: 947396 * 1024,
      fileBytes: 37097 * 1024,
    });
  });
});

describe('gitPackBytesFromSmaps', () => {
  test('sums the resident pages of mapped git packs only', () => {
    const text = [
      '7f00-7f10 r--s 00000000 08:02 1 /repo/.git/objects/pack/pack-abc.pack',
      'Size:            5000 kB',
      'Rss:             3000 kB',
      '7f10-7f20 r--s 00000000 08:02 2 /repo/.git/objects/pack/multi-pack-index',
      'Rss:              100 kB',
      '7f20-7f30 r--s 00000000 08:02 3 /repo/.git/worktrees/w/objects/pack/pack-d.idx',
      'Rss:               10 kB',
      '7f30-7f40 r-xp 00000000 08:02 4 /usr/lib/libc.so.6',
      'Rss:             2000 kB',
      '7f40-7f50 rw-p 00000000 00:00 0 ',
      'Rss:             9000 kB',
    ].join('\n');
    expect(gitPackBytesFromSmaps(text)).toBe((3000 + 100 + 10) * 1024);
  });
});
