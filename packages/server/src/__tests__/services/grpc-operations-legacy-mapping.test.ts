import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';

import { FailureCode } from '@funny/shared/runner-v2/common';

import { resolveRunnerGrpcConfig } from '../../services/grpc/config.js';
import {
  createOperationsHandler,
  type OperationOutcome,
} from '../../services/grpc/operations-handler.js';
import type {
  RunnerGrpcCall,
  RunnerGrpcCallContext,
} from '../../services/grpc/runner-grpc-server.js';
import type { RunnerGrpcSessionRegistry } from '../../services/grpc/session-registry.js';
import type { OperationIdempotencyStore } from '../../services/operation-idempotency.js';

function stub<T>(partial: unknown): T {
  // SAFETY: only for gRPC call and session-registry doubles; each test's partial
  // provides the members the operations handler uses (write/on, isActive).
  return partial as T;
}

/** A gRPC operations call: the handler listens for data and writes replies. */
class FakeCall extends EventEmitter {
  write: (message: unknown) => void = () => {};
}

/** No idempotency key reaches the store in these tests. */
const unusedExecute: OperationIdempotencyStore['execute'] = async () => {
  throw new Error('idempotency store not expected');
};

const struct = { fields: { a: { kind: 'stringValue', stringValue: 'x' } } };

// What each operation's value becomes is in `grpc-operations-samples.test.ts`
// (and, per catalog entry, in shared's `runner-data-operations.test.ts`). These
// are the cases with a rule to explain.

type Outcome = {
  request?: Record<string, unknown>;
  failure?: { code: number; message: string; retryable?: boolean };
};

