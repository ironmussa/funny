import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';

import { fromJsonString, toBinary } from '@bufbuild/protobuf';
import type { JsonObject } from '@funny/shared/json';
import {
  DATA_OPERATION_SAMPLES,
  SAMPLE_PRINCIPAL_USER_ID,
} from '@funny/shared/runner-data-operations/samples';
import { OperationsRequestSchema } from '@funny/shared/runner-v2/operations';
import { loadSync } from '@grpc/proto-loader';

import { resolveRunnerGrpcConfig } from '../../services/grpc/config.js';
import { createOperationsHandler } from '../../services/grpc/operations-handler.js';
import type {
  RunnerGrpcCall,
  RunnerGrpcCallContext,
} from '../../services/grpc/runner-grpc-server.js';
import type { RunnerGrpcSessionRegistry } from '../../services/grpc/session-registry.js';

/**
 * The server's half of the data operation samples: a value the runner sends is
 * decoded as the sample's `received`, and the operations handler hands the
 * sample's `data:x` request to the executor. The samples were written before
 * the operations were declared in one catalog, so this pins the mapping across
 * that move.
 */

function stub<T>(partial: unknown): T {
  // SAFETY: only for the gRPC call and session-registry doubles; each partial
  // provides the members the operations handler uses (write/on, isActive).
  return partial as T;
}

class FakeCall extends EventEmitter {
  write: (message: unknown) => void = () => {};
}

/** The request the handler hands to its executor for `value`, or the failure it answers. */
async function requestFor(kind: string, value: JsonObject): Promise<unknown> {
  const call = new FakeCall();
  let captured: unknown;
  const done = new Promise<unknown>((settle) => {
    call.write = (message: any) => settle(message.failure ? message : captured);
  });
  const handler = createOperationsHandler(
    resolveRunnerGrpcConfig({}),
    stub<RunnerGrpcSessionRegistry>({ isActive: () => true }),
    {
      execute: async (_context, operation) => {
        captured = operation.request;
        return { success: true };
      },
      idempotency: {
        execute: async (_input, run) => ({ kind: 'executed', outcome: await run() }),
        cleanupExpired: async () => 0,
      },
    },
  );
  const context: RunnerGrpcCallContext = {
    correlationId: 'stream-1',
    method: 'operations',
    principal: { runnerId: 'runner-1', userId: SAMPLE_PRINCIPAL_USER_ID, tenantId: null },
  };
  handler(stub<RunnerGrpcCall>(call), context);
  call.emit('data', {
    operation: kind,
    [kind]: value,
    session: { sessionEpoch: '1' },
    metadata: {
      correlationId: 'corr-1',
      idempotencyKey: 'idem-1',
      deadline: { seconds: String(Math.floor(Date.now() / 1000) + 600) },
    },
  });
  return done;
}

// The options `runner-grpc-server.ts` loads the service with.
const protocolRoot = resolve(import.meta.dir, '..', '..', '..', '..', '..', 'protocol');
const definition = loadSync(resolve(protocolRoot, 'runner', 'v2', 'control.proto'), {
  defaults: false,
  enums: Number,
  keepCase: false,
  longs: String,
  oneofs: true,
  includeDirs: [protocolRoot],
});
const service = definition['runner.v2.RunnerTransportService'];
const operationsMethod = Object.values(service ?? {}).find(
  (method) => stub<{ path?: string }>(method).path?.endsWith('/Operations') === true,
);
const deserializeRequest = stub<{ requestDeserialize(bytes: Buffer): Record<string, unknown> }>(
  operationsMethod,
).requestDeserialize;

/** `value` encoded as the runner encodes it and decoded as the server decodes it. */
function overTheWire(kind: string, value: JsonObject): unknown {
  const bytes = toBinary(
    OperationsRequestSchema,
    fromJsonString(OperationsRequestSchema, JSON.stringify({ [kind]: value })),
  );
  const decoded = deserializeRequest(Buffer.from(bytes));
  expect(decoded.operation).toBe(kind);
  return decoded[kind];
}

describe('server data operation samples', () => {
  test('there is a sample for each of the 76 operations', () => {
    expect(Object.keys(DATA_OPERATION_SAMPLES)).toHaveLength(76);
  });

  for (const [name, samples] of Object.entries(DATA_OPERATION_SAMPLES)) {
    test(`${name}: the value arrives as the sample says and becomes its request`, async () => {
      for (const sample of samples.cases) {
        expect(overTheWire(samples.kind, sample.value)).toEqual(sample.received);
        expect(await requestFor(samples.kind, sample.received)).toEqual(sample.request);
      }
    });
  }
});
