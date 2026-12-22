import { afterEach, describe, expect, test } from 'bun:test';

import { createCheckoutScanner, setCheckoutScanListener } from '../git/checkout-scan.js';

const scanner = () => createCheckoutScanner((work) => work());
const count = (n: number) => n;

describe('createCheckoutScanner', () => {
  afterEach(() => setCheckoutScanListener(null));

  test('runs one scan at a time per checkout, and checkouts side by side', async () => {
    const scan = scanner();
    const running: Record<string, number> = {};
    const most: Record<string, number> = {};
    let together = 0;
    const work = (cwd: string) => async () => {
      running[cwd] = (running[cwd] ?? 0) + 1;
      most[cwd] = Math.max(most[cwd] ?? 0, running[cwd]);
      together = Math.max(
        together,
        Object.values(running).reduce((sum, n) => sum + n, 0),
      );
      await Bun.sleep(5);
      running[cwd]--;
      return 0;
    };

    await Promise.all([
      scan('status_summary', '/a', work('a'), count),
      scan('diff_summary', '/a/', work('a'), count),
      scan('uncommitted_stats', '/a', work('a'), count),
      scan('status_summary', '/b', work('b'), count),
    ]);

    expect(most).toEqual({ a: 1, b: 1 });
    expect(together).toBe(2);
  });

  test('a failed scan does not hold up the next one', async () => {
    const scan = scanner();
    const failed = scan('status_summary', '/a', () => Promise.reject(new Error('boom')), count);
    const next = scan('status_summary', '/a', async () => 7, count);
    await expect(failed).rejects.toThrow('boom');
    expect(await next).toBe(7);
  });

  test('reports each scan with its wait, its files and its failure', async () => {
    const seen: unknown[] = [];
    setCheckoutScanListener((started) => (result) => seen.push({ ...started, ...result }));
    const scan = scanner();

    await Promise.all([
      scan(
        'diff_summary',
        '/a',
        async () => {
          await Bun.sleep(20);
          return 3;
        },
        count,
      ),
      scan('status_summary', '/a', () => Promise.reject(new Error('boom')), count).catch(() => {}),
    ]);

    expect(seen).toEqual([
      { kind: 'diff_summary', cwd: '/a', queuedMs: expect.any(Number), files: 3 },
      {
        kind: 'status_summary',
        cwd: '/a',
        queuedMs: expect.any(Number),
        error: expect.stringContaining('boom'),
      },
    ]);
    expect((seen[1] as { queuedMs: number }).queuedMs).toBeGreaterThanOrEqual(15);
  });
});
