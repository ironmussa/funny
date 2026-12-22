import { describe, expect, spyOn, test } from 'bun:test';
import { EventEmitter } from 'node:events';

import type { JsonObject } from '@funny/shared/json';
import { FailureCode } from '@funny/shared/runner-v2/common';

import { log } from '../../lib/logger.js';
import * as dataMessageHandlers from '../../services/data-message-handlers.js';
import * as dataOwnership from '../../services/data-ownership.js';
import * as dataScope from '../../services/data-scope.js';
import { resolveRunnerGrpcConfig } from '../../services/grpc/config.js';
import { createOperationsHandler } from '../../services/grpc/operations-handler.js';
import type {
  RunnerGrpcCall,
  RunnerGrpcCallContext,
} from '../../services/grpc/runner-grpc-server.js';
import type { RunnerGrpcSessionRegistry } from '../../services/grpc/session-registry.js';

/**
 * The server checks every data operation's request against the shape its
 * catalog entry declares, before the idempotency store, the ownership and scope
 * guards and the handler (openspec `runner-data-operation-catalog`, step 2).
 */

function stub<T>(partial: unknown): T {
  // SAFETY: only for the gRPC call and session-registry doubles; each partial
  // provides the members the operations handler uses (write/on, isActive).
  return partial as T;
}

class FakeCall extends EventEmitter {
  write: (message: unknown) => void = () => {};
}

interface Reply {
  correlationId: string;
  success?: unknown;
  failure?: { code: number; message: string; retryable: boolean };
}

/** One operations stream: what was executed, what the idempotency store saw, the replies. */
function openStream(options: { useRealExecutor?: boolean } = {}) {
  const call = new FakeCall();
  const executed: unknown[] = [];
  const idempotencyKeys: string[] = [];
  const replies: Reply[] = [];
  call.write = (message) => replies.push(stub<Reply>(message));
  const handler = createOperationsHandler(
    resolveRunnerGrpcConfig({}),
    stub<RunnerGrpcSessionRegistry>({ isActive: () => true }),
    {
      ...(options.useRealExecutor
        ? undefined
        : {
            execute: async (_context, operation) => {
              executed.push(operation.request);
              return { type: 'data:ack', success: true };
            },
          }),
      idempotency: {
        execute: async (input, run) => {
          idempotencyKeys.push(input.idempotencyKey);
          return { kind: 'executed', outcome: await run() };
        },
        cleanupExpired: async () => 0,
      },
    },
  );
  const context: RunnerGrpcCallContext = {
    correlationId: 'stream-1',
    method: 'operations',
    principal: { runnerId: 'runner-1', userId: 'user-1', tenantId: null },
  };
  handler(stub<RunnerGrpcCall>(call), context);
  let sent = 0;
  const send = async (kind: string, value: JsonObject): Promise<Reply> => {
    sent += 1;
    const correlationId = `corr-${sent}`;
    call.emit('data', {
      operation: kind,
      [kind]: value,
      session: { sessionEpoch: '1' },
      metadata: {
        correlationId,
        idempotencyKey: `idem-${sent}`,
        deadline: { seconds: String(Math.floor(Date.now() / 1000) + 600) },
      },
    });
    for (let waited = 0; waited < 200; waited += 1) {
      const reply = replies.find((candidate) => candidate.correlationId === correlationId);
      if (reply) return reply;
      await Bun.sleep(1);
    }
    throw new Error(`no reply to ${kind}`);
  };
  return { send, executed, idempotencyKeys };
}

const struct = { fields: { status: { kind: 'stringValue', stringValue: 'fired' } } };

/** One malformed request per operation group: [group, kind, value, operation name]. */
const MALFORMED: ReadonlyArray<readonly [string, string, JsonObject, string]> = [
  ['threads', 'updateThread', { updates: struct }, 'data:update_thread'],
  ['messages', 'insertMessage', { threadId: 't1', content: 'hi' }, 'data:insert_message'],
  [
    'permissions',
    'resolvePendingPermission',
    { decision: 'deny' },
    'data:resolve_pending_permission_request',
  ],
  ['projects', 'createProject', { name: 'repo' }, 'data:create_project'],
  ['queue', 'cancelQueuedMessage', {}, 'data:cancel_queued_message'],
  ['profile', 'getGithubAppToken', {}, 'data:get_github_app_token'],
  ['watchers', 'watcherUpdate', { patch: struct }, 'data:watcher_update'],
  ['jobs', 'jobInsert', { job: struct }, 'data:job_insert'],
  ['activities', 'activityUpdate', { patch: struct }, 'data:activity_update'],
  ['factory', 'factoryControlRun', { threadId: 't1', action: 'retry' }, 'data:factory_control_run'],
  ['automations', 'automationDelete', { threadId: 't1' }, 'data:automation_delete'],
];

