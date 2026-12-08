import { describe, expect, test, vi } from 'bun:test';

import { RemoteThreadDataClient } from '../../services/remote-thread-data-client.js';

function setup() {
  let now = 1_000;
  const request = vi.fn(async (type: string, body: any) =>
    type === 'data:get_thread' ? { thread: { id: body.threadId } } : { type: 'data:ack' },
  );
  const client = new RemoteThreadDataClient(request as any, () => now);
  return { client, request, advance: (ms: number) => (now += ms) };
}

describe('RemoteThreadDataClient thread cache', () => {
  test('an expired entry is dropped when it is read', async () => {
    const { client, request, advance } = setup();
    await client.getThread('t-1');
    expect(client.cachedThreadCount).toBe(1);

    advance(10_000);
    const pending = client.getThread('t-1');
    expect(client.cachedThreadCount).toBe(0);
    await pending;
    expect(request).toHaveBeenCalledTimes(2);
  });

  test('deleting a thread forgets its cached row', async () => {
    const { client, request } = setup();
    await client.getThread('t-1');

    await client.deleteThread('t-1');

    expect(client.cachedThreadCount).toBe(0);
    await client.getThread('t-1');
    expect(request.mock.calls.filter(([type]) => type === 'data:get_thread')).toHaveLength(2);
  });
});
