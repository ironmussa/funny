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
 * executor the sample's `data:x` request after its input check. The samples
 * were written before the operations were declared in one catalog, so this pins
 * the mapping across that move, and that the check accepts everything a runner
 * of the same release sends.
 *
 * The check changes a request in two ways only, both listed here: it drops the
 * `_field: 'field'` markers proto-loader adds for a present `optional` field,
 * and it reads a non-`optional` string that proto3 left out (because it was
 * empty) as `''`.
 */

/** `value` without proto-loader's `_field: 'field'` markers, at any depth. */
function withoutPresenceMarkers(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutPresenceMarkers);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, field]) => !(key.startsWith('_') && field === key.slice(1)))
      .map(([key, field]) => [key, withoutPresenceMarkers(field)]),
  );
}

/** Sample cases (operation, case index) whose empty string the check restores, and where. */
const EMPTY_STRINGS_RESTORED: ReadonlyArray<readonly [string, number, string, string?]> = [
  ['data:insert_comment', 1, 'payload', 'content'],
  ['data:update_message', 1, 'payload', 'content'],
  ['data:insert_tool_call', 1, 'payload', 'input'],
  ['data:find_tool_call', 1, 'payload', 'input'],
  ['data:update_tool_call_output', 1, 'payload', 'output'],
  ['data:update_queued_message', 1, 'content'],
  ['data:send_to_thread', 1, 'content'],
];

/** The request the executor gets for sample `index` of `name`. */
function checkedRequest(name: string, index: number, request: unknown): unknown {
  const expected: any = withoutPresenceMarkers(request);
  for (const [operation, caseIndex, field, nested] of EMPTY_STRINGS_RESTORED) {
    if (operation !== name || caseIndex !== index) continue;
    if (nested) expected[field][nested] = '';
    else expected[field] = '';
  }
  return expected;
}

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
  test('there is a sample for each operation', () => {
    expect(Object.keys(DATA_OPERATION_SAMPLES)).toHaveLength(106);
  });

  for (const [name, samples] of Object.entries(DATA_OPERATION_SAMPLES)) {
    test(`${name}: the value arrives as the sample says and becomes its checked request`, async () => {
      for (const [index, sample] of samples.cases.entries()) {
        expect(overTheWire(samples.kind, sample.value)).toEqual(sample.received);
        const handed = await requestFor(samples.kind, sample.received);
        expect(handed).toEqual(checkedRequest(name, index, sample.request));
        // Strict on the markers: `toEqual` would not see a leftover `undefined`.
        expect(JSON.stringify(handed)).not.toMatch(/"_[a-zA-Z]+":/);
      }
    });
  }

  // Regression: proto3 drops an empty list and a `false`, so the usual question
  // of a runner (no model too new, a new turn) was refused as malformed.
  test('data:route_model is accepted with nothing unavailable and a new turn', async () => {
    const question = {
      threadId: 't1',
      prompt: 'fix the typo',
      providers: ['claude'],
      unavailableModels: [],
      sameTurn: false,
    };
    const received = overTheWire('routeModel', question);
    expect(received).not.toHaveProperty('sameTurn');
    // SAFETY: what proto-loader decodes of a JSON value is a JSON object.
    const handed = await requestFor('routeModel', received as JsonObject);
    expect(handed).toEqual({ type: 'data:route_model', ...question });
  });

  test('data:route_model goes on without a verdict this server does not know', async () => {
    const question = { threadId: 't1', prompt: 'x', providers: ['claude'], unavailableModels: [] };
    const verdict = { level: 'titanic', model: 'claude:haiku-9', version: 'rubric-9' };
    const received = overTheWire('routeModel', { ...question, sameTurn: false, verdict });
    // SAFETY: what proto-loader decodes of a JSON value is a JSON object.
    const handed = await requestFor('routeModel', received as JsonObject);
    expect(handed).toMatchObject({ type: 'data:route_model', ...question });
    expect(handed).not.toHaveProperty('verdict.level');
  });
});
