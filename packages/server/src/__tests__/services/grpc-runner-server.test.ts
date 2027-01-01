import { afterEach, describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import { createSqliteDatabase } from '@funny/shared/db/connection';
import { RunnerCapability } from '@funny/shared/runner-v2/common';
import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';

import { resolveRunnerGrpcConfig } from '../../services/grpc/config.js';
import type { EventReceiptStore } from '../../services/grpc/event-receipts.js';
import type { EventsHandlerOptions } from '../../services/grpc/events-handler.js';
import { SqlOperationIdempotencyStore } from '../../services/grpc/operation-idempotency.js';
import {
  expireThenMarkOffline,
  startRunnerGrpcEndpoint,
  type RunnerGrpcEndpoint,
  type RunnerGrpcHandler,
} from '../../services/grpc/runner-grpc-server.js';
import { RunnerGrpcSessionRegistry } from '../../services/grpc/session-registry.js';
import { runnersDeleted } from '../../services/runner-scope.js';

const protocolRoot = resolve(import.meta.dir, '..', '..', '..', '..', '..', 'protocol');

type TestClient = grpc.Client & {
  control(
    metadata: grpc.Metadata,
  ): grpc.ClientDuplexStream<Record<string, unknown>, Record<string, unknown>>;
  operations(
    metadata: grpc.Metadata,
  ): grpc.ClientDuplexStream<Record<string, unknown>, Record<string, unknown>>;
  events(
    metadata: grpc.Metadata,
  ): grpc.ClientDuplexStream<Record<string, unknown>, Record<string, unknown>>;
  tunnel(
    metadata: grpc.Metadata,
  ): grpc.ClientDuplexStream<Record<string, unknown>, Record<string, unknown>>;
  terminal(
    metadata: grpc.Metadata,
  ): grpc.ClientDuplexStream<Record<string, unknown>, Record<string, unknown>>;
};

let endpoint: RunnerGrpcEndpoint | null = null;
let client: TestClient | null = null;

afterEach(async () => {
  client?.close();
  client = null;
  await endpoint?.shutdown(100);
  endpoint = null;
});

function config(overrides: Partial<ReturnType<typeof resolveRunnerGrpcConfig>> = {}) {
  return {
    ...resolveRunnerGrpcConfig({ RUNNER_GRPC_ENABLED: 'true' }),
    host: '127.0.0.1',
    port: 0,
    ...overrides,
  };
}

function createClient(port: number): TestClient {
  const definition = loadSync(resolve(protocolRoot, 'runner', 'v2', 'control.proto'), {
    defaults: false,
    enums: String,
    keepCase: false,
    longs: String,
    oneofs: true,
    includeDirs: [protocolRoot],
  });
  const root = grpc.loadPackageDefinition(definition);
  // SAFETY: control.proto declares package `runner.v2` with service
  // `RunnerTransportService`, so these lookups are namespaces and then a client constructor.
  const Constructor = ((root.runner as grpc.GrpcObject).v2 as grpc.GrpcObject)
    .RunnerTransportService as grpc.ServiceClientConstructor;
  // SAFETY: gRPC adds the service's methods (TestClient) from the proto definition at runtime.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- gRPC dynamically adds service methods from the proto definition
  return new Constructor(
    `127.0.0.1:${port}`,
    grpc.credentials.createInsecure(),
  ) as unknown as TestClient;
}

function metadata(token?: string, correlationId?: string): grpc.Metadata {
  const result = new grpc.Metadata();
  if (token) result.set('authorization', `Bearer ${token}`);
  if (correlationId) result.set('x-correlation-id', correlationId);
  return result;
}

function statusOf<Request, Response>(
  stream: grpc.ClientDuplexStream<Request, Response>,
): Promise<grpc.StatusObject> {
  stream.once('error', () => {});
  return new Promise((resolveStatus) => stream.once('status', resolveStatus));
}

function nextMessage(
  stream: grpc.ClientDuplexStream<Record<string, unknown>, Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  return new Promise((resolveMessage, reject) => {
    stream.once('data', resolveMessage);
    stream.once('error', reject);
  });
}

function operationDeadline(offsetMs = 10_000): {
  seconds: string;
  nanos: number;
} {
  const timestamp = Date.now() + offsetMs;
  return {
    seconds: String(Math.floor(timestamp / 1_000)),
    nanos: (timestamp % 1_000) * 1_000_000,
  };
}

function operationRequest(
  operation: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    session: { sessionEpoch: '1' },
    metadata: { correlationId: 'operation-1', deadline: operationDeadline() },
    ...operation,
    ...overrides,
  };
}

function runnerHello(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    supportedVersions: [{ major: 2, minor: 0 }],
    runner: {
      instanceId: 'instance-1',
      name: 'runner-1',
      hostname: 'runner.example',
      operatingSystem: 'linux',
    },
    capabilities: [
      'RUNNER_CAPABILITY_OPERATIONS',
      'RUNNER_CAPABILITY_EVENTS',
      'RUNNER_CAPABILITY_HTTP_TUNNEL',
    ],
    ...overrides,
  };
}

class MemoryEventReceiptStore implements EventReceiptStore {
  async flush(): Promise<void> {}

  private readonly cursors = new Map<string, bigint>();
  /** The `durable` flag of every accept call, in order. */
  readonly durableFlags: Array<boolean | undefined> = [];

