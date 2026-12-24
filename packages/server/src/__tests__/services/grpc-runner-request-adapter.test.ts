import { describe, expect, test } from 'bun:test';

import { runWithTrace } from '@funny/shared/lib/trace-context';
import { FailureCode } from '@funny/shared/runner-v2/common';

import { resolveRunnerGrpcConfig } from '../../services/grpc/config.js';
import { GrpcRunnerRequestAdapter } from '../../services/grpc/runner-request-adapter.js';
import { RunnerGrpcSessionRegistry } from '../../services/grpc/session-registry.js';
import {
  RunnerGrpcTunnelDispatcher,
  TunnelDispatchError,
  type TunnelDispatchRequest,
  type TunnelExchange,
} from '../../services/grpc/tunnel-handler.js';
import { RunnerRequestTimeoutError } from '../../services/runner-ports.js';

/** An exchange the test scripts; the tunnel id and a no-op cancel are filled in. */
type ScriptedExchange = Omit<TunnelExchange, 'tunnelId' | 'cancel'> &
  Partial<Pick<TunnelExchange, 'cancel'>>;

type Script = (runnerId: string, request: TunnelDispatchRequest) => ScriptedExchange;

/** A tunnel dispatcher whose connection state and exchanges the test scripts. */
class ScriptedDispatcher extends RunnerGrpcTunnelDispatcher {
  constructor(
    private readonly script: Script,
    private readonly connected: () => boolean,
  ) {
    super(
      resolveRunnerGrpcConfig({ RUNNER_GRPC_ENABLED: 'true' }),
      new RunnerGrpcSessionRegistry({ heartbeatTimeoutMs: 60_000 }),
    );
  }

  override isConnected(): boolean {
    return this.connected();
  }

  override dispatch(runnerId: string, request: TunnelDispatchRequest): TunnelExchange {
    return { tunnelId: 'tunnel-1', cancel: () => {}, ...this.script(runnerId, request) };
  }
}

function adapterWith(dispatch: Script, isConnected = () => true): GrpcRunnerRequestAdapter {
  return new GrpcRunnerRequestAdapter(new ScriptedDispatcher(dispatch, isConnected));
}