describe('a malformed data operation is refused before anything runs', () => {
  for (const [group, kind, value, name] of MALFORMED) {
    test(`${group}: ${name} without a field it requires`, async () => {
      const stream = openStream();

      const refused = await stream.send(kind, value);
      expect(refused.failure).toEqual({
        code: FailureCode.INVALID_ARGUMENT,
        message: `operation request does not match ${name}`,
        retryable: false,
      });
      // Not executed, and not recorded as an accepted mutation.
      expect(stream.executed).toEqual([]);
      expect(stream.idempotencyKeys).toEqual([]);

      // The stream goes on: the runner's next operation is served.
      const served = await stream.send('getProject', { projectId: 'p1' });
      expect(served.failure).toBeUndefined();
      expect(stream.executed).toEqual([{ type: 'data:get_project', projectId: 'p1' }]);
    });
  }

  test('a field of the wrong type is refused', async () => {
    const stream = openStream();
    const refused = await stream.send('getThreadWithMessages', {
      threadId: 't1',
      messageLimit: 'many',
    });
    expect(refused.failure?.code).toBe(FailureCode.INVALID_ARGUMENT);
    const noTime = await stream.send('watcherListDue', {});
    expect(noTime.failure?.message).toBe('operation request does not match data:watcher_list_due');
    expect(stream.executed).toEqual([]);
  });

  test.each<[string, JsonObject]>([
    ['a path as its id', { id: '../../.ssh' }],
    ['the pid of every process', { pid: 1 }],
    ["the server's own group as pid", { pid: 0 }],
    ['a negative pid', { pid: -4242 }],
    ['an ended status', { status: 'exited' }],
    ['a kind that does not exist', { kind: 'root' }],
  ])('a job row with %s is refused', async (_name, forged) => {
    const row: JsonObject = {
      id: 'j1',
      threadId: 't1',
      command: 'true',
      pid: 4242,
      logPath: '/jobs/j1/log',
      exitPath: '/jobs/j1/exit',
      status: 'running',
      startedAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    const stream = openStream();
    const insert = (job: JsonObject) => stream.send('jobInsert', { threadId: 't1', job });
    expect((await insert({ ...row, ...forged })).failure?.code).toBe(FailureCode.INVALID_ARGUMENT);
    expect(stream.executed).toEqual([]);
    expect((await insert(row)).failure).toBeUndefined();
  });

  test('an empty required identifier is refused like a missing one', async () => {
    const stream = openStream();
    const refused = await stream.send('deleteThread', { threadId: '' });
    expect(refused.failure?.code).toBe(FailureCode.INVALID_ARGUMENT);
    expect(stream.idempotencyKeys).toEqual([]);
  });
});

describe('what the check does to a request it accepts', () => {
  test('a lookup by an empty id is still a lookup (a scratch thread has no project)', async () => {
    const stream = openStream();
    expect((await stream.send('getProject', {})).failure).toBeUndefined();
    expect((await stream.send('getThread', {})).failure).toBeUndefined();
    expect(stream.executed).toEqual([
      { type: 'data:get_project', projectId: '' },
      { type: 'data:get_thread', threadId: '' },
    ]);
  });

  test('fields the operation does not declare are dropped, and an empty text is restored', async () => {
    const stream = openStream();
    await stream.send('updateToolCallOutput', {
      toolCallId: 'tc1',
      // proto3 sent no `output`: it was empty.
      notAField: 'x',
    });
    await stream.send('insertToolCall', {
      messageId: 'm1',
      name: 'Bash',
      input: '{}',
      author: 'me',
      _author: 'author',
    });
    expect(stream.executed).toEqual([
      { type: 'data:update_tool_call_output', payload: { toolCallId: 'tc1', output: '' } },
      {
        type: 'data:insert_tool_call',
        payload: { messageId: 'm1', name: 'Bash', input: '{}', author: 'me' },
      },
    ]);
    expect(JSON.stringify(stream.executed)).not.toContain('_author');
  });

  test('a user id in the value never replaces the authenticated runner', async () => {
    const stream = openStream();
    await stream.send('createPermissionRule', {
      projectPath: '/repo',
      toolName: 'Bash',
      decision: 'allow',
      userId: 'someone-else',
    });
    expect(stream.executed).toEqual([
      {
        type: 'data:create_permission_rule',
        payload: { projectPath: '/repo', toolName: 'Bash', decision: 'allow', userId: 'user-1' },
      },
    ]);
  });
});

describe('the refusal is logged without the request', () => {
  test('field paths and the operation, never a value', async () => {
    const warn = spyOn(log, 'warn').mockImplementation(() => log);
    try {
      const stream = openStream();
      await stream.send('insertMessage', { threadId: 't1', content: 'TOP-SECRET-CONTENT' });
      // winston's overloads type a call as one object; the logger is called (message, meta).
      const calls: unknown[][] = warn.mock.calls;
      const logged = calls.filter(([message]) =>
        String(message).includes('does not match its declared shape'),
      );
      expect(logged).toHaveLength(1);
      expect(logged[0]?.[1]).toMatchObject({
        namespace: 'runner-grpc',
        runnerId: 'runner-1',
        operation: 'data:insert_message',
        issues: ['payload.role: invalid_type'],
      });
      expect(JSON.stringify(warn.mock.calls)).not.toContain('TOP-SECRET-CONTENT');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('the guards and the handler read the checked request', () => {
  test('ownership, scope and the executor get the same object', async () => {
    const ownership = spyOn(dataOwnership, 'assertDataOwnership').mockResolvedValue({ ok: true });
    const scope = spyOn(dataScope, 'assertRunnerDataScope').mockResolvedValue({ ok: true });
    const execute = spyOn(dataMessageHandlers, 'executeDataMessage').mockResolvedValue({
      type: 'data:ack',
      success: true,
    });
    try {
      const stream = openStream({ useRealExecutor: true });
      const reply = await stream.send('updateMessage', {
        messageId: 'm1',
        content: 'edited',
        notAField: 'dropped',
      });
      expect(reply.failure).toBeUndefined();

      const checked = {
        type: 'data:update_message',
        payload: { messageId: 'm1', content: 'edited' },
      };
      expect(ownership.mock.calls).toEqual([['user-1', checked]]);
      expect(scope.mock.calls).toEqual([['runner-1', checked]]);
      expect(execute.mock.calls).toEqual([
        ['runner-1', 'user-1', checked, { sessionCurrent: expect.any(Function) }],
      ]);
      // One object, not three equal copies: nothing between the guards and the
      // handler can read a different request.
      const request = ownership.mock.calls[0]?.[1];
      expect(scope.mock.calls[0]?.[1]).toBe(request);
      expect(execute.mock.calls[0]?.[2]).toBe(request);
    } finally {
      ownership.mockRestore();
      scope.mockRestore();
      execute.mockRestore();
    }
  });
});

describe('an operation knows whether the session that accepted it is still active', () => {
  test('sessionCurrent follows the epoch the operation arrived with', async () => {
    let activeEpoch = 1n;
    let sessionCurrent: (() => boolean) | null = null;
    const call = new FakeCall();
    const replies: Reply[] = [];
    call.write = (message) => replies.push(stub<Reply>(message));
    const handler = createOperationsHandler(
      resolveRunnerGrpcConfig({}),
      stub<RunnerGrpcSessionRegistry>({
        isActive: (_runnerId: string, epoch: bigint) => epoch === activeEpoch,
      }),
      {
        execute: async (_context, operation) => {
          sessionCurrent = operation.sessionCurrent;
          return { type: 'data:ack', success: true };
        },
        idempotency: {
          execute: async (_input, run) => ({ kind: 'executed', outcome: await run() }),
          cleanupExpired: async () => 0,
        },
      },
    );
    handler(stub<RunnerGrpcCall>(call), {
      correlationId: 'stream-1',
      method: 'operations',
      principal: { runnerId: 'runner-1', userId: 'user-1', tenantId: null },
    });

    call.emit('data', {
      operation: 'getProject',
      getProject: { projectId: 'p1' },
      session: { sessionEpoch: '1' },
      metadata: {
        correlationId: 'corr-1',
        idempotencyKey: 'idem-1',
        deadline: { seconds: String(Math.floor(Date.now() / 1000) + 600) },
      },
    });
    for (let waited = 0; waited < 200 && !sessionCurrent; waited += 1) await Bun.sleep(1);

    expect(sessionCurrent!()).toBe(true);
    // The runner reconnected: the operation's session is no longer the active one.
    activeEpoch = 2n;
    expect(sessionCurrent!()).toBe(false);
  });
});
