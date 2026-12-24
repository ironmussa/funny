import { afterEach, describe, expect, test } from 'bun:test';

import { runWithTrace } from '@funny/shared/lib/trace-context';

import { traceFormat } from '../../lib/logger.js';
import { clearThreadTrace, setThreadTrace } from '../../lib/thread-trace.js';

const RUN = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };
const REQUEST = { traceId: 'c'.repeat(32), spanId: 'd'.repeat(16) };
const linked = (fields: { threadId?: string }) =>
  traceFormat().transform({ level: 'info', message: 'x', ...fields });

afterEach(() => {
  clearThreadTrace('t1');
});

describe('trace of a runtime log', () => {
  test("is its thread's agent run outside of a request", () => {
    setThreadTrace('t1', RUN);

    expect(linked({ threadId: 't1' })).toMatchObject(RUN);
    expect(linked({ threadId: 't2' })).not.toHaveProperty('traceId');
    expect(linked({})).not.toHaveProperty('traceId');
  });

  test('is the request it was written in, when there is one', async () => {
    setThreadTrace('t1', RUN);

    await runWithTrace(REQUEST, async () => {
      expect(linked({ threadId: 't1' })).toMatchObject(REQUEST);
    });
  });
});