  constructor(initial: Record<string, bigint> = {}) {
    for (const [executionId, sequence] of Object.entries(initial)) {
      this.cursors.set(`runner-1\0${executionId}`, sequence);
    }
  }

  async highestAccepted(runnerId: string, executionId: string): Promise<bigint> {
    return this.cursors.get(`${runnerId}\0${executionId}`) ?? 0n;
  }

  async highestAcceptedMany(
    runnerId: string,
    executionIds: string[],
  ): Promise<Map<string, bigint>> {
    const highest = new Map<string, bigint>();
    for (const executionId of executionIds) {
      const sequence = await this.highestAccepted(runnerId, executionId);
      if (sequence > 0n) highest.set(executionId, sequence);
    }
    return highest;
  }

  async accept(
    input: {
      runnerId: string;
      scope: { threadId: string; executionId: string };
      sequence: bigint;
      durable?: boolean;
    },
    apply: () => Promise<void>,
  ) {
    this.durableFlags.push(input.durable);
    const key = `${input.runnerId}\0${input.scope.executionId}`;
    const highestContiguousSequence = this.cursors.get(key) ?? 0n;
    if (input.sequence <= highestContiguousSequence) {
      return { kind: 'duplicate' as const, highestContiguousSequence };
    }
    if (input.sequence !== highestContiguousSequence + 1n) {
      return { kind: 'out_of_order' as const, highestContiguousSequence };
    }
    await apply();
    this.cursors.set(key, input.sequence);
    return {
      kind: 'accepted' as const,
      highestContiguousSequence: input.sequence,
    };
  }

  async resynchronize(
    input: {
      runnerId: string;
      scope: { threadId: string; executionId: string };
      missingThroughSequence: bigint;
    },
    apply: () => Promise<void>,
  ): Promise<bigint> {
    const key = `${input.runnerId}\0${input.scope.executionId}`;
    const highest = this.cursors.get(key) ?? 0n;
    if (input.missingThroughSequence <= highest) return highest;
    await apply();
    this.cursors.set(key, input.missingThroughSequence);
    return input.missingThroughSequence;
  }
}

describe('runner gRPC endpoint configuration', () => {
  test('is enabled by default and can be explicitly disabled', async () => {
    expect(resolveRunnerGrpcConfig({})).toMatchObject({
      enabled: true,
      maxMessageBytes: 32 * 1024 * 1024,
    });
    expect(
      await startRunnerGrpcEndpoint({
        config: resolveRunnerGrpcConfig({ RUNNER_GRPC_ENABLED: 'false' }),
      }),
    ).toBeNull();
  });

  test('rejects invalid numeric limits', () => {
    expect(() =>
      resolveRunnerGrpcConfig({
        RUNNER_GRPC_ENABLED: 'true',
        RUNNER_GRPC_MAX_STREAMS_PER_RUNNER: '0',
      }),
    ).toThrow('RUNNER_GRPC_MAX_STREAMS_PER_RUNNER must be a positive integer');

    expect(() =>
      resolveRunnerGrpcConfig({
        RUNNER_GRPC_MAX_MESSAGE_BYTES: '1024',
        RUNNER_GRPC_MAX_FRAME_BYTES: '2048',
      }),
    ).toThrow('RUNNER_GRPC_MAX_FRAME_BYTES must not exceed RUNNER_GRPC_MAX_MESSAGE_BYTES');

    expect(() =>
      resolveRunnerGrpcConfig({
        RUNNER_GRPC_HEARTBEAT_INTERVAL_MS: '1000',
        RUNNER_GRPC_HEARTBEAT_TIMEOUT_MS: '1000',
      }),
    ).toThrow('RUNNER_GRPC_HEARTBEAT_TIMEOUT_MS must exceed RUNNER_GRPC_HEARTBEAT_INTERVAL_MS');
  });
});

