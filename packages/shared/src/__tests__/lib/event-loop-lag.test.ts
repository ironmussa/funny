import { describe, expect, test } from 'bun:test';

import { createLagReader, startEventLoopLagMonitor } from '@funny/shared/lib/event-loop-lag';

function block(ms: number) {
  const end = performance.now() + ms;
  while (performance.now() < end);
}

describe('createLagReader', () => {
  test('reports only how late a sample is, from 100 ms', () => {
    const read = createLagReader(0);
    expect(read(100)).toBeNull(); // on time
    expect(read(290)).toBeNull(); // 90 ms late
    expect(read(890)).toBe(500); // due at 390
    expect(read(990)).toBeNull(); // one block is reported once
  });

  test('ignores the time the computer was suspended', () => {
    const read = createLagReader(0);
    expect(read(3_600_000)).toBeNull();
    expect(read(3_600_100)).toBeNull();
  });
});

describe('startEventLoopLagMonitor', () => {
  test('records a blocked loop, and nothing once stopped', async () => {
    const seen: { name: string; value: number; unit: string }[] = [];
    const monitor = startEventLoopLagMonitor((name, value, { unit }) =>
      seen.push({ name, value, unit }),
    );
    block(400);
    await Bun.sleep(20);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ name: 'process.event_loop.lag', unit: 'ms' });
    expect(seen[0]!.value).toBeGreaterThanOrEqual(290);

    monitor.stop();
    block(300);
    await Bun.sleep(20);
    expect(seen).toHaveLength(1);
  });
});
