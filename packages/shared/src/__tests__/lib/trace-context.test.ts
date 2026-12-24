import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';

import {
  activeTrace,
  parseTraceparent,
  runWithTrace,
  toTraceparent,
} from '../../lib/trace-context.js';

const TRACE = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };

afterEach(() => {
  setSystemTime();
});

describe('trace context', () => {
  test('reads the header it writes, and nothing malformed', () => {
    expect(parseTraceparent(toTraceparent(TRACE))).toEqual(TRACE);
    for (const header of [undefined, null, '', 'nonsense', `00-${'0'.repeat(32)}-x-01`]) {
      expect(parseTraceparent(header)).toBeNull();
    }
    expect(parseTraceparent(`00-${'0'.repeat(32)}-${'0'.repeat(16)}-00`)).toBeNull();
  });

  test('is active across awaits and only inside the operation', async () => {
    await runWithTrace(TRACE, async () => {
      await Bun.sleep(1);
      expect(activeTrace()).toEqual(TRACE);
    });
    expect(activeTrace()).toBeUndefined();
  });

  test('closes some time after the operation for what outlives it', async () => {
    const { promise: gate, resolve: open } = Promise.withResolvers<void>();
    let outlives: Promise<unknown> = Promise.resolve();
    await runWithTrace(TRACE, async () => {
      outlives = gate.then(() => activeTrace());
    });
    setSystemTime(new Date(Date.now() + 60_000));
    open();
    expect(await outlives).toBeUndefined();
  });
});