async function mapViaHandler(
  request: Record<string, unknown>,
  userId: string | null = 'user-1',
): Promise<Outcome> {
  const call = new FakeCall();
  let captured: Record<string, unknown> | undefined;
  const done = new Promise<Outcome>((resolve) => {
    call.write = (message: any) => {
      resolve(message.failure ? { failure: message.failure } : { request: captured });
    };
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
    principal: { runnerId: 'runner-1', userId, tenantId: null },
  };
  handler(stub<RunnerGrpcCall>(call), context);
  call.emit('data', {
    ...request,
    session: { sessionEpoch: '1' },
    metadata: {
      correlationId: 'corr-1',
      idempotencyKey: 'idem-1',
      deadline: { seconds: String(Math.floor(Date.now() / 1000) + 600) },
    },
  });
  return done;
}

const mapKind = async (kind: string, value: Record<string, unknown>) =>
  (await mapViaHandler({ operation: kind, [kind]: value })).request;

const decoded = { a: 'x' };

describe('operations handler legacy request mapping', () => {
  test('the factory tools carry the thread, the run and the action, and no user', async () => {
    expect(await mapKind('factoryListRuns', { threadId: 't1' })).toEqual({
      type: 'data:factory_list_runs',
      threadId: 't1',
    });
    expect(
      await mapKind('factoryControlRun', { threadId: 't1', runId: 'r1', action: 'stop' }),
    ).toEqual({ type: 'data:factory_control_run', threadId: 't1', runId: 'r1', action: 'stop' });
    expect(await mapKind('factoryRequestApproval', { threadId: 't1', runId: 'r1' })).toEqual({
      type: 'data:factory_request_approval',
      threadId: 't1',
      runId: 'r1',
    });
  });

  test('a message to another thread carries the sender, the target, the text and the depth, and no user', async () => {
    expect(
      await mapKind('sendToThread', { threadId: 't1', target: 'b1', content: 'hi', chainDepth: 2 }),
    ).toEqual({
      type: 'data:send_to_thread',
      threadId: 't1',
      target: 'b1',
      content: 'hi',
      chainDepth: 2,
    });
  });

  test('a stage move carries the sender, the target and the stage, and no user', async () => {
    expect(
      await mapKind('setThreadStage', { threadId: 't1', target: 'b1', stage: 'done' }),
    ).toEqual({ type: 'data:set_thread_stage', threadId: 't1', target: 'b1', stage: 'done' });
  });

  test('a queued message removal carries the sender, the target and the message, and no user', async () => {
    expect(
      await mapKind('removeQueuedMessage', { threadId: 't1', target: 'b1', messageId: 'q1' }),
    ).toEqual({
      type: 'data:remove_queued_message',
      threadId: 't1',
      target: 'b1',
      messageId: 'q1',
    });
  });

  test('a secret deletion request carries the asking thread, the secret and the reason, and no user', async () => {
    expect(
      await mapKind('requestSecretDeletion', {
        threadId: 't1',
        name: 'API_KEY',
        scope: 'user',
        reason: 'old',
      }),
    ).toEqual({
      type: 'data:request_secret_deletion',
      threadId: 't1',
      name: 'API_KEY',
      scope: 'user',
      reason: 'old',
    });
  });

  test('a settings read carries the asking thread, and no user', async () => {
    expect(await mapKind('getSettings', { threadId: 't1' })).toEqual({
      type: 'data:get_settings',
      threadId: 't1',
    });
  });

  test('a factory send carries the issues, and the flow only when named', async () => {
    expect(
      await mapKind('factorySubmitIssues', { threadId: 't1', issueNumbers: [4, 9], flowName: 'f' }),
    ).toEqual({
      type: 'data:factory_submit_issues',
      threadId: 't1',
      issueNumbers: [4, 9],
      flowName: 'f',
    });
    expect(await mapKind('factorySubmitIssues', { threadId: 't1', issueNumbers: [4] })).toEqual({
      type: 'data:factory_submit_issues',
      threadId: 't1',
      issueNumbers: [4],
    });
  });

  test('restores proto3 defaults for sparse values', async () => {
    expect(await mapKind('getThreadMessages', { threadId: 't1' })).toEqual({
      type: 'data:get_thread_messages',
      threadId: 't1',
      direction: 'before',
    });
    expect(
      await mapKind('getThreadMessages', {
        threadId: 't1',
        direction: 'MESSAGE_PAGE_DIRECTION_AFTER',
      }),
    ).toEqual({ type: 'data:get_thread_messages', threadId: 't1', direction: 'after' });
    expect(await mapKind('insertMessage', { threadId: 't1', role: 'assistant' })).toEqual({
      type: 'data:insert_message',
      threadId: 't1',
      payload: {
        threadId: 't1',
        role: 'assistant',
        content: '',
        images: null,
        model: null,
        permissionMode: null,
        effort: null,
        author: null,
        timestamp: null,
      },
    });
    expect(await mapKind('getGithubToken', {})).toEqual({
      type: 'data:get_github_token',
      userId: 'user-1',
    });
    expect(await mapKind('setBuiltinProviders', {})).toEqual({
      type: 'data:set_builtin_providers',
      active: [],
    });
    expect(await mapKind('createProject', { name: 'n', path: '/p' })).toEqual({
      type: 'data:create_project',
      name: 'n',
      path: '/p',
      userId: 'user-1',
      orgId: null,
    });
  });

  test('a watcher update carries the due time it expects, when the runner sends one', async () => {
    expect(
      await mapKind('watcherUpdate', {
        watcherId: 'w1',
        patch: struct,
        expectedNextWakeAtMs: '300000',
      }),
    ).toEqual({
      type: 'data:watcher_update',
      payload: { id: 'w1', patch: decoded, expectedNextWakeAt: 300000 },
    });
  });

  test('infers the operation kind from the populated oneof field', async () => {
    const outcome = await mapViaHandler({ getProject: { projectId: 'p9' } });
    expect(outcome.request).toEqual({ type: 'data:get_project', projectId: 'p9' });
  });

  test('rejects unknown operations, including prototype property names', async () => {
    for (const operation of ['notAnOperation', 'constructor', 'toString', '__proto__']) {
      const outcome = await mapViaHandler({ operation });
      expect({ operation, failure: outcome.failure }).toEqual({
        operation,
        failure: {
          code: FailureCode.INVALID_ARGUMENT,
          message: 'operation is not allowed',
          retryable: false,
        },
      });
    }
  });
});

async function respondVia(result: OperationOutcome): Promise<any> {
  const call = new FakeCall();
  const written = new Promise<any>((resolve) => {
    call.write = resolve;
  });
  const handler = createOperationsHandler(
    resolveRunnerGrpcConfig({}),
    stub<RunnerGrpcSessionRegistry>({ isActive: () => true }),
    {
      execute: async () => result,
      idempotency: { execute: unusedExecute, cleanupExpired: async () => 0 },
    },
  );
  handler(stub<RunnerGrpcCall>(call), {
    correlationId: 'stream-1',
    method: 'operations',
    principal: { runnerId: 'runner-1', userId: 'user-1', tenantId: null },
  });
  call.emit('data', {
    getThreadMessages: { threadId: 't1' },
    session: { sessionEpoch: '1' },
    metadata: {
      correlationId: 'corr-1',
      deadline: { seconds: String(Math.floor(Date.now() / 1000) + 600) },
    },
  });
  return written;
}

describe('operations handler lookup responses', () => {
  test('a message page is a success, not a missing thread', async () => {
    const message = await respondVia({
      type: 'data:get_thread_messages_response',
      messages: [],
      hasMore: false,
      hasMoreAfter: false,
    });
    expect(message.failure).toBeUndefined();
    expect(message.success?.threadMessages).toMatchObject({ messages: [], hasMore: false });
  });

  test('an empty thread lookup is NOT_FOUND', async () => {
    const message = await respondVia({ type: 'data:get_thread_response', thread: null });
    expect(message.failure?.code).toBe(FailureCode.NOT_FOUND);
  });
});