describe('runner gRPC transport boundary', () => {
  test('authenticates bearer metadata and derives principal without trusting payloads', async () => {
    let received:
      | {
          token: string;
          runnerId: string;
          userId: string | null;
          correlationId: string;
        }
      | undefined;
    const accepted = Promise.withResolvers<void>();
    const control: RunnerGrpcHandler = (call, context) => {
      received = {
        token: 'good-token',
        runnerId: context.principal.runnerId,
        userId: context.principal.userId,
        correlationId: context.correlationId,
      };
      accepted.resolve();
      call.end();
    };
    let authenticatedToken = '';
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async (token) => {
          authenticatedToken = token;
          return token === 'good-token' ? 'runner-1' : null;
        },
        getRunnerUserId: async () => 'user-1',
      },
      handlers: { control },
    });
    expect(endpoint).not.toBeNull();
    client = createClient(endpoint!.port);

    const stream = client.control(metadata('good-token', 'request-123'));
    stream.write({ claimedUserId: 'attacker-user' });
    await accepted.promise;

    expect(authenticatedToken).toBe('good-token');
    expect(received).toEqual({
      token: 'good-token',
      runnerId: 'runner-1',
      userId: 'user-1',
      correlationId: 'request-123',
    });
  });

  test('rejects missing and revoked credentials with UNAUTHENTICATED', async () => {
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async () => null,
        getRunnerUserId: async () => null,
      },
    });
    client = createClient(endpoint!.port);

    const missing = client.control(metadata());
    const missingStatus = statusOf(missing);
    missing.write({});
    expect((await missingStatus).code).toBe(grpc.status.UNAUTHENTICATED);

    const revoked = client.control(metadata('revoked-token'));
    const revokedStatus = statusOf(revoked);
    revoked.write({});
    expect((await revokedStatus).code).toBe(grpc.status.UNAUTHENTICATED);
  });

  test('enforces the shared per-runner stream limit across communication classes', async () => {
    const firstAccepted = Promise.withResolvers<void>();
    const holdOpen: RunnerGrpcHandler = () => firstAccepted.resolve();
    endpoint = await startRunnerGrpcEndpoint({
      config: config({ maxConcurrentStreamsPerRunner: 1 }),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
      handlers: { control: holdOpen, operations: holdOpen },
    });
    client = createClient(endpoint!.port);

    const control = client.control(metadata('good-token'));
    control.write({});
    await firstAccepted.promise;

    const operations = client.operations(metadata('good-token'));
    const limitedStatus = statusOf(operations);
    operations.write({});
    expect((await limitedStatus).code).toBe(grpc.status.RESOURCE_EXHAUSTED);
    const cancelledStatus = statusOf(control);
    control.cancel();
    await cancelledStatus;
  });

  test('replaces unsafe caller correlation values before invoking handlers', async () => {
    const observed = Promise.withResolvers<string>();
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
      handlers: {
        control: (call, context) => {
          observed.resolve(context.correlationId);
          call.end();
        },
      },
    });
    client = createClient(endpoint!.port);

    const unsafe = 'secret correlation value';
    const stream = client.control(metadata('good-token', unsafe));
    stream.write({});
    expect(await observed.promise).not.toBe(unsafe);
  });
});

