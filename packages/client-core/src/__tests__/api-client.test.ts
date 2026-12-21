import { describe, expect, test } from 'bun:test';

import {
  createApiClient,
  SHARED_GET_WINDOW_MS,
  normalizeRoute,
  type ApiClientDependencies,
  type ApiClientError,
} from '../api-client';
import { createEndpointPolicy } from '../endpoint-policy';
import type { CircuitState } from '../stores/circuit-breaker';
import { createInMemoryPlatform } from '../testing/in-memory-platform';

function response(status: number, body: unknown) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { status, ok: status >= 200 && status < 300, headers: {}, text: async () => text };
}

interface CircuitCounters {
  state: CircuitState;
  failures: number;
  successes: number;
}

function createDependencies(
  request: NonNullable<Parameters<typeof createInMemoryPlatform>[0]>['request'],
) {
  const host = createInMemoryPlatform({ request });
  const circuit: CircuitCounters = {
    state: 'closed',
    failures: 0,
    successes: 0,
  };
  const time = { now: 100 };
  const unauthorized: string[] = [];
  const metrics: { name: string; value: number; attributes: Record<string, string> }[] = [];
  const spanStatuses: (string | undefined)[] = [];
  const nextTasks: (() => void)[] = [];
  const failures: Parameters<
    NonNullable<ApiClientDependencies['telemetry']['reportFailure']>
  >[0][] = [];
  const dependencies: ApiClientDependencies = {
    transport: host.platform.transport,
    endpointPolicy: createEndpointPolicy(host.platform.transport.environment),
    clock: () => time.now,
    telemetry: {
      startSpan: () => ({
        traceparent: 'trace',
        end: (status) => {
          spanStatuses.push(status);
        },
      }),
      metric: (name, value, options) => {
        metrics.push({ name, value, attributes: options.attributes });
      },
      reportFailure: (failure) => failures.push(failure),
    },
    circuitBreaker: {
      snapshot: () => circuit,
      recordFailure: () => circuit.failures++,
      recordSuccess: () => circuit.successes++,
    },
    onUnauthorized: (path) => unauthorized.push(path),
    networkFriendlyMessage: () => 'Check your connection',
    nextTask: (callback) => nextTasks.push(callback),
  };
  return {
    client: createApiClient(dependencies),
    circuit,
    unauthorized,
    failures,
    dependencies,
    time,
    metrics,
    spanStatuses,
    nextTasks,
  };
}

/** A transport whose answers the test releases, and what it was asked. */
function heldTransport() {
  const asked: { url: string; method: string; aborted: () => boolean }[] = [];
  const releases: ((body: unknown) => void)[] = [];
  const request: Parameters<typeof createDependencies>[0] = (sent) => {
    asked.push({
      url: sent.url,
      method: sent.method,
      aborted: () => sent.cancellation?.aborted === true,
    });
    return new Promise((resolve) => {
      releases.push((body) => resolve(response(200, body)));
    });
  };
  return { asked, request, release: (index: number, body: unknown) => releases[index](body) };
}

