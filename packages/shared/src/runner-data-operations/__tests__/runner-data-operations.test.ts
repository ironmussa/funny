import { describe, expect, test } from 'bun:test';

import {
  DATA_OPERATIONS,
  dataOperationNamed,
  dataOperationOfKind,
  isDataOperationName,
  toDataRequest,
  toWireOperation,
  type DataOperationName,
} from '../index.js';
import { DATA_OPERATION_SAMPLES, SAMPLE_PRINCIPAL_USER_ID } from './samples.js';

/**
 * The catalog against the samples written before it existed: each entry sends
 * what the runner sent and builds the request the server built, and that
 * request passes the entry's own input check.
 */
describe('runner data operation catalog', () => {
  test('declares the 103 operations of the samples, each once', () => {
    const names: string[] = DATA_OPERATIONS.map((operation) => operation.name);
    expect(names).toHaveLength(103);
    expect(new Set(names).size).toBe(103);
    expect(new Set(DATA_OPERATIONS.map((operation) => operation.kind)).size).toBe(103);
    expect([...names].sort()).toEqual(Object.keys(DATA_OPERATION_SAMPLES).sort());
  });

  for (const operation of DATA_OPERATIONS) {
    const samples = DATA_OPERATION_SAMPLES[operation.name];

    test(`${operation.name} round trip`, () => {
      expect(samples?.kind).toBe(operation.kind);
      for (const sample of samples?.cases ?? []) {
        expect(toWireOperation(operation.name, sample.body)).toEqual({
          kind: operation.kind,
          value: sample.value,
        });
        const request = toDataRequest(operation, sample.received, SAMPLE_PRINCIPAL_USER_ID);
        expect<object>(request).toEqual(sample.request);
        const { type: _type, ...fields } = request;
        const checked = operation.input.safeParse(fields);
        expect({ name: operation.name, issues: checked.error?.issues ?? [] }).toEqual({
          name: operation.name,
          issues: [],
        });
      }
    });
  }

  test('looks an operation up by name or kind, and never by a prototype name', () => {
    expect(dataOperationNamed('data:get_thread')?.kind).toBe('getThread');
    expect(dataOperationOfKind('getThreadByProviderSessionId')?.name).toBe(
      'data:get_thread_by_session_id',
    );
    for (const name of ['toString', 'constructor', '__proto__', 'data:nope', '']) {
      expect(dataOperationNamed(name)).toBeUndefined();
      expect(dataOperationOfKind(name)).toBeUndefined();
      expect(isDataOperationName(name)).toBe(false);
    }
  });

  test('the attributes that used to be hand-kept sets', () => {
    const where = (keep: (operation: (typeof DATA_OPERATIONS)[number]) => boolean) =>
      DATA_OPERATIONS.filter(keep)
        .map((operation): string => operation.kind)
        .sort();
    // The runner's and the server's copies of the persistent-mutation set.
    expect(where((operation) => operation.persistent)).toEqual(
      [
        'insertMessage',
        'insertToolCall',
        'updateThread',
        'updateMessage',
        'updateToolCallOutput',
        'saveThreadEvent',
        'createPendingPermission',
        'resolvePendingPermission',
        'expirePendingPermission',
        'insertComment',
        'deleteMessagesAfter',
        'createProject',
        'createThread',
        'deleteThread',
        'enqueueMessage',
        'dequeueMessage',
        'cancelQueuedMessage',
        'updateQueuedMessage',
        'updateProfile',
        'setBuiltinProviders',
        'watcherInsert',
        'watcherUpdate',
        'watcherDeleteByThread',
        'jobInsert',
        'jobUpdate',
        'jobDeleteByThread',
        'createPermissionRule',
        'activityStart',
        'activityUpdate',
        'activityReconcile',
      ].sort(),
    );
    expect(where((operation) => operation.notFound === 'thread')).toEqual([
      'getThread',
      'getThreadByExternalRequestId',
      'getThreadByProviderSessionId',
      'getThreadWithMessages',
    ]);
    expect(where((operation) => operation.notFound === 'toolCall')).toEqual([
      'findToolCall',
      'getToolCall',
    ]);
  });
});

/** Every `userId` in `value`, at any depth. */
function userIdsIn(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.flatMap(userIdsIn);
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, field]) =>
    key === 'userId' ? [field] : userIdsIn(field),
  );
}

describe('the user of a request is the principal, never the value', () => {
  const FORGED = 'someone-else';
  const forgedStruct = { fields: { userId: { kind: 'stringValue', stringValue: FORGED } } };

  for (const operation of DATA_OPERATIONS) {
    test(`${operation.name} takes no user id from the wire value`, () => {
      const sample = DATA_OPERATION_SAMPLES[operation.name]?.cases[0];
      // A value that claims another user everywhere a field could carry one.
      const value = {
        ...sample?.received,
        userId: FORGED,
        ...(operation.name === 'data:list_projects' && { ownerId: FORGED }),
      };
      const request = toDataRequest(operation, value, 'principal');
      const ids = userIdsIn(request);
      // Operations that copy the whole value (a `Struct` row, an inline spread)
      // carry what the runner sent; where the request names a user, the
      // principal's id wins over the forged one.
      const named = userIdsIn(
        toDataRequest(operation, { ...sample?.received }, 'principal'),
      ).includes('principal');
      if (named) expect(ids).not.toContain(FORGED);
    });
  }

  test('a thread row that names another user is created for the principal', () => {
    const create = dataOperationNamed('data:create_thread')!;
    expect(toDataRequest(create, { thread: forgedStruct }, 'principal')).toEqual({
      type: 'data:create_thread',
      payload: { userId: 'principal' },
    });
  });

  test('a permission rule that names another user is stored for the principal', () => {
    const rule = dataOperationNamed('data:create_permission_rule')!;
    expect(
      toDataRequest(rule, { projectPath: '/r', toolName: 'Bash', userId: FORGED }, 'principal'),
    ).toMatchObject({ payload: { userId: 'principal' } });
  });

  test('the operations that name a user', () => {
    const naming: DataOperationName[] = [];
    for (const operation of DATA_OPERATIONS) {
      const sample = DATA_OPERATION_SAMPLES[operation.name]?.cases[0];
      const request = toDataRequest(operation, { ...sample?.received }, 'principal');
      if (userIdsIn(request).includes('principal')) naming.push(operation.name);
    }
    expect(naming.sort()).toEqual([
      'data:create_permission_rule',
      'data:create_project',
      'data:create_thread',
      'data:find_permission_rule',
      'data:get_github_token',
      'data:get_minimax_api_key',
      'data:get_profile',
      'data:get_provider_key',
      'data:job_list_by_user',
      'data:list_permission_rules',
      'data:list_projects',
      'data:resolve_agent_execution_profile',
      'data:resolve_project_path',
      'data:update_profile',
      'data:watcher_list_by_user',
    ]);
  });
});