describe('runner gRPC control negotiation', () => {
  test('accepts a proto3-default minor omitted by the Buf runner', async () => {
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
    });
    client = createClient(endpoint!.port);
    const stream = client.control(metadata('good-token'));
    const response = nextMessage(stream);

    stream.write({
      hello: runnerHello({ supportedVersions: [{ major: 2 }] }),
    });

    expect(await response).toMatchObject({
      message: 'hello',
      hello: { selectedVersion: { major: 2, minor: 0 } },
    });
    stream.end();
  });

  test('negotiates the highest version, capabilities, limits, heartbeat, and resume cursors', async () => {
    endpoint = await startRunnerGrpcEndpoint({
      config: config({
        maxMessageBytes: 1_024,
        maxFrameBytes: 512,
        maxPendingOperations: 8,
        maxActiveTunnels: 3,
        maxActiveTerminals: 4,
        maxBufferedBytesPerClass: 2_048,
        heartbeatIntervalMs: 2_500,
        heartbeatTimeoutMs: 7_500,
      }),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
      controlNegotiation: {
        supportedVersions: [
          { major: 2, minor: 0 },
          { major: 2, minor: 1 },
        ],
        supportedCapabilities: [RunnerCapability.OPERATIONS, RunnerCapability.EVENTS],
        resolveResumeCursors: async (_context, hello) => ({
          eventCursors: hello.eventCursors.slice(0, 1),
          terminalCursors: hello.terminalCursors.slice(0, 1),
        }),
      },
      sessionRegistry: new RunnerGrpcSessionRegistry({
        heartbeatTimeoutMs: 7_500,
        initialEpoch: 41n,
      }),
    });
    client = createClient(endpoint!.port);
    const stream = client.control(metadata('good-token'));
    const helloResponse = nextMessage(stream);

    stream.write({
      hello: runnerHello({
        supportedVersions: [
          { major: 2, minor: 0 },
          { major: 1, minor: 9 },
          { major: 2, minor: 1 },
        ],
        requestedLimits: {
          maxMessageBytes: 2_048,
          maxFrameBytes: 256,
          maxPendingOperations: 0,
          maxActiveTunnels: 2,
          maxActiveTerminals: 9,
          maxBufferedBytesPerClass: '1024',
        },
        eventCursors: [
          { executionId: 'execution-1', lastAcceptedSequence: '7' },
          { executionId: 'execution-2', lastAcceptedSequence: '11' },
        ],
        terminalCursors: [{ terminalId: 'terminal-1', lastSeenOutputSequence: '5' }],
      }),
    });

    expect(await helloResponse).toEqual({
      message: 'hello',
      hello: {
        selectedVersion: { major: 2, minor: 1 },
        sessionEpoch: '42',
        enabledCapabilities: ['RUNNER_CAPABILITY_OPERATIONS', 'RUNNER_CAPABILITY_EVENTS'],
        effectiveLimits: {
          maxMessageBytes: 1_024,
          maxFrameBytes: 256,
          maxPendingOperations: 8,
          maxActiveTunnels: 2,
          maxActiveTerminals: 4,
          maxBufferedBytesPerClass: '1024',
        },
        heartbeatInterval: { seconds: '2', nanos: 500_000_000 },
        heartbeatTimeout: { seconds: '7', nanos: 500_000_000 },
        acceptedEventCursors: [{ executionId: 'execution-1', lastAcceptedSequence: '7' }],
        acceptedTerminalCursors: [{ terminalId: 'terminal-1', lastSeenOutputSequence: '5' }],
      },
    });

    const heartbeatResponse = nextMessage(stream);
    stream.write({ heartbeat: { ordinal: '9' } });
    expect(await heartbeatResponse).toMatchObject({
      message: 'heartbeat',
      heartbeat: { acknowledgedOrdinal: '9' },
    });
    stream.end();
  });

  test('returns a typed supported range without activating an incompatible runner', async () => {
    let resolvedCursors = false;
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
      controlNegotiation: {
        supportedVersions: [
          { major: 2, minor: 0 },
          { major: 2, minor: 2 },
        ],
        resolveResumeCursors: async () => {
          resolvedCursors = true;
          return { eventCursors: [], terminalCursors: [] };
        },
      },
    });
    client = createClient(endpoint!.port);
    const stream = client.control(metadata('good-token'));
    const response = nextMessage(stream);
    stream.write({
      hello: runnerHello({ supportedVersions: [{ major: 1, minor: 9 }] }),
    });

    expect(await response).toEqual({
      message: 'failure',
      failure: {
        code: 'FAILURE_CODE_UNSUPPORTED_PROTOCOL',
        message: 'runner protocol version is not supported',
        retryable: false,
        details: {
          fields: {
            minimumMajor: { kind: 'numberValue', numberValue: 2 },
            minimumMinor: { kind: 'numberValue', numberValue: 0 },
            maximumMajor: { kind: 'numberValue', numberValue: 2 },
            maximumMinor: { kind: 'numberValue', numberValue: 2 },
          },
        },
      },
    });
    expect(resolvedCursors).toBe(false);
  });

  // CodeRabbit on PR #666: a runner deleted while its hello waited found no
  // session to revoke, and the hello then opened one for the deleted runner.
  test('a runner deleted while its hello waits opens no session', async () => {
    let releaseCursors = () => {};
    const cursorsAsked = Promise.withResolvers<void>();
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
      controlNegotiation: {
        resolveResumeCursors: async () => {
          cursorsAsked.resolve();
          await new Promise<void>((release) => {
            releaseCursors = release;
          });
          return { eventCursors: [], terminalCursors: [] };
        },
      },
    });
    client = createClient(endpoint!.port);
    const stream = client.control(metadata('good-token'));
    const response = nextMessage(stream);
    stream.write({ hello: runnerHello() });
    await cursorsAsked.promise;

    await runnersDeleted(['runner-1']);
    releaseCursors();

    expect(await response).toMatchObject({
      message: 'failure',
      failure: { code: 'FAILURE_CODE_UNAVAILABLE', retryable: false },
    });
    expect(await endpoint!.presence.isAvailable('runner-1')).toBe(false);
  });

  test('rejects control traffic before RunnerHello', async () => {
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
    });
    client = createClient(endpoint!.port);
    const stream = client.control(metadata('good-token'));
    const response = nextMessage(stream);
    stream.write({ heartbeat: { ordinal: '1' } });

    expect(await response).toMatchObject({
      message: 'failure',
      failure: {
        code: 'FAILURE_CODE_INVALID_ARGUMENT',
        message: 'RunnerHello must be the first control message',
        retryable: false,
      },
    });
  });

  test('rejects a hello without a runner instance ID before allocating an epoch', async () => {
    const sessions = new RunnerGrpcSessionRegistry({
      heartbeatTimeoutMs: 45_000,
    });
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
      sessionRegistry: sessions,
    });
    client = createClient(endpoint!.port);
    const stream = client.control(metadata('good-token'));
    const response = nextMessage(stream);
    stream.write({ hello: runnerHello({ runner: {} }) });

    expect(await response).toMatchObject({
      message: 'failure',
      failure: {
        code: 'FAILURE_CODE_INVALID_ARGUMENT',
        message: 'RunnerHello requires a runner instance ID',
      },
    });
    expect(sessions.activeEpoch('runner-1')).toBeNull();
  });

  test.each(['server-shutdown', 'heartbeat-expired'] as const)(
    'allows reconnection after %s',
    async (reason) => {
      const sessions = new RunnerGrpcSessionRegistry({
        heartbeatTimeoutMs: 100,
      });
      endpoint = await startRunnerGrpcEndpoint({
        config: config(),
        dependencies: {
          authenticateRunner: async () => 'runner-1',
          getRunnerUserId: async () => 'user-1',
        },
        sessionRegistry: sessions,
      });
      client = createClient(endpoint!.port);
      const stream = client.control(metadata('good-token'));
      const hello = nextMessage(stream);
      stream.write({ hello: runnerHello() });
      await hello;

      const failure = nextMessage(stream);
      if (reason === 'server-shutdown') {
        sessions.closeAll();
      }
      expect(await failure).toMatchObject({
        failure: { code: 'FAILURE_CODE_UNAVAILABLE', retryable: true },
      });
    },
  );

  test.each([
    ['expires pending permission requests before marking the runner offline', false],
    ['still marks the runner offline when expiring permissions fails', true],
  ] as const)('%s', async (_name, expireFails) => {
    const calls: string[] = [];
    let resolveOffline!: () => void;
    const offline = new Promise<void>((resolve) => {
      resolveOffline = resolve;
    });
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
        expirePendingPermissions: async (runnerId) => {
          calls.push(`expire:${runnerId}`);
          if (expireFails) throw new Error('db unavailable');
        },
        markRunnerOffline: async (runnerId) => {
          calls.push(`offline:${runnerId}`);
          resolveOffline();
        },
      },
    });
    client = createClient(endpoint!.port);
    const stream = client.control(metadata('good-token'));
    const hello = nextMessage(stream);
    stream.write({ hello: runnerHello() });
    await hello;

    stream.cancel();
    await offline;

    expect(calls).toEqual(['expire:runner-1', 'offline:runner-1']);
  });

  test('supersedes the old control stream without stale offline cleanup', async () => {
    const unavailableEpochs: bigint[] = [];
    const sessions = new RunnerGrpcSessionRegistry({
      heartbeatTimeoutMs: 45_000,
      onUnavailable: (_runnerId, epoch) => {
        unavailableEpochs.push(epoch);
      },
    });
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
      sessionRegistry: sessions,
    });
    client = createClient(endpoint!.port);

    const first = client.control(metadata('good-token'));
    const firstHello = nextMessage(first);
    first.write({ hello: runnerHello() });
    expect(await firstHello).toMatchObject({ hello: { sessionEpoch: '1' } });

    const displaced = nextMessage(first);
    const second = client.control(metadata('good-token'));
    const secondHello = nextMessage(second);
    second.write({
      hello: runnerHello({
        runner: {
          instanceId: 'instance-2',
          name: 'runner-1',
          hostname: 'runner.example',
          operatingSystem: 'linux',
        },
      }),
    });

    expect(await secondHello).toMatchObject({ hello: { sessionEpoch: '2' } });
    expect(await displaced).toMatchObject({
      failure: {
        code: 'FAILURE_CODE_UNAVAILABLE',
        message: 'runner session was superseded by a newer connection',
        retryable: false,
      },
    });
    await sessions.whenIdle('runner-1');
    expect(unavailableEpochs).toEqual([]);
    expect(sessions.activeEpoch('runner-1')).toBe(2n);

    second.cancel();
  });
});