/** A cancellation the test aborts. */
function cancellable() {
  const listeners = new Set<() => void>();
  const state = { aborted: false };
  return {
    cancellation: {
      get aborted() {
        return state.aborted;
      },
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    abort() {
      state.aborted = true;
      for (const listener of listeners) listener();
    },
  };
}

describe('identical GETs in the same instant', () => {
  test('share one request, and each caller gets its own value', async () => {
    const transport = heldTransport();
    const fixture = createDependencies(transport.request);
    const first = fixture.client.request<{ n: number[] }>('/worktrees?projectId=p1');
    fixture.time.now += 8;
    const second = fixture.client.request<{ n: number[] }>('/worktrees?projectId=p1');
    expect(transport.asked).toHaveLength(1);
    transport.release(0, { n: [1] });
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual({ n: [1] });
    expect(b).toEqual({ n: [1] });
    // One caller changing its value must not change the other's.
    expect(a).not.toBe(b);
    expect(fixture.metrics.filter((m) => m.name === 'http.client.shared')).toHaveLength(1);
  });

  test('do not share across paths, queries or headers', async () => {
    const transport = heldTransport();
    const fixture = createDependencies(transport.request);
    void fixture.client.request('/files?path=a');
    void fixture.client.request('/files?path=b');
    void fixture.client.request('/files?path=a', { headers: { 'X-Funny-Thread-Id': 't1' } });
    void fixture.client.request('/files?path=a', { headers: { 'X-Funny-Thread-Id': 't2' } });
    expect(transport.asked).toHaveLength(4);
  });

  test('a GET that starts later asks again', async () => {
    const transport = heldTransport();
    const fixture = createDependencies(transport.request);
    void fixture.client.request('/git/t1/status');
    fixture.time.now += SHARED_GET_WINDOW_MS;
    void fixture.client.request('/git/t1/status');
    expect(transport.asked).toHaveLength(2);
  });

  test('a GET that starts after a write asks again', async () => {
    const transport = heldTransport();
    const fixture = createDependencies(transport.request);
    void fixture.client.request('/git/t1/status');
    void fixture.client.request('/git/t1/commit', { method: 'POST', body: '{}' });
    void fixture.client.request('/git/t1/status');
    expect(transport.asked.map((call) => call.method)).toEqual(['GET', 'POST', 'GET']);
  });

  test('writes are never shared', async () => {
    const transport = heldTransport();
    const fixture = createDependencies(transport.request);
    void fixture.client.request('/threads/t1/message', { method: 'POST', body: '{}' });
    void fixture.client.request('/threads/t1/message', { method: 'POST', body: '{}' });
    expect(transport.asked).toHaveLength(2);
  });

  test('a caller that aborts leaves the request to the others', async () => {
    const transport = heldTransport();
    const fixture = createDependencies(transport.request);
    const leaving = cancellable();
    const staying = cancellable();
    const gone = fixture.client
      .request('/git/t1/diff/summary', { cancellation: leaving.cancellation })
      .catch((error: ApiClientError) => error);
    const kept = fixture.client.request('/git/t1/diff/summary', {
      cancellation: staying.cancellation,
    });
    leaving.abort();
    expect(await gone).toMatchObject({ type: 'INTERNAL', message: 'Request aborted' });
    expect(transport.asked[0].aborted()).toBe(false);
    transport.release(0, { files: 2 });
    expect(await kept).toEqual({ files: 2 });
  });

  test('the request is cancelled once every caller aborted, and is not joined after', async () => {
    const transport = heldTransport();
    const fixture = createDependencies(transport.request);
    const one = cancellable();
    const two = cancellable();
    const settled = Promise.allSettled([
      fixture.client.request('/git/t1/log', { cancellation: one.cancellation }),
      fixture.client.request('/git/t1/log', { cancellation: two.cancellation }),
    ]);
    one.abort();
    two.abort();
    expect(transport.asked[0].aborted()).toBe(true);
    expect((await settled).map((result) => result.status)).toEqual(['rejected', 'rejected']);
    void fixture.client.request('/git/t1/log');
    expect(transport.asked).toHaveLength(2);
  });

  test('a caller without a cancellation keeps the request alive', async () => {
    const transport = heldTransport();
    const fixture = createDependencies(transport.request);
    const leaving = cancellable();
    void fixture.client
      .request('/projects', { cancellation: leaving.cancellation })
      .catch(() => undefined);
    const kept = fixture.client.request('/projects');
    leaving.abort();
    expect(transport.asked[0].aborted()).toBe(false);
    transport.release(0, []);
    expect(await kept).toEqual([]);
  });

  test('a failure reaches every caller once', async () => {
    const fixture = createDependencies(async () => response(404, { error: 'missing' }));
    const results = await Promise.allSettled([
      fixture.client.request('/threads/x'),
      fixture.client.request('/threads/x'),
    ]);
    expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected']);
    expect(fixture.failures).toHaveLength(1);
  });
});

describe('API client', () => {
  test('records the size, parse time and slow handling of a response per route', async () => {
    const fixture = createDependencies(async () => response(200, { items: [1, 2] }));
    await fixture.client.request('/threads?projectId=p1');
    const costs = (name: string) =>
      fixture.metrics
        .filter((m) => m.name === name)
        .map(({ value, attributes }) => ({
          value,
          attributes,
        }));
    const attributes = { method: 'GET', route: '/threads' };
    expect(costs('http.client.response_chars')).toEqual([{ value: 15, attributes }]);
    expect(costs('http.client.parse_ms')).toEqual([{ value: 0, attributes }]);

    // The caller handles the value synchronously for 120 ms before the next task.
    fixture.time.now += 120;
    for (const task of fixture.nextTasks) task();
    expect(costs('http.client.handling_ms')).toEqual([{ value: 120, attributes }]);
  });

  test('does not report fast handling of a response', async () => {
    const fixture = createDependencies(async () => response(200, { ok: true }));
    await fixture.client.request('/profile');
    fixture.time.now += 10;
    for (const task of fixture.nextTasks) task();
    expect(fixture.metrics.some((m) => m.name === 'http.client.handling_ms')).toBe(false);
  });

  test('returns decoded success and records circuit success', async () => {
    const fixture = createDependencies(async () => response(200, { ok: true }));
    expect(await fixture.client.request('/profile')).toEqual({ ok: true });
    expect(fixture.circuit.successes).toBe(1);
    expect(fixture.failures).toEqual([]);
  });

  test('reports HTTP errors with context without arbitrary query values or request bodies', async () => {
    const fixture = createDependencies(async () =>
      response(400, { error: 'Could not determine remote URL for this project' }),
    );
    await expect(
      fixture.client.request('/gh/prs?projectId=p1&token=secret', {
        method: 'POST',
        body: 'private request',
      }),
    ).rejects.toMatchObject({ type: 'BAD_REQUEST' });
    expect(fixture.failures).toEqual([
      {
        kind: 'http',
        method: 'POST',
        path: '/gh/prs',
        projectId: 'p1',
        status: 400,
        error: 'Could not determine remote URL for this project',
        durationMs: 0,
        traceparent: 'trace',
      },
    ]);
  });

  test('uses the HTTP status for non-JSON errors and tolerates a broken logging sink', async () => {
    const fixture = createDependencies(async () => response(502, '<html>Bad gateway</html>'));
    await fixture.client.request('/gh/prs').catch(() => undefined);
    expect(fixture.failures[0]).toMatchObject({ status: 502, error: 'HTTP 502' });
    fixture.dependencies.telemetry.reportFailure = () => {
      throw new Error('logging unavailable');
    };
    await expect(fixture.client.request('/gh/prs')).rejects.toMatchObject({
      type: 'INTERNAL',
      message: 'HTTP 502',
    });
  });

  test('passes a server-provided friendly message and code through to the error', async () => {
    const fixture = createDependencies(async () =>
      response(409, {
        error: 'Sandboxes need the server build commit',
        code: 'missing-build-commit',
        friendlyMessage: 'Sandboxes need the server build commit',
      }),
    );
    await expect(fixture.client.request('/threads', { method: 'POST' })).rejects.toEqual({
      type: 'CONFLICT',
      message: 'Sandboxes need the server build commit',
      friendlyMessage: 'Sandboxes need the server build commit',
      code: 'missing-build-commit',
    });
  });

  test('handles server errors, exclusions, and unauthorized callbacks', async () => {
    const server = createDependencies(async () => response(500, { error: 'broken' }));
    await expect(server.client.request('/projects')).rejects.toMatchObject({
      type: 'INTERNAL',
      message: 'broken',
    });
    server.time.now += 1;
    await server.client.request('/projects').catch(() => undefined);
    expect(server.circuit.failures).toBe(2);

    const proxy = createDependencies(async () => response(502, { error: 'runner down' }));
    await proxy.client.request('/git/status').catch(() => undefined);
    expect(proxy.circuit.failures).toBe(0);

    const auth = createDependencies(async () => response(401, { error: 'Unauthorized' }));
    await auth.client.request('/threads?limit=1').catch(() => undefined);
    expect(auth.unauthorized).toEqual(['/threads']);
  });

  test('reports network failures and rejects while the circuit is open', async () => {
    const fixture = createDependencies(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(fixture.client.request('/projects')).rejects.toMatchObject({
      type: 'INTERNAL',
      friendlyMessage: 'Check your connection',
    });
    expect(fixture.circuit.failures).toBe(1);
    expect(fixture.failures).toHaveLength(1);
    expect(fixture.failures[0]).toMatchObject({
      kind: 'network',
      status: 0,
      path: '/projects',
      error: 'TypeError: Failed to fetch',
    });
    fixture.circuit.state = 'open';
    await expect(fixture.client.request('/projects')).rejects.toMatchObject({
      message: 'Server unavailable (circuit open)',
    });
    expect(fixture.failures).toHaveLength(1);
  });

  test('counts a burst of in-flight requests failing together as one circuit failure', async () => {
    let failInFlight: (() => void) | undefined;
    const dropped = new Promise<void>((resolve) => (failInFlight = resolve));
    const fixture = createDependencies(async () => {
      await dropped;
      throw new TypeError('Failed to fetch');
    });
    // A thread switch fires several requests; one connection drop fails them all.
    const burst = ['/branches', '/workflows', '/skills/resources', '/git/status'].map((path) =>
      fixture.client.request(path).catch(() => undefined),
    );
    fixture.time.now += 50;
    failInFlight?.();
    await Promise.all(burst);
    expect(fixture.circuit.failures).toBe(1);
    // Every failure is still reported to telemetry.
    expect(fixture.failures).toHaveLength(4);

    // Requests started after the counted failure still count, so a real outage opens the circuit.
    fixture.time.now += 1;
    await fixture.client.request('/projects').catch(() => undefined);
    fixture.time.now += 1;
    await fixture.client.request('/projects').catch(() => undefined);
    expect(fixture.circuit.failures).toBe(3);
  });

  test('distinguishes cancellation from a network failure', async () => {
    const fixture = createDependencies(async () => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    });
    const error = await fixture.client
      .request('/threads/one', {
        cancellation: { aborted: true, subscribe: () => () => undefined },
      })
      .catch((value: ApiClientError) => value);
    expect(error).toMatchObject({ type: 'INTERNAL', message: 'Request aborted' });
    expect(fixture.circuit.failures).toBe(0);
    expect(fixture.failures).toEqual([]);
    expect(fixture.spanStatuses).toEqual(['OK']);
  });

  test('reads a tRPC error body like a REST one', async () => {
    const fixture = createDependencies(async () =>
      response(404, {
        error: {
          message: 'Not found',
          code: -32004,
          friendlyMessage: 'That automation is gone',
          data: { code: 'NOT_FOUND', httpStatus: 404, path: 'automations.get' },
        },
      }),
    );
    await expect(fixture.client.request('/trpc/automations.get')).rejects.toEqual({
      type: 'NOT_FOUND',
      message: 'Not found',
      friendlyMessage: 'That automation is gone',
    });
  });

  test('keeps a REST error object that is not a tRPC error as JSON', async () => {
    const fixture = createDependencies(async () =>
      response(400, { error: { message: 'x', field: 'name' } }),
    );
    await expect(fixture.client.request('/things')).rejects.toMatchObject({
      message: JSON.stringify({ message: 'x', field: 'name' }),
    });
  });

  test('a 401 on the session probe does not trigger onUnauthorized, over REST or tRPC', async () => {
    const fixture = createDependencies(async () => response(401, { error: 'Unauthorized' }));
    await expect(fixture.client.request('/profile')).rejects.toBeDefined();
    await expect(fixture.client.request('/trpc/profile.get')).rejects.toBeDefined();
    expect(fixture.unauthorized).toEqual([]);

    await expect(
      fixture.client.request('/trpc/profile.update', { method: 'POST' }),
    ).rejects.toBeDefined();
    await expect(fixture.client.request('/trpc/threads.list?input=%7B%7D')).rejects.toBeDefined();
    expect(fixture.unauthorized).toEqual(['/trpc/profile.update', '/trpc/threads.list']);
  });

  test('normalizes ID segments in metric path and route attributes', async () => {
    const cuid = 'clh3am1qy0000p9fma7n45f4a';
    const fixture = createDependencies(async () => response(200, { ok: true }));
    await fixture.client.request(`/threads/${cuid}/messages?projectId=${cuid}`);
    const duration = fixture.metrics.find((m) => m.name === 'http.client.duration');
    expect(duration?.attributes.path).toBe('/threads/:id/messages');
    const chars = fixture.metrics.find((m) => m.name === 'http.client.response_chars');
    expect(chars?.attributes.route).toBe('/threads/:id/messages');
  });
});

describe('normalizeRoute', () => {
  test('replaces CUID-like segments with :id', () => {
    expect(normalizeRoute('/threads/clh3am1qy0000p9fma7n45f4a/messages')).toBe(
      '/threads/:id/messages',
    );
  });

  test('replaces UUID segments with :id', () => {
    expect(normalizeRoute('/projects/123e4567-e89b-12d3-a456-426614174000')).toBe('/projects/:id');
  });

  test('strips query string before normalizing', () => {
    expect(normalizeRoute('/threads?projectId=abc')).toBe('/threads');
  });

  test('leaves short named segments unchanged', () => {
    expect(normalizeRoute('/trpc/threads.get')).toBe('/trpc/threads.get');
    expect(normalizeRoute('/profile')).toBe('/profile');
    expect(normalizeRoute('/git/status')).toBe('/git/status');
  });

  test('leaves segments without digits unchanged regardless of length', () => {
    expect(normalizeRoute('/trpc/automations.get')).toBe('/trpc/automations.get');
  });
});
