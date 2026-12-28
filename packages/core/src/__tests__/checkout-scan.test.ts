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
      scan('/a', work('a'), count),
      scan('/a/', work('a'), count),
      scan('/a', work('a'), count),
      scan('/b', work('b'), count),
    ]);

    expect(most).toEqual({ a: 1, b: 1 });
    expect(together).toBe(2);
  });

  test('a failed scan does not hold up the next one', async () => {
    const scan = scanner();
    const failed = scan('/a', () => Promise.reject(new Error('boom')), count);
    const next = scan('/a', async () => 7, count);
    await expect(failed).rejects.toThrow('boom');
    expect(await next).toBe(7);
  });

  test('reports each scan with its wait, its files and its failure', async () => {
    const seen: unknown[] = [];
    setCheckoutScanListener((cwd) => (result) => seen.push({ cwd, ...result }));
    const scan = scanner();

    await Promise.all([
      scan(
        '/a',
        async () => {
          await Bun.sleep(20);
          return 3;
        },
        count,
      ),
      scan('/a', () => Promise.reject(new Error('boom')), count).catch(() => {}),
    ]);

    expect(seen).toEqual([
      { cwd: '/a', queuedMs: expect.any(Number), files: 3 },
      {
        cwd: '/a',
        queuedMs: expect.any(Number),
        error: expect.stringContaining('boom'),
      },
    ]);
    expect((seen[1] as { queuedMs: number }).queuedMs).toBeGreaterThanOrEqual(15);
  });
});