describe('runner gRPC events stream', () => {
  test('resumes from the server cursor and returns cumulative receipts without reapplying duplicates', async () => {
    const receipts = new MemoryEventReceiptStore({ 'execution-1': 4n });
    const applied: bigint[] = [];
    const resynchronized: Array<{
      requestedSequence: bigint;
      earliestAvailableSequence: bigint;
    }> = [];
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
      events: {
        receipts,
        authorizeThread: async () => true,
        applyEvent: async (_context, event) => {
          applied.push(event.sequence);
        },
        resynchronizeThread: async (_context, gap) => {
          resynchronized.push({
            requestedSequence: gap.requestedSequence,
            earliestAvailableSequence: gap.earliestAvailableSequence,
          });
        },
      },
    });
    client = createClient(endpoint!.port);

    const control = client.control(metadata('good-token'));
    const hello = nextMessage(control);
    control.write({
      hello: runnerHello({
        eventCursors: [{ executionId: 'execution-1', lastAcceptedSequence: '99' }],
      }),
    });
    expect(await hello).toMatchObject({
      hello: {
        sessionEpoch: '1',
        acceptedEventCursors: [{ executionId: 'execution-1', lastAcceptedSequence: '4' }],
      },
    });

    const events = client.events(metadata('good-token'));
    const event = (sequence: string) => ({
      session: { sessionEpoch: '1' },
      scope: { threadId: 'thread-1', executionId: 'execution-1' },
      sequence,
      event: {
        eventType: 'agent:chunk',
        data: { fields: { text: { stringValue: `chunk-${sequence}` } } },
        durability: 'EVENT_DURABILITY_DURABLE',
      },
    });

    const accepted = nextMessage(events);
    events.write(event('5'));
    expect(await accepted).toMatchObject({
      scope: { threadId: 'thread-1', executionId: 'execution-1' },
      accepted: { highestContiguousSequence: '5' },
    });

    const duplicate = nextMessage(events);
    events.write(event('5'));
    expect(await duplicate).toMatchObject({
      accepted: { highestContiguousSequence: '5' },
    });

    const outOfOrder = nextMessage(events);
    events.write(event('7'));
    expect(await outOfOrder).toMatchObject({
      gap: {
        requestedSequence: '7',
        earliestAvailableSequence: '6',
        reason: 'event sequence is not contiguous',
      },
    });
    expect(applied).toEqual([5n]);

    const recovered = nextMessage(events);
    events.write({
      session: { sessionEpoch: '1' },
      scope: { threadId: 'thread-1', executionId: 'execution-1' },
      sequence: '7',
      gap: {
        requestedSequence: '6',
        earliestAvailableSequence: '7',
        reason: 'chunk history expired',
      },
    });
    expect(await recovered).toMatchObject({
      gap: {
        requestedSequence: '6',
        earliestAvailableSequence: '7',
        reason: 'chunk history expired',
      },
    });

    const terminal = nextMessage(events);
    events.write({
      ...event('7'),
      event: {
        eventType: 'agent:result',
        data: { fields: { status: { stringValue: 'completed' } } },
        durability: 'EVENT_DURABILITY_TERMINAL',
      },
    });
    expect(await terminal).toMatchObject({
      accepted: { highestContiguousSequence: '7' },
    });
    expect(resynchronized).toEqual([{ requestedSequence: 6n, earliestAvailableSequence: 7n }]);
    expect(applied).toEqual([5n, 7n]);

    events.cancel();
    control.cancel();
  });

  test('refuses events for a thread the runner may not act on (owner + project scope)', async () => {
    const applied: bigint[] = [];
    const published: string[] = [];
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
      events: {
        receipts: new MemoryEventReceiptStore({}),
        authorizeThread: async (_context, threadId) => threadId === 'own-thread',
        applyEvent: async (_context, event) => {
          applied.push(event.sequence);
        },
        publishEvent: (_context, event) => {
          published.push(event.scope.threadId);
        },
      },
    });
    client = createClient(endpoint!.port);

    const control = client.control(metadata('good-token'));
    const hello = nextMessage(control);
    control.write({ hello: runnerHello() });
    await hello;

    const events = client.events(metadata('good-token'));
    const denied = nextMessage(events);
    events.write({
      session: { sessionEpoch: '1' },
      scope: { threadId: 'other-project-thread', executionId: 'execution-x' },
      sequence: '1',
      event: {
        eventType: 'agent:chunk',
        data: { fields: { text: { stringValue: 'leak' } } },
        durability: 'EVENT_DURABILITY_DURABLE',
      },
    });
    expect(await denied).toMatchObject({
      failure: { message: 'event scope is not authorized' },
    });
    expect(applied).toEqual([]);
    expect(published).toEqual([]);

    events.cancel();
    control.cancel();
  });
});