describe('GrpcRunnerRequestAdapter', () => {
  test('rejects when no active gRPC tunnel exists', async () => {
    const adapter = adapterWith(
      () => {
        throw new Error('dispatched without a tunnel');
      },
      () => false,
    );
    await expect(
      adapter.request('r1', { method: 'GET', path: '/api/health', headers: {} }),
    ).rejects.toThrow(/no active gRPC tunnel/);
  });

  test('passes the active trace on to the runner instead of the one it was given', async () => {
    const seen: TunnelDispatchRequest[] = [];
    const adapter = adapterWith((_runnerId, request) => {
      seen.push(request);
      return {
        response: Promise.resolve({ statusCode: 204, headers: [] }),
        body: (async function* () {})(),
        completed: Promise.resolve(),
      };
    });
    const request = { method: 'GET', path: '/api/health', headers: { Traceparent: 'old' } };
    const trace = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };

    await runWithTrace(trace, () => adapter.request('r1', request));
    await adapter.request('r1', request);

    expect(seen.map(({ headers }) => headers)).toEqual([
      [{ name: 'traceparent', value: `00-${trace.traceId}-${trace.spanId}-01` }],
      [{ name: 'Traceparent', value: 'old' }],
    ]);
  });

  test('preserves response shape, request bytes, and deadlines', async () => {
    const requests: any[] = [];
    const adapter = adapterWith((_runnerId, request) => {
      requests.push(request);
      return {
        response: Promise.resolve({
          statusCode: 201,
          headers: [{ name: 'content-type', value: 'application/json' }],
        }),
        body: (async function* () {
          yield Buffer.from('{"ok":');
          yield Buffer.from('true}');
        })(),
        completed: Promise.resolve(),
      };
    });

    await expect(
      adapter.request('r1', {
        method: 'POST',
        path: '/api/tasks',
        headers: { 'content-type': 'application/json' },
        body: '{"name":"test"}',
        deadlineAt: 123_456,
      }),
    ).resolves.toEqual({
      status: 201,
      headers: { 'content-type': 'application/json' },
      body: '{"ok":true}',
      bodyEncoding: 'utf8',
    });
    expect(requests[0]).toMatchObject({
      body: Uint8Array.from(Buffer.from('{"name":"test"}')),
      deadlineAt: 123_456,
    });
  });

  test('preserves binary uploads and base64-encodes binary responses', async () => {
    const upload = Uint8Array.from([0, 0xff, 0xfe, 0x80, 1]);
    const responseBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0xff]);
    let requestBody: TunnelDispatchRequest['body'];
    const adapter = adapterWith((_runnerId, request) => {
      requestBody = request.body;
      return {
        response: Promise.resolve({
          statusCode: 200,
          headers: [{ name: 'content-type', value: 'image/png' }],
        }),
        body: (async function* () {
          yield responseBytes;
        })(),
        completed: Promise.resolve(),
      };
    });

    await expect(
      adapter.request('r1', {
        method: 'POST',
        path: '/image.png',
        headers: {},
        body: upload,
      }),
    ).resolves.toEqual({
      status: 200,
      headers: { 'content-type': 'image/png' },
      body: Buffer.from(responseBytes).toString('base64'),
      bodyEncoding: 'base64',
    });
    expect(requestBody).toEqual(upload);
  });

  test('waits for tunnel capacity instead of failing a burst request', async () => {
    let attempts = 0;
    const adapter = adapterWith(() => {
      attempts += 1;
      if (attempts < 3) {
        throw new TunnelDispatchError(
          'active tunnel limit exceeded',
          FailureCode.RESOURCE_EXHAUSTED,
          true,
        );
      }
      return {
        response: Promise.resolve({
          statusCode: 200,
          headers: [{ name: 'content-type', value: 'application/json' }],
        }),
        body: (async function* () {
          yield Buffer.from('{"entries":[]}');
        })(),
        completed: Promise.resolve(),
      };
    });

    await expect(
      adapter.request('r1', {
        method: 'GET',
        path: '/api/git/thread-1/log',
        headers: {},
        deadlineAt: Date.now() + 1_000,
      }),
    ).resolves.toMatchObject({ status: 200, body: '{"entries":[]}' });
    expect(attempts).toBe(3);
  });

  test('stops waiting for tunnel capacity when the caller cancels', async () => {
    let attempts = 0;
    const adapter = adapterWith(() => {
      attempts += 1;
      throw new TunnelDispatchError(
        'active tunnel limit exceeded',
        FailureCode.RESOURCE_EXHAUSTED,
        true,
      );
    });
    const controller = new AbortController();
    const request = adapter.request('r1', {
      method: 'GET',
      path: '/api/git/thread-1/log',
      headers: {},
      signal: controller.signal,
      deadlineAt: Date.now() + 1_000,
    });

    await Bun.sleep(1);
    controller.abort();
    await expect(request).rejects.toMatchObject({ code: FailureCode.CANCELLED });
    const attemptsAtCancellation = attempts;
    await Bun.sleep(20);
    expect(attempts).toBe(attemptsAtCancellation);
  });

  test('maps capacity-wait deadline exhaustion to a runner timeout', async () => {
    const adapter = adapterWith(() => {
      throw new TunnelDispatchError(
        'active tunnel limit exceeded',
        FailureCode.RESOURCE_EXHAUSTED,
        true,
      );
    });

    await expect(
      adapter.request('r1', {
        method: 'GET',
        path: '/api/git/thread-1/log',
        headers: {},
        deadlineAt: Date.now() + 15,
      }),
    ).rejects.toBeInstanceOf(RunnerRequestTimeoutError);
  });

  test('a timeout names the request budget, not the time left when it ran out', async () => {
    const adapter = adapterWith(() => {
      throw new TunnelDispatchError(
        'active tunnel limit exceeded',
        FailureCode.RESOURCE_EXHAUSTED,
        true,
      );
    });

    const error = await adapter
      .request('r1', {
        method: 'GET',
        path: '/api/git/thread-1/log',
        headers: {},
        deadlineAt: Date.now() + 40,
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RunnerRequestTimeoutError);
    expect((error as RunnerRequestTimeoutError).timeoutMs).toBeGreaterThanOrEqual(35);
  });

  describe('streamBody', () => {
    /** A body the test feeds chunk by chunk, like a slow runner. */
    function controllableExchange() {
      const queue: Array<Uint8Array | Error | null> = [];
      let wake: (() => void) | null = null;
      let cancelled: string | undefined;
      const body = (async function* () {
        while (true) {
          while (queue.length === 0) await new Promise<void>((r) => (wake = r));
          const next = queue.shift()!;
          if (next === null) return;
          if (next instanceof Error) throw next;
          yield next;
        }
      })();
      const push = (item: Uint8Array | Error | null) => {
        queue.push(item);
        wake?.();
        wake = null;
      };
      return {
        exchange: {
          response: Promise.resolve({
            statusCode: 200,
            headers: [{ name: 'content-type', value: 'application/octet-stream' }],
          }),
          body,
          completed: Promise.resolve(),
          cancel: (reason?: string) => (cancelled = reason ?? 'cancelled'),
        },
        push,
        cancelled: () => cancelled,
      };
    }

    test('hands chunks over as they arrive, as raw bytes', async () => {
      const ctl = controllableExchange();
      const adapter = adapterWith(() => ctl.exchange);
      const response = await adapter.request('r1', {
        method: 'GET',
        path: '/api/files/big.bin',
        headers: {},
        streamBody: true,
      });

      expect(response.status).toBe(200);
      expect(response.body).toBe('');
      expect(response.bodyEncoding).toBeUndefined();
      const reader = response.bodyStream!.getReader();

      // The first chunk is readable before the runner has sent the rest.
      ctl.push(Uint8Array.from([0xff, 0x00]));
      expect(await reader.read()).toEqual({ done: false, value: Uint8Array.from([0xff, 0x00]) });
      ctl.push(Uint8Array.from([0x01]));
      ctl.push(null);
      expect(await reader.read()).toEqual({ done: false, value: Uint8Array.from([0x01]) });
      expect((await reader.read()).done).toBe(true);
    });

    test('a failure after the head errors the stream instead of truncating it', async () => {
      const ctl = controllableExchange();
      const adapter = adapterWith(() => ctl.exchange);
      const response = await adapter.request('r1', {
        method: 'GET',
        path: '/x',
        headers: {},
        streamBody: true,
      });
      const reader = response.bodyStream!.getReader();
      ctl.push(Uint8Array.from([1]));
      await reader.read();
      ctl.push(new Error('runner went away'));
      await expect(reader.read()).rejects.toThrow('runner went away');
    });

    test('a reader that goes away cancels the tunnel exchange', async () => {
      const ctl = controllableExchange();
      const adapter = adapterWith(() => ctl.exchange);
      const response = await adapter.request('r1', {
        method: 'GET',
        path: '/x',
        headers: {},
        streamBody: true,
      });
      await response.bodyStream!.cancel('browser closed the response');
      expect(ctl.cancelled()).toBe('browser closed the response');
    });
  });
});
