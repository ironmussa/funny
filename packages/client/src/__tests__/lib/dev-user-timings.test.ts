import { describe, expect, test } from 'bun:test';

import { keepUserTimingsBounded } from '@/lib/dev-user-timings';

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('keepUserTimingsBounded', () => {
  test('clears the measures React records, which nothing else removes', async () => {
    performance.clearMeasures();
    for (let i = 0; i < 50; i++) performance.measure(`render-${i}`, { start: 0, end: 1 });
    expect(performance.getEntriesByType('measure').length).toBe(50);

    const stop = keepUserTimingsBounded(performance, 10);
    await sleep(60);
    stop();

    expect(performance.getEntriesByType('measure').length).toBe(0);
  });

  test('stops clearing once stopped', async () => {
    let clears = 0;
    const buffer = { clearMeasures: () => void clears++, clearMarks: () => {} };

    const stop = keepUserTimingsBounded(buffer, 10);
    await sleep(60);
    stop();
    const clearsAtStop = clears;
    await sleep(60);

    expect(clearsAtStop).toBeGreaterThan(0);
    expect(clears).toBe(clearsAtStop);
  });
});