describe('runner gRPC operations stream', () => {
  function activeSessions(): RunnerGrpcSessionRegistry {
    const sessions = new RunnerGrpcSessionRegistry({
      heartbeatTimeoutMs: 45_000,
    });
    sessions.activate('runner-1', { invalidate: () => undefined });
    return sessions;
  }

  test('dispatches an allowlisted typed read with credential-derived identity', async () => {
    const sessions = activeSessions();
    const observed = Promise.withResolvers<{
      runnerId: string;
      userId: string | null;
      request: Record<string, unknown>;
    }>();
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
      sessionRegistry: sessions,
      operations: {
        execute: async (context, operation) => {
          observed.resolve({
            runnerId: context.principal.runnerId,
            userId: context.principal.userId,
            request: operation.request,
          });
          return {
            type: 'data:get_thread_response',
            thread: { id: 'thread-1' },
          };
        },
      },
    });
    client = createClient(endpoint!.port);
    const stream = client.operations(metadata('good-token'));
    const response = nextMessage(stream);
    stream.write(operationRequest({ getThread: { threadId: 'thread-1' } }));

    expect(await observed.promise).toEqual({
      runnerId: 'runner-1',
      userId: 'user-1',
      request: { type: 'data:get_thread', threadId: 'thread-1' },
    });
    expect(await response).toMatchObject({
      session: { sessionEpoch: '1' },
      correlationId: 'operation-1',
      outcome: 'success',
      success: { result: 'thread' },
    });
    stream.cancel();
  });

  test('accepts nanoid correlation IDs beginning with URL-safe punctuation', async () => {
    const sessions = activeSessions();
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
      sessionRegistry: sessions,
      operations: {
        execute: async () => ({
          type: 'data:get_thread_response',
          thread: { id: 'thread-1' },
        }),
      },
    });
    client = createClient(endpoint!.port);
    const stream = client.operations(metadata('good-token'));

    for (const correlationId of ['-nanoid-style', '_nanoid-style']) {
      const response = nextMessage(stream);
      stream.write(
        operationRequest(
          { getThread: { threadId: 'thread-1' } },
          {
            metadata: {
              correlationId,
              deadline: operationDeadline(),
            },
          },
        ),
      );
      expect(await response).toMatchObject({
        correlationId,
        outcome: 'success',
      });
    }
    stream.cancel();
  });

  test('maps v2 message image JSON back to the legacy repository payload', async () => {
    const sessions = activeSessions();
    const observed = Promise.withResolvers<Record<string, unknown>>();
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
      sessionRegistry: sessions,
      operations: {
        idempotency: {
          execute: async (_input, execute) => ({
            kind: 'executed',
            outcome: await execute(),
          }),
          cleanupExpired: async () => 0,
        },
        execute: async (_context, operation) => {
          observed.resolve(operation.request);
          return { messageId: 'message-1' };
        },
      },
    });
    client = createClient(endpoint!.port);
    const stream = client.operations(metadata('good-token'));
    const response = nextMessage(stream);
    stream.write(
      operationRequest(
        {
          insertMessage: {
            threadId: 'thread-1',
            role: 'user',
            content: 'hello',
            imagesJson: '[]',
          },
        },
        {
          metadata: {
            correlationId: 'insert-message',
            deadline: operationDeadline(),
            idempotencyKey: 'insert-message-key',
          },
        },
      ),
    );

    expect(await observed.promise).toMatchObject({
      type: 'data:insert_message',
      threadId: 'thread-1',
      payload: {
        threadId: 'thread-1',
        role: 'user',
        content: 'hello',
        images: '[]',
      },
    });
    expect(await response).toMatchObject({
      correlationId: 'insert-message',
      success: { insertedRecord: { id: 'message-1' } },
    });
    stream.cancel();
  });

  test('rejects stale sessions, missing deadlines, and operations outside the allowlist', async () => {
    const sessions = activeSessions();
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
      sessionRegistry: sessions,
    });
    client = createClient(endpoint!.port);
    const stream = client.operations(metadata('good-token'));

    const stale = nextMessage(stream);
    stream.write(
      operationRequest(
        { getThread: { threadId: 'thread-1' } },
        { session: { sessionEpoch: '99' } },
      ),
    );
    expect(await stale).toMatchObject({
      failure: { code: 'FAILURE_CODE_UNAVAILABLE' },
    });

    const noDeadline = nextMessage(stream);
    stream.write(
      operationRequest(
        { getThread: { threadId: 'thread-1' } },
        { metadata: { correlationId: 'no-deadline' } },
      ),
    );
    expect(await noDeadline).toMatchObject({
      failure: {
        code: 'FAILURE_CODE_INVALID_ARGUMENT',
        message: 'an operation deadline is required',
      },
    });

    const disallowed = nextMessage(stream);
    stream.write(
      operationRequest(
        {},
        {
          metadata: {
            correlationId: 'disallowed',
            deadline: operationDeadline(),
          },
        },
      ),
    );
    expect(await disallowed).toMatchObject({
      failure: {
        code: 'FAILURE_CODE_INVALID_ARGUMENT',
        message: 'operation is not allowed',
      },
    });
    stream.cancel();
  });

  test('returns typed authorization failures without exposing resource details', async () => {
    const sessions = activeSessions();
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
      sessionRegistry: sessions,
      operations: {
        idempotency: {
          execute: async (_input, execute) => ({
            kind: 'executed',
            outcome: await execute(),
          }),
          cleanupExpired: async () => 0,
        },
        execute: async () => ({
          type: 'data:ack',
          success: false,
          error: 'Forbidden',
        }),
      },
    });
    client = createClient(endpoint!.port);
    const stream = client.operations(metadata('good-token'));
    const response = nextMessage(stream);
    stream.write(
      operationRequest(
        { updateMessage: { messageId: 'foreign-message', content: 'x' } },
        {
          metadata: {
            correlationId: 'operation-1',
            deadline: operationDeadline(),
            idempotencyKey: 'update-foreign-message-1',
          },
        },
      ),
    );

    expect(await response).toMatchObject({
      correlationId: 'operation-1',
      failure: {
        code: 'FAILURE_CODE_PERMISSION_DENIED',
        message: 'operation is not authorized',
        retryable: false,
      },
    });
    stream.cancel();
  });

  test('requires mutation keys and replays committed outcomes without duplicate execution', async () => {
    const connection = createSqliteDatabase({
      mode: 'sqlite',
      path: ':memory:',
    });
    connection.sqlite!.exec(`
      CREATE TABLE runner_operation_idempotency (
        runner_id TEXT NOT NULL,
        operation_kind TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        request_fingerprint TEXT NOT NULL,
        status TEXT NOT NULL,
        outcome_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        PRIMARY KEY (runner_id, operation_kind, idempotency_key)
      )
    `);
    const idempotency = new SqlOperationIdempotencyStore({
      retentionMs: 60_000,
      database: connection.db,
      transaction: async (work) => work(),
    });
    const mutation = { messageId: 'message-1', content: 'committed' };
    let executions = 0;
    await idempotency.execute(
      {
        runnerId: 'runner-1',
        operationKind: 'updateMessage',
        idempotencyKey: 'mutation-1',
        request: mutation,
      },
      async () => {
        executions += 1;
        return { type: 'data:ack', success: true };
      },
    );

    const sessions = activeSessions();
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
      sessionRegistry: sessions,
      operations: {
        idempotency,
        execute: async () => {
          executions += 1;
          return { type: 'data:ack', success: true };
        },
      },
    });
    client = createClient(endpoint!.port);
    const stream = client.operations(metadata('good-token'));

    const missingKey = nextMessage(stream);
    stream.write(operationRequest({ updateMessage: mutation }));
    expect(await missingKey).toMatchObject({
      failure: {
        code: 'FAILURE_CODE_INVALID_ARGUMENT',
        message: 'a valid idempotency key is required for persistent mutations',
      },
    });

    const replay = nextMessage(stream);
    stream.write(
      operationRequest(
        { updateMessage: mutation },
        {
          metadata: {
            correlationId: 'replay',
            deadline: operationDeadline(),
            idempotencyKey: 'mutation-1',
          },
        },
      ),
    );
    expect(await replay).toMatchObject({
      correlationId: 'replay',
      outcome: 'success',
    });
    expect(executions).toBe(1);

    const conflict = nextMessage(stream);
    stream.write(
      operationRequest(
        { updateMessage: { ...mutation, content: 'different' } },
        {
          metadata: {
            correlationId: 'conflict',
            deadline: operationDeadline(),
            idempotencyKey: 'mutation-1',
          },
        },
      ),
    );
    expect(await conflict).toMatchObject({
      correlationId: 'conflict',
      failure: { code: 'FAILURE_CODE_CONFLICT', retryable: false },
    });
    expect(executions).toBe(1);

    const nanoidKey = nextMessage(stream);
    stream.write(
      operationRequest(
        { updateMessage: mutation },
        {
          metadata: {
            correlationId: 'nanoid-key',
            deadline: operationDeadline(),
            idempotencyKey: '_nanoid-style-key',
          },
        },
      ),
    );
    expect(await nanoidKey).toMatchObject({
      correlationId: 'nanoid-key',
      outcome: 'success',
    });
    expect(executions).toBe(2);

    stream.cancel();
    connection.close();
  });

  test('enforces operation concurrency and propagates stream cancellation', async () => {
    const sessions = activeSessions();
    const firstStarted = Promise.withResolvers<AbortSignal>();
    const firstCancelled = Promise.withResolvers<void>();
    endpoint = await startRunnerGrpcEndpoint({
      config: config({ maxPendingOperations: 1 }),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
      sessionRegistry: sessions,
      operations: {
        execute: async (_context, operation) => {
          firstStarted.resolve(operation.signal);
          operation.signal.addEventListener('abort', () => firstCancelled.resolve(), {
            once: true,
          });
          return new Promise(() => undefined);
        },
      },
    });
    client = createClient(endpoint!.port);
    const stream = client.operations(metadata('good-token'));
    stream.write(operationRequest({ getThread: { threadId: 'thread-1' } }));
    const signal = await firstStarted.promise;

    const limited = nextMessage(stream);
    stream.write(
      operationRequest(
        { getThread: { threadId: 'thread-2' } },
        {
          metadata: {
            correlationId: 'operation-2',
            deadline: operationDeadline(),
          },
        },
      ),
    );
    expect(await limited).toMatchObject({
      correlationId: 'operation-2',
      failure: { code: 'FAILURE_CODE_RESOURCE_EXHAUSTED' },
    });

    const status = statusOf(stream);
    stream.cancel();
    await status;
    await firstCancelled.promise;
    expect(signal.aborted).toBe(true);
  });

  test('returns DEADLINE_EXCEEDED and aborts work at the declared deadline', async () => {
    const sessions = activeSessions();
    const aborted = Promise.withResolvers<void>();
    let started = false;
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
      sessionRegistry: sessions,
      operations: {
        execute: async (_context, operation) => {
          started = true;
          operation.signal.addEventListener('abort', () => aborted.resolve(), {
            once: true,
          });
          return new Promise(() => undefined);
        },
      },
    });
    client = createClient(endpoint!.port);
    const stream = client.operations(metadata('good-token'));
    const response = nextMessage(stream);
    stream.write(
      operationRequest(
        { getThread: { threadId: 'thread-1' } },
        {
          metadata: {
            correlationId: 'deadline',
            deadline: operationDeadline(200),
          },
        },
      ),
    );

    expect(await response).toMatchObject({
      correlationId: 'deadline',
      failure: { code: 'FAILURE_CODE_DEADLINE_EXCEEDED' },
    });
    // On a loaded machine the request can arrive after its deadline: the
    // server then refuses it without starting the work. Work that started is
    // aborted at the deadline.
    if (started) await aborted.promise;
    stream.cancel();
  });
});

describe('runner gRPC events stream — receipt durability', () => {
  async function sendEvents(durabilities: string[], events: EventsHandlerOptions) {
    endpoint = await startRunnerGrpcEndpoint({
      config: config(),
      dependencies: {
        authenticateRunner: async () => 'runner-1',
        getRunnerUserId: async () => 'user-1',
      },
      events,
    });
    client = createClient(endpoint!.port);
    const control = client.control(metadata('good-token'));
    const hello = nextMessage(control);
    control.write({ hello: runnerHello() });
    await hello;
    const stream = client.events(metadata('good-token'));
    for (const [index, durability] of durabilities.entries()) {
      const reply = nextMessage(stream);
      stream.write({
        session: { sessionEpoch: '1' },
        scope: { threadId: 'thread-1', executionId: 'execution-1' },
        sequence: String(index + 1),
        event: { eventType: 'agent:chunk', data: { fields: {} }, durability },
      });
      expect(await reply).toMatchObject({
        accepted: { highestContiguousSequence: String(index + 1) },
      });
    }
  }

  test('marks only transient events of the default applyEvent as non-durable', async () => {
    const receipts = new MemoryEventReceiptStore();
    await sendEvents(['EVENT_DURABILITY_TRANSIENT', 'EVENT_DURABILITY_TRANSIENT'], {
      receipts,
      authorizeThread: async () => true,
    });
    expect(receipts.durableFlags).toEqual([false, false]);
  });

  test('a custom applyEvent keeps every event on the transactional path', async () => {
    const receipts = new MemoryEventReceiptStore();
    await sendEvents(['EVENT_DURABILITY_TRANSIENT'], {
      receipts,
      authorizeThread: async () => true,
      applyEvent: async () => {},
    });
    expect(receipts.durableFlags).toEqual([true]);
  });
});

describe('expireThenMarkOffline', () => {
  const recorder = () => {
    const calls: string[] = [];
    return {
      calls,
      deps: {
        expirePendingPermissions: async (runnerId: string, createdBefore?: string) => {
          calls.push(`expire:${runnerId}:${createdBefore ?? 'all'}`);
        },
        markRunnerOffline: async (runnerId: string) => {
          calls.push(`offline:${runnerId}`);
        },
      },
    };
  };

  test('a runner still gone: every card expires and it is marked offline', async () => {
    const { calls, deps } = recorder();
    await expireThenMarkOffline(deps, 'runner-1');
    expect(calls).toEqual(['expire:runner-1:all', 'offline:runner-1']);
  });

  test('a runner that already reconnected keeps its new cards and stays online', async () => {
    const { calls, deps } = recorder();
    await expireThenMarkOffline(deps, 'runner-1', '2026-07-13T00:01:00.000Z');
    expect(calls).toEqual(['expire:runner-1:2026-07-13T00:01:00.000Z']);
  });
});
