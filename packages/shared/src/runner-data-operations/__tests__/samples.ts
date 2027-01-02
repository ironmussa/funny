/**
 * One literal sample per way a runner sends each data operation, written from
 * what the runner and the server produced BEFORE the catalog existed (the
 * runner's `mapRunnerOperation`, the real protobuf encoding and proto-loader
 * decoding, and the server's legacy request mapping). The catalog's mappers are
 * checked against these, so moving a mapping cannot rewrite its own
 * expectation. Do not regenerate this file from the catalog.
 *
 * `received` differs from `value` where proto3 drops a field at its default
 * (`content: ''`, an empty list), where a `google.protobuf.Struct` arrives in
 * wire form, and by the `_field: 'field'` marker proto-loader adds for a
 * present `optional` field (`oneofs: true`).
 */

import type { JsonObject } from '../../json.js';

/** What the judge of the automatic model says. */
const VERDICT = { level: 'mid', model: 'claude:haiku-5.5', version: 'rubric-1', durationMs: 900 };

/** The user id of the authenticated runner in every `request` below. */
export const SAMPLE_PRINCIPAL_USER_ID = 'user-1';

export interface DataOperationSample {
  /** What a runner caller passes to `sendRemoteData`. */
  readonly body: object;
  /** The `OperationsRequest` field value the runner sends. */
  readonly value: JsonObject;
  /** That value as the server's proto-loader decodes it. */
  readonly received: JsonObject;
  /** The `data:x` request the server builds from `received` for the sample principal. */
  readonly request: object;
}

export interface DataOperationSamples {
  /** The `OperationsRequest` oneof case. */
  readonly kind: string;
  readonly cases: readonly DataOperationSample[];
}

/** `data:x` name → its samples. */
export const DATA_OPERATION_SAMPLES: { readonly [name: string]: DataOperationSamples } = {
  'data:get_thread': {
    kind: 'getThread',
    cases: [
      {
        body: { threadId: 't1' },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:get_thread', threadId: 't1' },
      },
    ],
  },
  'data:get_thread_by_external_request_id': {
    kind: 'getThreadByExternalRequestId',
    cases: [
      {
        body: { externalRequestId: 'ext1' },
        value: { externalRequestId: 'ext1' },
        received: { externalRequestId: 'ext1' },
        request: { type: 'data:get_thread_by_external_request_id', externalRequestId: 'ext1' },
      },
    ],
  },
  'data:get_thread_by_session_id': {
    kind: 'getThreadByProviderSessionId',
    cases: [
      {
        body: { sessionId: 's1' },
        value: { providerSessionId: 's1' },
        received: { providerSessionId: 's1' },
        request: { type: 'data:get_thread_by_session_id', sessionId: 's1' },
      },
    ],
  },
  'data:get_thread_with_messages': {
    kind: 'getThreadWithMessages',
    cases: [
      {
        body: { threadId: 't1', messageLimit: 50, messageProgress: 3, messageAnchorId: 'm1' },
        value: { threadId: 't1', messageLimit: 50, messageProgress: 3, messageAnchorId: 'm1' },
        received: {
          threadId: 't1',
          messageLimit: 50,
          _messageLimit: 'messageLimit',
          messageProgress: 3,
          _messageProgress: 'messageProgress',
          messageAnchorId: 'm1',
          _messageAnchorId: 'messageAnchorId',
        },
        request: {
          type: 'data:get_thread_with_messages',
          threadId: 't1',
          messageLimit: 50,
          _messageLimit: 'messageLimit',
          messageProgress: 3,
          _messageProgress: 'messageProgress',
          messageAnchorId: 'm1',
          _messageAnchorId: 'messageAnchorId',
        },
      },
      {
        body: { threadId: 't1', messageLimit: undefined, messageProgress: undefined },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:get_thread_with_messages', threadId: 't1' },
      },
    ],
  },
  'data:get_thread_messages': {
    kind: 'getThreadMessages',
    cases: [
      {
        body: { threadId: 't1', limit: 50, cursor: 'c1', direction: 'after' },
        value: { threadId: 't1', limit: 50, cursor: 'c1', direction: 2 },
        received: { threadId: 't1', cursor: 'c1', _cursor: 'cursor', limit: 50, direction: 2 },
        request: {
          type: 'data:get_thread_messages',
          threadId: 't1',
          cursor: 'c1',
          _cursor: 'cursor',
          limit: 50,
          direction: 'after',
        },
      },
      {
        body: { threadId: 't1', limit: 20, cursor: undefined, direction: undefined },
        value: { threadId: 't1', limit: 20, direction: 1 },
        received: { threadId: 't1', limit: 20, direction: 1 },
        request: {
          type: 'data:get_thread_messages',
          threadId: 't1',
          limit: 20,
          direction: 'before',
        },
      },
      {
        body: { threadId: 't1', limit: 0, cursor: undefined, direction: 'before' },
        value: { threadId: 't1', limit: 0, direction: 1 },
        received: { threadId: 't1', direction: 1 },
        request: { type: 'data:get_thread_messages', threadId: 't1', direction: 'before' },
      },
    ],
  },
  'data:search_threads': {
    kind: 'searchThreads',
    cases: [
      {
        body: {
          query: 'needle',
          author: 'me',
          since: '2026-01-01T00:00:00Z',
          until: '2026-02-01T00:00:00Z',
          projectId: 'p1',
          limit: 10,
          caseSensitive: true,
        },
        value: {
          query: 'needle',
          author: 'me',
          since: '2026-01-01T00:00:00Z',
          until: '2026-02-01T00:00:00Z',
          projectId: 'p1',
          limit: 10,
          caseSensitive: true,
        },
        received: {
          query: 'needle',
          _query: 'query',
          author: 'me',
          _author: 'author',
          since: '2026-01-01T00:00:00Z',
          _since: 'since',
          until: '2026-02-01T00:00:00Z',
          _until: 'until',
          projectId: 'p1',
          _projectId: 'projectId',
          limit: 10,
          _limit: 'limit',
          caseSensitive: true,
          _caseSensitive: 'caseSensitive',
        },
        request: {
          type: 'data:search_threads',
          query: 'needle',
          _query: 'query',
          author: 'me',
          _author: 'author',
          since: '2026-01-01T00:00:00Z',
          _since: 'since',
          until: '2026-02-01T00:00:00Z',
          _until: 'until',
          projectId: 'p1',
          _projectId: 'projectId',
          limit: 10,
          _limit: 'limit',
          caseSensitive: true,
          _caseSensitive: 'caseSensitive',
        },
      },
      {
        body: { query: 'needle' },
        value: { query: 'needle' },
        received: { query: 'needle', _query: 'query' },
        request: { type: 'data:search_threads', query: 'needle', _query: 'query' },
      },
      { body: {}, value: {}, received: {}, request: { type: 'data:search_threads' } },
    ],
  },
  'data:create_thread': {
    kind: 'createThread',
    cases: [
      {
        body: {
          payload: {
            id: 't1',
            projectId: 'p1',
            userId: 'caller-says',
            title: 'A thread',
            mode: 'local',
            status: 'pending',
            isScratch: false,
            cost: 0,
            branch: null,
          },
        },
        value: {
          thread: {
            id: 't1',
            projectId: 'p1',
            userId: 'caller-says',
            title: 'A thread',
            mode: 'local',
            status: 'pending',
            isScratch: false,
            cost: 0,
            branch: null,
          },
        },
        received: {
          thread: {
            fields: {
              id: { stringValue: 't1', kind: 'stringValue' },
              projectId: { stringValue: 'p1', kind: 'stringValue' },
              userId: { stringValue: 'caller-says', kind: 'stringValue' },
              title: { stringValue: 'A thread', kind: 'stringValue' },
              mode: { stringValue: 'local', kind: 'stringValue' },
              status: { stringValue: 'pending', kind: 'stringValue' },
              isScratch: { boolValue: false, kind: 'boolValue' },
              cost: { numberValue: 0, kind: 'numberValue' },
              branch: { nullValue: 0, kind: 'nullValue' },
            },
          },
        },
        request: {
          type: 'data:create_thread',
          payload: {
            id: 't1',
            projectId: 'p1',
            userId: 'user-1',
            title: 'A thread',
            mode: 'local',
            status: 'pending',
            isScratch: false,
            cost: 0,
            branch: null,
          },
        },
      },
      {
        body: { payload: { id: 't1', title: 'Scratch', mode: 'local', isScratch: true } },
        value: { thread: { id: 't1', title: 'Scratch', mode: 'local', isScratch: true } },
        received: {
          thread: {
            fields: {
              id: { stringValue: 't1', kind: 'stringValue' },
              title: { stringValue: 'Scratch', kind: 'stringValue' },
              mode: { stringValue: 'local', kind: 'stringValue' },
              isScratch: { boolValue: true, kind: 'boolValue' },
            },
          },
        },
        request: {
          type: 'data:create_thread',
          payload: { id: 't1', title: 'Scratch', mode: 'local', isScratch: true, userId: 'user-1' },
        },
      },
    ],
  },
  'data:update_thread': {
    kind: 'updateThread',
    cases: [
      {
        body: {
          payload: { threadId: 't1', updates: { status: 'completed', cost: 0.5, sessionId: null } },
        },
        value: { threadId: 't1', updates: { status: 'completed', cost: 0.5, sessionId: null } },
        received: {
          threadId: 't1',
          updates: {
            fields: {
              status: { stringValue: 'completed', kind: 'stringValue' },
              cost: { numberValue: 0.5, kind: 'numberValue' },
              sessionId: { nullValue: 0, kind: 'nullValue' },
            },
          },
        },
        request: {
          type: 'data:update_thread',
          threadId: 't1',
          payload: { threadId: 't1', updates: { status: 'completed', cost: 0.5, sessionId: null } },
        },
      },
      {
        body: { payload: { threadId: 't1', updates: {} } },
        value: { threadId: 't1', updates: {} },
        received: { threadId: 't1', updates: {} },
        request: {
          type: 'data:update_thread',
          threadId: 't1',
          payload: { threadId: 't1', updates: {} },
        },
      },
    ],
  },
  'data:delete_thread': {
    kind: 'deleteThread',
    cases: [
      {
        body: { threadId: 't1' },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:delete_thread', threadId: 't1' },
      },
    ],
  },
  'data:mark_and_list_stale_threads': {
    kind: 'markAndListStaleThreads',
    cases: [
      { body: {}, value: {}, received: {}, request: { type: 'data:mark_and_list_stale_threads' } },
      {
        body: { listOnly: true },
        value: { listOnly: true },
        received: { listOnly: true },
        request: { type: 'data:mark_and_list_stale_threads', listOnly: true },
      },
      {
        body: { threadIds: ['t1', 't2'] },
        value: { threadIds: ['t1', 't2'] },
        received: { threadIds: ['t1', 't2'] },
        request: { type: 'data:mark_and_list_stale_threads', threadIds: ['t1', 't2'] },
      },
    ],
  },
  'data:save_thread_event': {
    kind: 'saveThreadEvent',
    cases: [
      {
        body: {
          payload: {
            threadId: 't1',
            eventType: 'git:commit',
            data: { sha: 'abc', files: ['a.ts'], nested: { ok: true } },
          },
        },
        value: {
          threadId: 't1',
          eventType: 'git:commit',
          data: { sha: 'abc', files: ['a.ts'], nested: { ok: true } },
        },
        received: {
          threadId: 't1',
          eventType: 'git:commit',
          data: {
            fields: {
              sha: { stringValue: 'abc', kind: 'stringValue' },
              files: {
                listValue: { values: [{ stringValue: 'a.ts', kind: 'stringValue' }] },
                kind: 'listValue',
              },
              nested: {
                structValue: { fields: { ok: { boolValue: true, kind: 'boolValue' } } },
                kind: 'structValue',
              },
            },
          },
        },
        request: {
          type: 'data:save_thread_event',
          threadId: 't1',
          payload: {
            threadId: 't1',
            eventType: 'git:commit',
            data: { sha: 'abc', files: ['a.ts'], nested: { ok: true } },
          },
        },
      },
    ],
  },
  'data:insert_comment': {
    kind: 'insertComment',
    cases: [
      {
        body: { payload: { threadId: 't1', source: 'agent', content: 'a note' } },
        value: { threadId: 't1', source: 'agent', content: 'a note' },
        received: { threadId: 't1', source: 'agent', content: 'a note' },
        request: {
          type: 'data:insert_comment',
          threadId: 't1',
          payload: { threadId: 't1', source: 'agent', content: 'a note' },
        },
      },
      {
        body: { payload: { threadId: 't1', source: 'agent', content: '' } },
        value: { threadId: 't1', source: 'agent', content: '' },
        received: { threadId: 't1', source: 'agent' },
        request: {
          type: 'data:insert_comment',
          threadId: 't1',
          payload: { threadId: 't1', source: 'agent' },
        },
      },
    ],
  },
  'data:copy_thread_messages': {
    kind: 'copyThreadMessages',
    cases: [
      {
        body: { threadId: 't1', sourceThreadId: 't2', messageId: 'm1', excludeResponse: true },
        value: { threadId: 't1', sourceThreadId: 't2', messageId: 'm1', excludeResponse: true },
        received: { threadId: 't1', sourceThreadId: 't2', messageId: 'm1', excludeResponse: true },
        request: {
          type: 'data:copy_thread_messages',
          threadId: 't1',
          sourceThreadId: 't2',
          messageId: 'm1',
          excludeResponse: true,
        },
      },
    ],
  },
  'data:delete_messages_after': {
    kind: 'deleteMessagesAfter',
    cases: [
      {
        body: { payload: { threadId: 't1', anchorMessageId: 'm1' } },
        value: { threadId: 't1', anchorMessageId: 'm1' },
        received: { threadId: 't1', anchorMessageId: 'm1' },
        request: {
          type: 'data:delete_messages_after',
          threadId: 't1',
          payload: { threadId: 't1', anchorMessageId: 'm1' },
        },
      },
    ],
  },
  'data:insert_message': {
    kind: 'insertMessage',
    cases: [
      {
        body: {
          payload: {
            threadId: 't1',
            role: 'user',
            content: 'hello',
            images: '["img"]',
            model: 'sonnet',
            permissionMode: 'default',
            effort: 'high',
            author: 'me',
            timestamp: '2026-01-02T03:04:05.000Z',
          },
        },
        value: {
          threadId: 't1',
          role: 'user',
          content: 'hello',
          imagesJson: '["img"]',
          model: 'sonnet',
          permissionMode: 'default',
          effort: 'high',
          author: 'me',
          timestamp: '2026-01-02T03:04:05.000Z',
        },
        received: {
          threadId: 't1',
          role: 'user',
          content: 'hello',
          imagesJson: '["img"]',
          _imagesJson: 'imagesJson',
          model: 'sonnet',
          _model: 'model',
          permissionMode: 'default',
          _permissionMode: 'permissionMode',
          effort: 'high',
          _effort: 'effort',
          author: 'me',
          _author: 'author',
          timestamp: '2026-01-02T03:04:05.000Z',
          _timestamp: 'timestamp',
        },
        request: {
          type: 'data:insert_message',
          threadId: 't1',
          payload: {
            threadId: 't1',
            role: 'user',
            content: 'hello',
            images: '["img"]',
            model: 'sonnet',
            permissionMode: 'default',
            effort: 'high',
            author: 'me',
            timestamp: '2026-01-02T03:04:05.000Z',
          },
        },
      },
      {
        body: {
          payload: { threadId: 't1', role: 'assistant', content: '', images: null, model: null },
        },
        value: { threadId: 't1', role: 'assistant', content: '' },
        received: { threadId: 't1', role: 'assistant' },
        request: {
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
        },
      },
    ],
  },
  'data:update_message': {
    kind: 'updateMessage',
    cases: [
      {
        body: { payload: { messageId: 'm1', content: 'edited' } },
        value: { messageId: 'm1', content: 'edited' },
        received: { messageId: 'm1', content: 'edited' },
        request: { type: 'data:update_message', payload: { messageId: 'm1', content: 'edited' } },
      },
      {
        body: { payload: { messageId: 'm1', content: '' } },
        value: { messageId: 'm1', content: '' },
        received: { messageId: 'm1' },
        request: { type: 'data:update_message', payload: { messageId: 'm1' } },
      },
    ],
  },
  'data:insert_tool_call': {
    kind: 'insertToolCall',
    cases: [
      {
        body: {
          payload: {
            messageId: 'm1',
            name: 'Bash',
            input: '{"command":"ls"}',
            author: 'me',
            parentToolCallId: 'tc0',
          },
        },
        value: {
          messageId: 'm1',
          name: 'Bash',
          input: '{"command":"ls"}',
          author: 'me',
          parentToolCallId: 'tc0',
        },
        received: {
          messageId: 'm1',
          name: 'Bash',
          input: '{"command":"ls"}',
          author: 'me',
          _author: 'author',
          parentToolCallId: 'tc0',
          _parentToolCallId: 'parentToolCallId',
        },
        request: {
          type: 'data:insert_tool_call',
          payload: {
            messageId: 'm1',
            name: 'Bash',
            input: '{"command":"ls"}',
            author: 'me',
            _author: 'author',
            parentToolCallId: 'tc0',
            _parentToolCallId: 'parentToolCallId',
          },
        },
      },
      {
        body: { payload: { messageId: 'm1', name: 'Bash', input: '' } },
        value: { messageId: 'm1', name: 'Bash', input: '' },
        received: { messageId: 'm1', name: 'Bash' },
        request: { type: 'data:insert_tool_call', payload: { messageId: 'm1', name: 'Bash' } },
      },
    ],
  },
  'data:get_tool_call': {
    kind: 'getToolCall',
    cases: [
      {
        body: { toolCallId: 'tc1' },
        value: { toolCallId: 'tc1' },
        received: { toolCallId: 'tc1' },
        request: { type: 'data:get_tool_call', toolCallId: 'tc1' },
      },
    ],
  },
  'data:find_tool_call': {
    kind: 'findToolCall',
    cases: [
      {
        body: { payload: { messageId: 'm1', name: 'Bash', input: '{"command":"ls"}' } },
        value: { messageId: 'm1', name: 'Bash', input: '{"command":"ls"}' },
        received: { messageId: 'm1', name: 'Bash', input: '{"command":"ls"}' },
        request: {
          type: 'data:find_tool_call',
          payload: { messageId: 'm1', name: 'Bash', input: '{"command":"ls"}' },
        },
      },
      {
        body: { payload: { messageId: 'm1', name: 'Bash', input: '' } },
        value: { messageId: 'm1', name: 'Bash', input: '' },
        received: { messageId: 'm1', name: 'Bash' },
        request: { type: 'data:find_tool_call', payload: { messageId: 'm1', name: 'Bash' } },
      },
    ],
  },
  'data:update_tool_call_output': {
    kind: 'updateToolCallOutput',
    cases: [
      {
        body: { payload: { toolCallId: 'tc1', output: 'done' } },
        value: { toolCallId: 'tc1', output: 'done' },
        received: { toolCallId: 'tc1', output: 'done' },
        request: {
          type: 'data:update_tool_call_output',
          payload: { toolCallId: 'tc1', output: 'done' },
        },
      },
      {
        body: { payload: { toolCallId: 'tc1', output: '' } },
        value: { toolCallId: 'tc1', output: '' },
        received: { toolCallId: 'tc1' },
        request: { type: 'data:update_tool_call_output', payload: { toolCallId: 'tc1' } },
      },
    ],
  },
  'data:find_last_unanswered_interactive_tool_call': {
    kind: 'findLastUnansweredInteractiveToolCall',
    cases: [
      {
        body: { threadId: 't1' },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:find_last_unanswered_interactive_tool_call', threadId: 't1' },
      },
    ],
  },
  'data:create_pending_permission_request': {
    kind: 'createPendingPermission',
    cases: [
      {
        body: {
          payload: {
            requestId: 'pr1',
            threadId: 't1',
            userId: 'caller-says',
            toolName: 'Bash',
            toolInput: '{"command":"rm"}',
            expiresAt: 1767323045000,
          },
        },
        value: {
          permission: {
            requestId: 'pr1',
            threadId: 't1',
            userId: 'caller-says',
            toolName: 'Bash',
            toolInput: '{"command":"rm"}',
            expiresAt: 1767323045000,
          },
        },
        received: {
          permission: {
            fields: {
              requestId: { stringValue: 'pr1', kind: 'stringValue' },
              threadId: { stringValue: 't1', kind: 'stringValue' },
              userId: { stringValue: 'caller-says', kind: 'stringValue' },
              toolName: { stringValue: 'Bash', kind: 'stringValue' },
              toolInput: { stringValue: '{"command":"rm"}', kind: 'stringValue' },
              expiresAt: { numberValue: 1767323045000, kind: 'numberValue' },
            },
          },
        },
        request: {
          type: 'data:create_pending_permission_request',
          payload: {
            requestId: 'pr1',
            threadId: 't1',
            userId: 'caller-says',
            toolName: 'Bash',
            toolInput: '{"command":"rm"}',
            expiresAt: 1767323045000,
          },
        },
      },
    ],
  },
  'data:resolve_pending_permission_request': {
    kind: 'resolvePendingPermission',
    cases: [
      {
        body: { payload: { requestId: 'pr1', decision: 'allow' } },
        value: { permissionRequestId: 'pr1', decision: 'allow' },
        received: { permissionRequestId: 'pr1', decision: 'allow' },
        request: {
          type: 'data:resolve_pending_permission_request',
          payload: { requestId: 'pr1', decision: 'allow' },
        },
      },
    ],
  },
  'data:expire_pending_permission_request': {
    kind: 'expirePendingPermission',
    cases: [
      {
        body: { payload: { requestId: 'pr1' } },
        value: { permissionRequestId: 'pr1' },
        received: { permissionRequestId: 'pr1' },
        request: { type: 'data:expire_pending_permission_request', payload: { requestId: 'pr1' } },
      },
    ],
  },
  'data:create_permission_rule': {
    kind: 'createPermissionRule',
    cases: [
      {
        body: {
          payload: {
            userId: 'caller-says',
            projectPath: '/repo',
            toolName: 'Bash',
            pattern: 'ls *',
            decision: 'allow',
          },
        },
        value: { projectPath: '/repo', toolName: 'Bash', pattern: 'ls *', decision: 'allow' },
        received: {
          projectPath: '/repo',
          toolName: 'Bash',
          pattern: 'ls *',
          _pattern: 'pattern',
          decision: 'allow',
        },
        request: {
          type: 'data:create_permission_rule',
          payload: {
            projectPath: '/repo',
            toolName: 'Bash',
            pattern: 'ls *',
            _pattern: 'pattern',
            decision: 'allow',
            userId: 'user-1',
          },
        },
      },
      {
        body: {
          payload: {
            userId: 'caller-says',
            projectPath: '/repo',
            toolName: 'Bash',
            pattern: null,
            decision: 'deny',
          },
        },
        value: { projectPath: '/repo', toolName: 'Bash', decision: 'deny' },
        received: { projectPath: '/repo', toolName: 'Bash', decision: 'deny' },
        request: {
          type: 'data:create_permission_rule',
          payload: { projectPath: '/repo', toolName: 'Bash', decision: 'deny', userId: 'user-1' },
        },
      },
    ],
  },
  'data:find_permission_rule': {
    kind: 'findPermissionRule',
    cases: [
      {
        body: {
          payload: {
            userId: 'caller-says',
            projectPath: '/repo',
            toolName: 'Bash',
            toolInput: 'ls -la',
          },
        },
        value: { projectPath: '/repo', toolName: 'Bash', toolInput: 'ls -la' },
        received: {
          projectPath: '/repo',
          toolName: 'Bash',
          toolInput: 'ls -la',
          _toolInput: 'toolInput',
        },
        request: {
          type: 'data:find_permission_rule',
          payload: {
            projectPath: '/repo',
            toolName: 'Bash',
            toolInput: 'ls -la',
            _toolInput: 'toolInput',
            userId: 'user-1',
          },
        },
      },
      {
        body: { payload: { userId: 'caller-says', projectPath: '/repo', toolName: 'Bash' } },
        value: { projectPath: '/repo', toolName: 'Bash' },
        received: { projectPath: '/repo', toolName: 'Bash' },
        request: {
          type: 'data:find_permission_rule',
          payload: { projectPath: '/repo', toolName: 'Bash', userId: 'user-1' },
        },
      },
    ],
  },
  'data:list_permission_rules': {
    kind: 'listPermissionRules',
    cases: [
      {
        body: { payload: { userId: 'caller-says', projectPath: '/repo' } },
        value: { projectPath: '/repo' },
        received: { projectPath: '/repo', _projectPath: 'projectPath' },
        request: {
          type: 'data:list_permission_rules',
          payload: { projectPath: '/repo', _projectPath: 'projectPath', userId: 'user-1' },
        },
      },
      {
        body: { payload: { userId: 'caller-says' } },
        value: {},
        received: {},
        request: { type: 'data:list_permission_rules', payload: { userId: 'user-1' } },
      },
    ],
  },
  'data:get_project': {
    kind: 'getProject',
    cases: [
      {
        body: { projectId: 'p1' },
        value: { projectId: 'p1' },
        received: { projectId: 'p1' },
        request: { type: 'data:get_project', projectId: 'p1' },
      },
    ],
  },
  'data:get_startup_command': {
    kind: 'getStartupCommand',
    cases: [
      {
        body: { cmdId: 'cmd1', projectId: 'p1' },
        value: { commandId: 'cmd1', projectId: 'p1' },
        received: { commandId: 'cmd1', projectId: 'p1' },
        request: { type: 'data:get_startup_command', cmdId: 'cmd1', projectId: 'p1' },
      },
    ],
  },
  'data:get_agent_template': {
    kind: 'getAgentTemplate',
    cases: [
      {
        body: { templateId: 'tpl1' },
        value: { templateId: 'tpl1' },
        received: { templateId: 'tpl1' },
        request: { type: 'data:get_agent_template', templateId: 'tpl1' },
      },
    ],
  },
  'data:list_projects': {
    kind: 'listProjects',
    cases: [
      {
        body: { userId: 'caller-says' },
        value: {},
        received: {},
        request: { type: 'data:list_projects', userId: 'user-1' },
      },
    ],
  },
  'data:list_project_threads': {
    kind: 'listProjectThreads',
    cases: [
      {
        body: { projectId: 'p1' },
        value: { projectId: 'p1' },
        received: { projectId: 'p1' },
        request: { type: 'data:list_project_threads', projectId: 'p1' },
      },
    ],
  },
  'data:resolve_project_path': {
    kind: 'resolveProjectPath',
    cases: [
      {
        body: { projectId: 'p1', userId: 'caller-says' },
        value: { projectId: 'p1' },
        received: { projectId: 'p1' },
        request: { type: 'data:resolve_project_path', projectId: 'p1', userId: 'user-1' },
      },
    ],
  },
  'data:create_project': {
    kind: 'createProject',
    cases: [
      {
        body: { name: 'repo', path: '/home/me/repo', userId: 'caller-says', orgId: 'org1' },
        value: { name: 'repo', path: '/home/me/repo', organizationId: 'org1' },
        received: {
          name: 'repo',
          path: '/home/me/repo',
          organizationId: 'org1',
          _organizationId: 'organizationId',
        },
        request: {
          type: 'data:create_project',
          name: 'repo',
          path: '/home/me/repo',
          userId: 'user-1',
          orgId: 'org1',
        },
      },
      {
        body: { name: 'repo', path: '/home/me/repo', userId: 'caller-says', orgId: null },
        value: { name: 'repo', path: '/home/me/repo', organizationId: null },
        received: { name: 'repo', path: '/home/me/repo' },
        request: {
          type: 'data:create_project',
          name: 'repo',
          path: '/home/me/repo',
          userId: 'user-1',
          orgId: null,
        },
      },
    ],
  },
  'data:resolve_agent_execution_profile': {
    kind: 'resolveAgentExecutionProfile',
    cases: [
      {
        body: { projectId: 'p1', userId: 'caller-says' },
        value: { projectId: 'p1' },
        received: { projectId: 'p1' },
        request: {
          type: 'data:resolve_agent_execution_profile',
          projectId: 'p1',
          userId: 'user-1',
        },
      },
    ],
  },
  'data:enqueue_message': {
    kind: 'enqueueMessage',
    cases: [
      {
        body: {
          threadId: 't1',
          payload: { content: 'next', provider: 'claude', model: 'sonnet', images: null },
        },
        value: {
          threadId: 't1',
          message: { content: 'next', provider: 'claude', model: 'sonnet', images: null },
        },
        received: {
          threadId: 't1',
          message: {
            fields: {
              content: { stringValue: 'next', kind: 'stringValue' },
              provider: { stringValue: 'claude', kind: 'stringValue' },
              model: { stringValue: 'sonnet', kind: 'stringValue' },
              images: { nullValue: 0, kind: 'nullValue' },
            },
          },
        },
        request: {
          type: 'data:enqueue_message',
          threadId: 't1',
          payload: { content: 'next', provider: 'claude', model: 'sonnet', images: null },
        },
      },
    ],
  },
  'data:dequeue_message': {
    kind: 'dequeueMessage',
    cases: [
      {
        body: { threadId: 't1' },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:dequeue_message', threadId: 't1' },
      },
    ],
  },
  'data:peek_message': {
    kind: 'peekMessage',
    cases: [
      {
        body: { threadId: 't1' },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:peek_message', threadId: 't1' },
      },
    ],
  },
  'data:queue_count': {
    kind: 'queueCount',
    cases: [
      {
        body: { threadId: 't1' },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:queue_count', threadId: 't1' },
      },
    ],
  },
  'data:list_queue': {
    kind: 'listQueue',
    cases: [
      {
        body: { threadId: 't1' },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:list_queue', threadId: 't1' },
      },
    ],
  },
  'data:cancel_queued_message': {
    kind: 'cancelQueuedMessage',
    cases: [
      {
        body: { messageId: 'q1' },
        value: { messageId: 'q1' },
        received: { messageId: 'q1' },
        request: { type: 'data:cancel_queued_message', messageId: 'q1' },
      },
    ],
  },
  'data:update_queued_message': {
    kind: 'updateQueuedMessage',
    cases: [
      {
        body: { messageId: 'q1', content: 'changed' },
        value: { messageId: 'q1', content: 'changed' },
        received: { messageId: 'q1', content: 'changed' },
        request: { type: 'data:update_queued_message', messageId: 'q1', content: 'changed' },
      },
      {
        body: { messageId: 'q1', content: '' },
        value: { messageId: 'q1', content: '' },
        received: { messageId: 'q1' },
        request: { type: 'data:update_queued_message', messageId: 'q1', content: undefined },
      },
    ],
  },
  'data:get_profile': {
    kind: 'getProfile',
    cases: [
      {
        body: { userId: 'caller-says' },
        value: {},
        received: {},
        request: { type: 'data:get_profile', userId: 'user-1' },
      },
    ],
  },
  'data:get_provider_key': {
    kind: 'getProviderKey',
    cases: [
      {
        body: { userId: 'caller-says', provider: 'anthropic' },
        value: { provider: 'anthropic' },
        received: { provider: 'anthropic' },
        request: { type: 'data:get_provider_key', userId: 'user-1', provider: 'anthropic' },
      },
    ],
  },
  'data:get_github_token': {
    kind: 'getGithubToken',
    cases: [
      {
        body: { userId: 'caller-says', projectId: 'p1' },
        value: { projectId: 'p1' },
        received: { projectId: 'p1' },
        request: { type: 'data:get_github_token', userId: 'user-1', projectId: 'p1' },
      },
      {
        body: { userId: 'caller-says', projectId: undefined },
        value: { projectId: '' },
        received: {},
        request: { type: 'data:get_github_token', userId: 'user-1', projectId: undefined },
      },
    ],
  },
  'data:get_github_app_token': {
    kind: 'getGithubAppToken',
    cases: [
      {
        body: { threadId: 't1' },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:get_github_app_token', threadId: 't1' },
      },
    ],
  },
  'data:get_project_secrets': {
    kind: 'getProjectSecrets',
    cases: [
      {
        body: { threadId: 't1' },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:get_project_secrets', threadId: 't1' },
      },
    ],
  },
  'data:get_minimax_api_key': {
    kind: 'getMinimaxApiKey',
    cases: [
      {
        body: { userId: 'caller-says' },
        value: {},
        received: {},
        request: { type: 'data:get_minimax_api_key', userId: 'user-1' },
      },
    ],
  },
  'data:update_profile': {
    kind: 'updateProfile',
    cases: [
      {
        body: { userId: 'caller-says', payload: { gitName: 'Ada', gitEmail: 'ada@x.io' } },
        value: { updates: { gitName: 'Ada', gitEmail: 'ada@x.io' } },
        received: {
          updates: {
            fields: {
              gitName: { stringValue: 'Ada', kind: 'stringValue' },
              gitEmail: { stringValue: 'ada@x.io', kind: 'stringValue' },
            },
          },
        },
        request: {
          type: 'data:update_profile',
          userId: 'user-1',
          payload: { gitName: 'Ada', gitEmail: 'ada@x.io' },
        },
      },
    ],
  },
  'data:get_builtin_providers': {
    kind: 'getBuiltinProviders',
    cases: [{ body: {}, value: {}, received: {}, request: { type: 'data:get_builtin_providers' } }],
  },
  'data:set_builtin_providers': {
    kind: 'setBuiltinProviders',
    cases: [
      {
        body: { active: ['claude', 'codex'] },
        value: { active: ['claude', 'codex'] },
        received: { active: ['claude', 'codex'] },
        request: { type: 'data:set_builtin_providers', active: ['claude', 'codex'] },
      },
      {
        body: { active: [] },
        value: { active: [] },
        received: {},
        request: { type: 'data:set_builtin_providers', active: [] },
      },
    ],
  },
  'data:watcher_insert': {
    kind: 'watcherInsert',
    cases: [
      {
        body: {
          payload: {
            threadId: 't1',
            row: {
              id: 'w1',
              threadId: 't1',
              userId: 'caller-says',
              key: 'pr',
              nextWakeAt: 1767323045000,
            },
          },
        },
        value: {
          threadId: 't1',
          watcher: {
            id: 'w1',
            threadId: 't1',
            userId: 'caller-says',
            key: 'pr',
            nextWakeAt: 1767323045000,
          },
        },
        received: {
          threadId: 't1',
          watcher: {
            fields: {
              id: { stringValue: 'w1', kind: 'stringValue' },
              threadId: { stringValue: 't1', kind: 'stringValue' },
              userId: { stringValue: 'caller-says', kind: 'stringValue' },
              key: { stringValue: 'pr', kind: 'stringValue' },
              nextWakeAt: { numberValue: 1767323045000, kind: 'numberValue' },
            },
          },
        },
        request: {
          type: 'data:watcher_insert',
          payload: {
            threadId: 't1',
            row: {
              id: 'w1',
              threadId: 't1',
              userId: 'caller-says',
              key: 'pr',
              nextWakeAt: 1767323045000,
            },
          },
        },
      },
    ],
  },
  'data:watcher_get': {
    kind: 'watcherGet',
    cases: [
      {
        body: { payload: { id: 'w1' } },
        value: { watcherId: 'w1' },
        received: { watcherId: 'w1' },
        request: { type: 'data:watcher_get', payload: { id: 'w1' } },
      },
    ],
  },
  'data:watcher_get_live_by_thread_key': {
    kind: 'watcherGetLiveByThreadKey',
    cases: [
      {
        body: { payload: { threadId: 't1', key: 'pr' } },
        value: { threadId: 't1', key: 'pr' },
        received: { threadId: 't1', key: 'pr' },
        request: {
          type: 'data:watcher_get_live_by_thread_key',
          payload: { threadId: 't1', key: 'pr' },
        },
      },
    ],
  },
  'data:watcher_list_pending': {
    kind: 'watcherListPending',
    cases: [
      {
        body: { payload: {} },
        value: {},
        received: {},
        request: { type: 'data:watcher_list_pending', payload: {} },
      },
    ],
  },
  'data:watcher_list_due': {
    kind: 'watcherListDue',
    cases: [
      {
        body: { payload: { now: 1767323045000 } },
        value: { nowMs: '1767323045000' },
        received: { nowMs: '1767323045000' },
        request: { type: 'data:watcher_list_due', payload: { now: 1767323045000 } },
      },
    ],
  },
  'data:watcher_list_by_user': {
    kind: 'watcherListByUser',
    cases: [
      {
        body: { payload: { userId: 'caller-says' } },
        value: {},
        received: {},
        request: { type: 'data:watcher_list_by_user', payload: { userId: 'user-1' } },
      },
    ],
  },
  'data:watcher_update': {
    kind: 'watcherUpdate',
    cases: [
      {
        body: {
          payload: {
            id: 'w1',
            patch: { status: 'fired', wakeCount: 2 },
            expectedNextWakeAt: 300000,
          },
        },
        value: {
          watcherId: 'w1',
          patch: { status: 'fired', wakeCount: 2 },
          expectedNextWakeAtMs: '300000',
        },
        received: {
          watcherId: 'w1',
          patch: {
            fields: {
              status: { stringValue: 'fired', kind: 'stringValue' },
              wakeCount: { numberValue: 2, kind: 'numberValue' },
            },
          },
          expectedNextWakeAtMs: '300000',
          _expectedNextWakeAtMs: 'expectedNextWakeAtMs',
        },
        request: {
          type: 'data:watcher_update',
          payload: {
            id: 'w1',
            patch: { status: 'fired', wakeCount: 2 },
            expectedNextWakeAt: 300000,
          },
        },
      },
      {
        body: { payload: { id: 'w1', patch: { status: 'cancelled' } } },
        value: { watcherId: 'w1', patch: { status: 'cancelled' } },
        received: {
          watcherId: 'w1',
          patch: { fields: { status: { stringValue: 'cancelled', kind: 'stringValue' } } },
        },
        request: {
          type: 'data:watcher_update',
          payload: { id: 'w1', patch: { status: 'cancelled' }, expectedNextWakeAt: undefined },
        },
      },
    ],
  },
  'data:watcher_delete_by_thread': {
    kind: 'watcherDeleteByThread',
    cases: [
      {
        body: { payload: { threadId: 't1' } },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:watcher_delete_by_thread', payload: { threadId: 't1' } },
      },
    ],
  },
  'data:job_insert': {
    kind: 'jobInsert',
    cases: [
      {
        body: {
          payload: {
            threadId: 't1',
            row: {
              id: 'j1',
              threadId: 't1',
              userId: 'caller-says',
              command: 'bun test',
              cwd: null,
              pid: 42,
              logPath: '/jobs/j1/log',
              exitPath: '/jobs/j1/exit',
              kind: 'service',
              status: 'running',
              exitCode: null,
              startedAt: '2026-12-01T00:00:00.000Z',
              updatedAt: '2026-12-01T00:00:00.000Z',
            },
          },
        },
        value: {
          threadId: 't1',
          job: {
            id: 'j1',
            threadId: 't1',
            userId: 'caller-says',
            command: 'bun test',
            cwd: null,
            pid: 42,
            logPath: '/jobs/j1/log',
            exitPath: '/jobs/j1/exit',
            kind: 'service',
            status: 'running',
            exitCode: null,
            startedAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z',
          },
        },
        received: {
          threadId: 't1',
          job: {
            fields: {
              id: { stringValue: 'j1', kind: 'stringValue' },
              threadId: { stringValue: 't1', kind: 'stringValue' },
              userId: { stringValue: 'caller-says', kind: 'stringValue' },
              command: { stringValue: 'bun test', kind: 'stringValue' },
              cwd: { nullValue: 0, kind: 'nullValue' },
              pid: { numberValue: 42, kind: 'numberValue' },
              logPath: { stringValue: '/jobs/j1/log', kind: 'stringValue' },
              exitPath: { stringValue: '/jobs/j1/exit', kind: 'stringValue' },
              kind: { stringValue: 'service', kind: 'stringValue' },
              status: { stringValue: 'running', kind: 'stringValue' },
              exitCode: { nullValue: 0, kind: 'nullValue' },
              startedAt: { stringValue: '2026-12-01T00:00:00.000Z', kind: 'stringValue' },
              updatedAt: { stringValue: '2026-12-01T00:00:00.000Z', kind: 'stringValue' },
            },
          },
        },
        request: {
          type: 'data:job_insert',
          payload: {
            threadId: 't1',
            row: {
              id: 'j1',
              threadId: 't1',
              userId: 'caller-says',
              command: 'bun test',
              cwd: null,
              pid: 42,
              logPath: '/jobs/j1/log',
              exitPath: '/jobs/j1/exit',
              kind: 'service',
              status: 'running',
              exitCode: null,
              startedAt: '2026-12-01T00:00:00.000Z',
              updatedAt: '2026-12-01T00:00:00.000Z',
            },
          },
        },
      },
    ],
  },
  'data:job_get': {
    kind: 'jobGet',
    cases: [
      {
        body: { payload: { id: 'j1' } },
        value: { jobId: 'j1' },
        received: { jobId: 'j1' },
        request: { type: 'data:job_get', payload: { id: 'j1' } },
      },
    ],
  },
  'data:job_list_running': {
    kind: 'jobListRunning',
    cases: [
      {
        body: { payload: {} },
        value: {},
        received: {},
        request: { type: 'data:job_list_running', payload: {} },
      },
    ],
  },
  'data:job_list_by_user': {
    kind: 'jobListByUser',
    cases: [
      {
        body: { payload: { userId: 'caller-says' } },
        value: {},
        received: {},
        request: { type: 'data:job_list_by_user', payload: { userId: 'user-1' } },
      },
    ],
  },
  'data:job_update': {
    kind: 'jobUpdate',
    cases: [
      {
        body: { payload: { id: 'j1', patch: { status: 'exited', exitCode: 0 } } },
        value: { jobId: 'j1', patch: { status: 'exited', exitCode: 0 } },
        received: {
          jobId: 'j1',
          patch: {
            fields: {
              status: { stringValue: 'exited', kind: 'stringValue' },
              exitCode: { numberValue: 0, kind: 'numberValue' },
            },
          },
        },
        request: {
          type: 'data:job_update',
          payload: { id: 'j1', patch: { status: 'exited', exitCode: 0 } },
        },
      },
    ],
  },
  'data:job_delete_by_thread': {
    kind: 'jobDeleteByThread',
    cases: [
      {
        body: { payload: { threadId: 't1' } },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:job_delete_by_thread', payload: { threadId: 't1' } },
      },
    ],
  },
  'data:activity_start': {
    kind: 'activityStart',
    cases: [
      {
        body: {
          id: 'a1',
          kind: 'clone',
          projectId: undefined,
          threadId: undefined,
          title: 'Clone repo',
          input: { url: 'https://example.com/r.git' },
          origin: 'user',
        },
        value: {
          activity: {
            id: 'a1',
            kind: 'clone',
            title: 'Clone repo',
            input: { url: 'https://example.com/r.git' },
            origin: 'user',
          },
        },
        received: {
          activity: {
            fields: {
              id: { stringValue: 'a1', kind: 'stringValue' },
              kind: { stringValue: 'clone', kind: 'stringValue' },
              title: { stringValue: 'Clone repo', kind: 'stringValue' },
              input: {
                structValue: {
                  fields: {
                    url: { stringValue: 'https://example.com/r.git', kind: 'stringValue' },
                  },
                },
                kind: 'structValue',
              },
              origin: { stringValue: 'user', kind: 'stringValue' },
            },
          },
        },
        request: {
          type: 'data:activity_start',
          payload: {
            id: 'a1',
            kind: 'clone',
            title: 'Clone repo',
            input: { url: 'https://example.com/r.git' },
            origin: 'user',
          },
        },
      },
      {
        body: {
          id: 'a2',
          kind: 'worktree-setup',
          projectId: 'p1',
          threadId: 't1',
          title: 'Set up worktree',
          input: {},
          origin: 'agent',
          status: 'succeeded',
        },
        value: {
          activity: {
            id: 'a2',
            kind: 'worktree-setup',
            projectId: 'p1',
            threadId: 't1',
            title: 'Set up worktree',
            input: {},
            origin: 'agent',
            status: 'succeeded',
          },
        },
        received: {
          activity: {
            fields: {
              id: { stringValue: 'a2', kind: 'stringValue' },
              kind: { stringValue: 'worktree-setup', kind: 'stringValue' },
              projectId: { stringValue: 'p1', kind: 'stringValue' },
              threadId: { stringValue: 't1', kind: 'stringValue' },
              title: { stringValue: 'Set up worktree', kind: 'stringValue' },
              input: { structValue: {}, kind: 'structValue' },
              origin: { stringValue: 'agent', kind: 'stringValue' },
              status: { stringValue: 'succeeded', kind: 'stringValue' },
            },
          },
        },
        request: {
          type: 'data:activity_start',
          payload: {
            id: 'a2',
            kind: 'worktree-setup',
            projectId: 'p1',
            threadId: 't1',
            title: 'Set up worktree',
            input: {},
            origin: 'agent',
            status: 'succeeded',
          },
        },
      },
    ],
  },
  'data:activity_update': {
    kind: 'activityUpdate',
    cases: [
      {
        body: { id: 'a1', patch: { status: 'succeeded', step: 'done' } },
        value: { activityId: 'a1', patch: { status: 'succeeded', step: 'done' } },
        received: {
          activityId: 'a1',
          patch: {
            fields: {
              status: { stringValue: 'succeeded', kind: 'stringValue' },
              step: { stringValue: 'done', kind: 'stringValue' },
            },
          },
        },
        request: {
          type: 'data:activity_update',
          payload: { id: 'a1', patch: { status: 'succeeded', step: 'done' } },
        },
      },
    ],
  },
  'data:activity_reconcile': {
    kind: 'activityReconcile',
    cases: [
      {
        body: { liveIds: ['a1', 'a2'] },
        value: { liveActivityIds: ['a1', 'a2'] },
        received: { liveActivityIds: ['a1', 'a2'] },
        request: { type: 'data:activity_reconcile', payload: { liveIds: ['a1', 'a2'] } },
      },
      {
        body: { liveIds: [] },
        value: { liveActivityIds: [] },
        received: {},
        request: { type: 'data:activity_reconcile', payload: { liveIds: [] } },
      },
    ],
  },
  'data:factory_list_runs': {
    kind: 'factoryListRuns',
    cases: [
      {
        body: { threadId: 't1' },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:factory_list_runs', threadId: 't1' },
      },
    ],
  },
  'data:factory_control_run': {
    kind: 'factoryControlRun',
    cases: [
      {
        body: { runId: 'run1', action: 'retry', threadId: 't1' },
        value: { threadId: 't1', runId: 'run1', action: 'retry' },
        received: { threadId: 't1', runId: 'run1', action: 'retry' },
        request: {
          type: 'data:factory_control_run',
          threadId: 't1',
          runId: 'run1',
          action: 'retry',
        },
      },
      {
        body: { runId: 'run1', action: 'hold', reason: 'blocked upstream', threadId: 't1' },
        value: { threadId: 't1', runId: 'run1', action: 'hold', reason: 'blocked upstream' },
        received: { threadId: 't1', runId: 'run1', action: 'hold', reason: 'blocked upstream' },
        request: {
          type: 'data:factory_control_run',
          threadId: 't1',
          runId: 'run1',
          action: 'hold',
          reason: 'blocked upstream',
        },
      },
    ],
  },
  'data:factory_request_approval': {
    kind: 'factoryRequestApproval',
    cases: [
      {
        body: { runId: 'run1', threadId: 't1' },
        value: { threadId: 't1', runId: 'run1' },
        received: { threadId: 't1', runId: 'run1' },
        request: { type: 'data:factory_request_approval', threadId: 't1', runId: 'run1' },
      },
    ],
  },
  'data:factory_get_run': {
    kind: 'factoryGetRun',
    cases: [
      {
        body: { runId: 'run1', threadId: 't1' },
        value: { threadId: 't1', runId: 'run1' },
        received: { threadId: 't1', runId: 'run1' },
        request: { type: 'data:factory_get_run', threadId: 't1', runId: 'run1' },
      },
    ],
  },
  'data:factory_status': {
    kind: 'factoryStatus',
    cases: [
      {
        body: { threadId: 't1' },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:factory_status', threadId: 't1' },
      },
    ],
  },
  'data:factory_submit_issues': {
    kind: 'factorySubmitIssues',
    cases: [
      {
        body: { issueNumbers: [12, 15], threadId: 't1' },
        value: { threadId: 't1', issueNumbers: [12, 15] },
        received: { threadId: 't1', issueNumbers: [12, 15] },
        request: { type: 'data:factory_submit_issues', threadId: 't1', issueNumbers: [12, 15] },
      },
      {
        body: { issueNumbers: [7], flowName: 'issue-to-pr', threadId: 't1' },
        value: { threadId: 't1', issueNumbers: [7], flowName: 'issue-to-pr' },
        received: { threadId: 't1', issueNumbers: [7], flowName: 'issue-to-pr' },
        request: {
          type: 'data:factory_submit_issues',
          threadId: 't1',
          issueNumbers: [7],
          flowName: 'issue-to-pr',
        },
      },
    ],
  },
  'data:issue_list': {
    kind: 'issueList',
    cases: [
      {
        body: { state: '', labels: [], cursor: '', limit: 0, threadId: 't1' },
        value: { threadId: 't1', labels: [] },
        received: { threadId: 't1' },
        request: {
          type: 'data:issue_list',
          threadId: 't1',
          state: '',
          labels: [],
          cursor: '',
          limit: 0,
        },
      },
      {
        body: { state: 'closed', labels: ['bug'], cursor: '2', limit: 20, threadId: 't1' },
        value: { threadId: 't1', labels: ['bug'], state: 'closed', cursor: '2', limit: 20 },
        received: { threadId: 't1', labels: ['bug'], state: 'closed', cursor: '2', limit: 20 },
        request: {
          type: 'data:issue_list',
          threadId: 't1',
          state: 'closed',
          labels: ['bug'],
          cursor: '2',
          limit: 20,
        },
      },
    ],
  },
  'data:issue_read': {
    kind: 'issueRead',
    cases: [
      {
        body: { issueNumber: 12, threadId: 't1' },
        value: { threadId: 't1', issueNumber: 12 },
        received: { threadId: 't1', issueNumber: 12 },
        request: { type: 'data:issue_read', threadId: 't1', issueNumber: 12 },
      },
    ],
  },
  'data:issue_create': {
    kind: 'issueCreate',
    cases: [
      {
        body: { title: 'Flaky', body: 'Fails 1 in 5', labels: ['bug'], threadId: 't1' },
        value: { threadId: 't1', title: 'Flaky', body: 'Fails 1 in 5', labels: ['bug'] },
        received: { threadId: 't1', title: 'Flaky', body: 'Fails 1 in 5', labels: ['bug'] },
        request: {
          type: 'data:issue_create',
          threadId: 't1',
          title: 'Flaky',
          body: 'Fails 1 in 5',
          labels: ['bug'],
        },
      },
      {
        body: { title: 'Flaky', body: 'b', labels: [], findingId: 'f1', threadId: 't1' },
        value: { threadId: 't1', title: 'Flaky', body: 'b', labels: [], findingId: 'f1' },
        received: { threadId: 't1', title: 'Flaky', body: 'b', findingId: 'f1' },
        request: {
          type: 'data:issue_create',
          threadId: 't1',
          title: 'Flaky',
          body: 'b',
          labels: [],
          findingId: 'f1',
        },
      },
    ],
  },
  'data:issue_comment': {
    kind: 'issueComment',
    cases: [
      {
        body: { issueNumber: 12, body: 'Done in #14.', threadId: 't1' },
        value: { threadId: 't1', issueNumber: 12, body: 'Done in #14.' },
        received: { threadId: 't1', issueNumber: 12, body: 'Done in #14.' },
        request: {
          type: 'data:issue_comment',
          threadId: 't1',
          issueNumber: 12,
          body: 'Done in #14.',
        },
      },
    ],
  },
  'data:issue_update': {
    kind: 'issueUpdate',
    cases: [
      {
        body: { issueNumber: 12, changes: { reopen: true }, threadId: 't1' },
        value: { threadId: 't1', issueNumber: 12, changes: { reopen: true } },
        received: {
          threadId: 't1',
          issueNumber: 12,
          changes: { fields: { reopen: { boolValue: true, kind: 'boolValue' } } },
        },
        request: {
          type: 'data:issue_update',
          threadId: 't1',
          issueNumber: 12,
          changes: { reopen: true },
        },
      },
    ],
  },
  'data:factory_report_finding': {
    kind: 'factoryReportFinding',
    cases: [
      {
        body: {
          kind: 'flaky-test',
          title: 'Flaky login e2e',
          detail: 'Fails 1 in 5',
          paths: ['e2e/login.spec.ts'],
          threadId: 't1',
        },
        value: {
          threadId: 't1',
          kind: 'flaky-test',
          title: 'Flaky login e2e',
          paths: ['e2e/login.spec.ts'],
          detail: 'Fails 1 in 5',
        },
        received: {
          threadId: 't1',
          kind: 'flaky-test',
          title: 'Flaky login e2e',
          paths: ['e2e/login.spec.ts'],
          detail: 'Fails 1 in 5',
        },
        request: {
          type: 'data:factory_report_finding',
          threadId: 't1',
          kind: 'flaky-test',
          title: 'Flaky login e2e',
          detail: 'Fails 1 in 5',
          paths: ['e2e/login.spec.ts'],
        },
      },
    ],
  },
  'data:factory_dismiss_finding': {
    kind: 'factoryDismissFinding',
    cases: [
      {
        body: { findingId: 'f1', reason: 'Tracked in #40', threadId: 't1' },
        value: { threadId: 't1', findingId: 'f1', reason: 'Tracked in #40' },
        received: { threadId: 't1', findingId: 'f1', reason: 'Tracked in #40' },
        request: {
          type: 'data:factory_dismiss_finding',
          threadId: 't1',
          findingId: 'f1',
          reason: 'Tracked in #40',
        },
      },
    ],
  },
  'data:factory_subscribe': {
    kind: 'factorySubscribe',
    cases: [
      {
        body: { runIds: [], hours: 0, wakes: 0, threadId: 't1' },
        value: { threadId: 't1', runIds: [] },
        received: { threadId: 't1' },
        request: { type: 'data:factory_subscribe', threadId: 't1', runIds: [], hours: 0, wakes: 0 },
      },
      {
        body: { runIds: ['run-1'], hours: 12, wakes: 20, threadId: 't1' },
        value: { threadId: 't1', runIds: ['run-1'], hours: 12, wakes: 20 },
        received: { threadId: 't1', runIds: ['run-1'], hours: 12, wakes: 20 },
        request: {
          type: 'data:factory_subscribe',
          threadId: 't1',
          runIds: ['run-1'],
          hours: 12,
          wakes: 20,
        },
      },
    ],
  },
  'data:factory_unsubscribe': {
    kind: 'factoryUnsubscribe',
    cases: [
      {
        body: { threadId: 't1' },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:factory_unsubscribe', threadId: 't1' },
      },
    ],
  },
  'data:automation_list': {
    kind: 'automationList',
    cases: [
      {
        body: { threadId: 't1' },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:automation_list', threadId: 't1' },
      },
    ],
  },
  'data:automation_create': {
    kind: 'automationCreate',
    cases: [
      {
        body: {
          name: 'Daily',
          prompt: 'run daily',
          schedule: '0 9 * * *',
          model: 'sonnet',
          permissionMode: 'autoEdit',
          threadId: 't1',
        },
        value: {
          threadId: 't1',
          name: 'Daily',
          prompt: 'run daily',
          schedule: '0 9 * * *',
          model: 'sonnet',
          permissionMode: 'autoEdit',
        },
        received: {
          threadId: 't1',
          name: 'Daily',
          prompt: 'run daily',
          schedule: '0 9 * * *',
          model: 'sonnet',
          _model: 'model',
          permissionMode: 'autoEdit',
          _permissionMode: 'permissionMode',
        },
        request: {
          type: 'data:automation_create',
          threadId: 't1',
          name: 'Daily',
          prompt: 'run daily',
          schedule: '0 9 * * *',
          model: 'sonnet',
          permissionMode: 'autoEdit',
        },
      },
      {
        body: { name: 'Daily', prompt: 'run daily', schedule: '0 9 * * *', threadId: 't1' },
        value: { threadId: 't1', name: 'Daily', prompt: 'run daily', schedule: '0 9 * * *' },
        received: { threadId: 't1', name: 'Daily', prompt: 'run daily', schedule: '0 9 * * *' },
        request: {
          type: 'data:automation_create',
          threadId: 't1',
          name: 'Daily',
          prompt: 'run daily',
          schedule: '0 9 * * *',
        },
      },
    ],
  },
  'data:automation_update': {
    kind: 'automationUpdate',
    cases: [
      {
        body: { automationId: 'auto1', patch: { enabled: false, name: 'New' }, threadId: 't1' },
        value: { threadId: 't1', automationId: 'auto1', patch: { enabled: false, name: 'New' } },
        received: {
          threadId: 't1',
          automationId: 'auto1',
          patch: {
            fields: {
              enabled: { boolValue: false, kind: 'boolValue' },
              name: { stringValue: 'New', kind: 'stringValue' },
            },
          },
        },
        request: {
          type: 'data:automation_update',
          threadId: 't1',
          automationId: 'auto1',
          patch: { enabled: false, name: 'New' },
        },
      },
    ],
  },
  'data:automation_delete': {
    kind: 'automationDelete',
    cases: [
      {
        body: { automationId: 'auto1', threadId: 't1' },
        value: { threadId: 't1', automationId: 'auto1' },
        received: { threadId: 't1', automationId: 'auto1' },
        request: { type: 'data:automation_delete', threadId: 't1', automationId: 'auto1' },
      },
    ],
  },
  'data:automation_trigger': {
    kind: 'automationTrigger',
    cases: [
      {
        body: { automationId: 'auto1', threadId: 't1' },
        value: { threadId: 't1', automationId: 'auto1' },
        received: { threadId: 't1', automationId: 'auto1' },
        request: { type: 'data:automation_trigger', threadId: 't1', automationId: 'auto1' },
      },
    ],
  },
  'data:send_to_thread': {
    kind: 'sendToThread',
    cases: [
      {
        body: { threadId: 't1', target: 't2', content: 'hi', chainDepth: 2 },
        value: { threadId: 't1', target: 't2', content: 'hi', chainDepth: 2 },
        received: { threadId: 't1', target: 't2', content: 'hi', chainDepth: 2 },
        request: {
          type: 'data:send_to_thread',
          threadId: 't1',
          target: 't2',
          content: 'hi',
          chainDepth: 2,
        },
      },
      {
        body: {
          threadId: 't1',
          target: 'https://funny.local/threads/t2',
          content: '',
          chainDepth: 1,
        },
        value: {
          threadId: 't1',
          target: 'https://funny.local/threads/t2',
          content: '',
          chainDepth: 1,
        },
        received: { threadId: 't1', target: 'https://funny.local/threads/t2', chainDepth: 1 },
        request: {
          type: 'data:send_to_thread',
          threadId: 't1',
          target: 'https://funny.local/threads/t2',
          content: undefined,
          chainDepth: 1,
        },
      },
      {
        body: { threadId: 't1', target: 't2', content: 'hi', chainDepth: 1, mode: 'steer' },
        value: { threadId: 't1', target: 't2', content: 'hi', chainDepth: 1, mode: 'steer' },
        received: { threadId: 't1', target: 't2', content: 'hi', chainDepth: 1, mode: 'steer' },
        request: {
          type: 'data:send_to_thread',
          threadId: 't1',
          target: 't2',
          content: 'hi',
          chainDepth: 1,
          mode: 'steer',
        },
      },
    ],
  },
  'data:set_generated_title': {
    kind: 'setGeneratedTitle',
    cases: [
      {
        body: { threadId: 't1', expectedTitle: 'please fix the login', title: 'Fix login' },
        value: { threadId: 't1', expectedTitle: 'please fix the login', title: 'Fix login' },
        received: { threadId: 't1', expectedTitle: 'please fix the login', title: 'Fix login' },
        request: {
          type: 'data:set_generated_title',
          threadId: 't1',
          expectedTitle: 'please fix the login',
          title: 'Fix login',
        },
      },
    ],
  },
  'data:set_thread_stage': {
    kind: 'setThreadStage',
    cases: [
      {
        body: { threadId: 't1', target: 'https://funny.local/threads/t2', stage: 'review' },
        value: { threadId: 't1', target: 'https://funny.local/threads/t2', stage: 'review' },
        received: { threadId: 't1', target: 'https://funny.local/threads/t2', stage: 'review' },
        request: {
          type: 'data:set_thread_stage',
          threadId: 't1',
          target: 'https://funny.local/threads/t2',
          stage: 'review',
        },
      },
    ],
  },
  'data:remove_queued_message': {
    kind: 'removeQueuedMessage',
    cases: [
      {
        body: { threadId: 't1', target: 'https://funny.local/threads/t2', messageId: 'q1' },
        value: { threadId: 't1', target: 'https://funny.local/threads/t2', messageId: 'q1' },
        received: { threadId: 't1', target: 'https://funny.local/threads/t2', messageId: 'q1' },
        request: {
          type: 'data:remove_queued_message',
          threadId: 't1',
          target: 'https://funny.local/threads/t2',
          messageId: 'q1',
        },
      },
    ],
  },
  'data:get_settings': {
    kind: 'getSettings',
    cases: [
      {
        body: { threadId: 't1' },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:get_settings', threadId: 't1' },
      },
    ],
  },
  'data:spawn_thread': {
    kind: 'spawnThread',
    cases: [
      {
        body: {
          threadId: 't1',
          project: 'goliiive',
          title: 'Add endpoint',
          prompt: 'Check the endpoint',
          mode: 'local',
          model: 'sonnet',
        },
        value: {
          threadId: 't1',
          project: 'goliiive',
          title: 'Add endpoint',
          prompt: 'Check the endpoint',
          mode: 'local',
          model: 'sonnet',
        },
        received: {
          threadId: 't1',
          project: 'goliiive',
          title: 'Add endpoint',
          prompt: 'Check the endpoint',
          mode: 'local',
          model: 'sonnet',
        },
        request: {
          type: 'data:spawn_thread',
          threadId: 't1',
          project: 'goliiive',
          title: 'Add endpoint',
          prompt: 'Check the endpoint',
          mode: 'local',
          model: 'sonnet',
        },
      },
    ],
  },
  'data:secret_request_create': {
    kind: 'secretRequestCreate',
    cases: [
      {
        body: { threadId: 't1', name: 'STRIPE_KEY', reason: 'billing tests', delivery: 'file' },
        value: { threadId: 't1', name: 'STRIPE_KEY', reason: 'billing tests', delivery: 'file' },
        received: { threadId: 't1', name: 'STRIPE_KEY', reason: 'billing tests', delivery: 'file' },
        request: {
          type: 'data:secret_request_create',
          threadId: 't1',
          name: 'STRIPE_KEY',
          reason: 'billing tests',
          delivery: 'file',
        },
      },
    ],
  },
  'data:request_secret_deletion': {
    kind: 'requestSecretDeletion',
    cases: [
      {
        body: { threadId: 't1', name: 'STRIPE_KEY', scope: 'user', reason: 'rotated' },
        value: { threadId: 't1', name: 'STRIPE_KEY', scope: 'user', reason: 'rotated' },
        received: { threadId: 't1', name: 'STRIPE_KEY', scope: 'user', reason: 'rotated' },
        request: {
          type: 'data:request_secret_deletion',
          threadId: 't1',
          name: 'STRIPE_KEY',
          scope: 'user',
          reason: 'rotated',
        },
      },
    ],
  },
  'data:secret_files_take': {
    kind: 'secretFilesTake',
    cases: [
      {
        body: { threadId: 't1' },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:secret_files_take', threadId: 't1' },
      },
    ],
  },
  'data:list_mcp_connections': {
    kind: 'listMcpConnections',
    cases: [
      {
        body: { threadId: 't1' },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:list_mcp_connections', threadId: 't1' },
      },
    ],
  },
  'data:get_mcp_token': {
    kind: 'getMcpToken',
    cases: [
      {
        body: { threadId: 't1', connectionId: 'mc1', refusedTokenHash: 'ab12', renewed: true },
        value: { threadId: 't1', connectionId: 'mc1', refusedTokenHash: 'ab12', renewed: true },
        received: {
          threadId: 't1',
          connectionId: 'mc1',
          refusedTokenHash: 'ab12',
          renewed: true,
          _refusedTokenHash: 'refusedTokenHash',
        },
        request: {
          type: 'data:get_mcp_token',
          threadId: 't1',
          connectionId: 'mc1',
          refusedTokenHash: 'ab12',
          renewed: true,
        },
      },
    ],
  },
  'data:settle_mcp_renewal': {
    kind: 'settleMcpRenewal',
    cases: [
      {
        body: {
          threadId: 't1',
          connectionId: 'mc1',
          leaseId: 'l1',
          outcome: 'renewed',
          accessToken: 'at',
          refreshToken: 'rt',
          expiresAt: '2026-12-26T00:00:00.000Z',
        },
        value: {
          threadId: 't1',
          connectionId: 'mc1',
          leaseId: 'l1',
          outcome: 'renewed',
          accessToken: 'at',
          refreshToken: 'rt',
          expiresAt: '2026-12-26T00:00:00.000Z',
        },
        received: {
          threadId: 't1',
          connectionId: 'mc1',
          leaseId: 'l1',
          outcome: 'renewed',
          accessToken: 'at',
          refreshToken: 'rt',
          expiresAt: '2026-12-26T00:00:00.000Z',
          _accessToken: 'accessToken',
          _refreshToken: 'refreshToken',
          _expiresAt: 'expiresAt',
        },
        request: {
          type: 'data:settle_mcp_renewal',
          threadId: 't1',
          connectionId: 'mc1',
          leaseId: 'l1',
          outcome: 'renewed',
          accessToken: 'at',
          refreshToken: 'rt',
          expiresAt: '2026-12-26T00:00:00.000Z',
        },
      },
    ],
  },
  'data:save_mcp_connection': {
    kind: 'saveMcpConnection',
    cases: [
      {
        body: {
          projectId: 'p1',
          serverName: 'linear',
          serverUrl: 'https://mcp.example.com/mcp',
          resource: 'https://mcp.example.com/mcp',
          tokenEndpoint: 'https://mcp.example.com/token',
          clientId: 'c1',
          clientSecret: 'cs',
          scope: 'read',
          accessToken: 'at',
          refreshToken: 'rt',
          expiresAt: '2026-12-26T00:00:00.000Z',
        },
        value: {
          projectId: 'p1',
          serverName: 'linear',
          serverUrl: 'https://mcp.example.com/mcp',
          resource: 'https://mcp.example.com/mcp',
          tokenEndpoint: 'https://mcp.example.com/token',
          clientId: 'c1',
          clientSecret: 'cs',
          scope: 'read',
          accessToken: 'at',
          refreshToken: 'rt',
          expiresAt: '2026-12-26T00:00:00.000Z',
        },
        received: {
          projectId: 'p1',
          serverName: 'linear',
          serverUrl: 'https://mcp.example.com/mcp',
          resource: 'https://mcp.example.com/mcp',
          tokenEndpoint: 'https://mcp.example.com/token',
          clientId: 'c1',
          clientSecret: 'cs',
          scope: 'read',
          accessToken: 'at',
          refreshToken: 'rt',
          expiresAt: '2026-12-26T00:00:00.000Z',
          _clientSecret: 'clientSecret',
          _scope: 'scope',
          _refreshToken: 'refreshToken',
          _expiresAt: 'expiresAt',
        },
        request: {
          type: 'data:save_mcp_connection',
          projectId: 'p1',
          serverName: 'linear',
          serverUrl: 'https://mcp.example.com/mcp',
          resource: 'https://mcp.example.com/mcp',
          tokenEndpoint: 'https://mcp.example.com/token',
          clientId: 'c1',
          clientSecret: 'cs',
          scope: 'read',
          accessToken: 'at',
          refreshToken: 'rt',
          expiresAt: '2026-12-26T00:00:00.000Z',
        },
      },
    ],
  },
  'data:create_form_artifact': {
    kind: 'createFormArtifact',
    cases: [
      {
        body: { threadId: 't1', markdown: '# T\n\n## A\n\n### Q?', linkLabel: 'Luis' },
        value: { threadId: 't1', markdown: '# T\n\n## A\n\n### Q?', linkLabel: 'Luis' },
        received: {
          threadId: 't1',
          markdown: '# T\n\n## A\n\n### Q?',
          linkLabel: 'Luis',
          _linkLabel: 'linkLabel',
        },
        request: {
          type: 'data:create_form_artifact',
          threadId: 't1',
          markdown: '# T\n\n## A\n\n### Q?',
          linkLabel: 'Luis',
        },
      },
    ],
  },
  'data:get_artifact_answers': {
    kind: 'getArtifactAnswers',
    cases: [
      {
        body: { threadId: 't1', artifactId: 'a1' },
        value: { threadId: 't1', artifactId: 'a1' },
        received: { threadId: 't1', artifactId: 'a1' },
        request: { type: 'data:get_artifact_answers', threadId: 't1', artifactId: 'a1' },
      },
    ],
  },
  'data:upsert_code_tour': {
    kind: 'upsertCodeTour',
    cases: [
      {
        body: { threadId: 't1', documentJson: '{"title":"PR Review","summary":"S","steps":[]}' },
        value: { threadId: 't1', documentJson: '{"title":"PR Review","summary":"S","steps":[]}' },
        received: {
          threadId: 't1',
          documentJson: '{"title":"PR Review","summary":"S","steps":[]}',
        },
        request: {
          type: 'data:upsert_code_tour',
          threadId: 't1',
          documentJson: '{"title":"PR Review","summary":"S","steps":[]}',
        },
      },
    ],
  },
  'data:get_code_tour': {
    kind: 'getCodeTour',
    cases: [
      {
        body: { threadId: 't1' },
        value: { threadId: 't1' },
        received: { threadId: 't1' },
        request: { type: 'data:get_code_tour', threadId: 't1' },
      },
    ],
  },
  'data:route_model': {
    kind: 'routeModel',
    cases: [
      {
        body: {
          threadId: 't1',
          prompt: 'fix the typo',
          providers: ['claude', 'codex'],
          unavailableModels: ['opus-5.6'],
          sameTurn: true,
          verdict: VERDICT,
        },
        value: {
          threadId: 't1',
          prompt: 'fix the typo',
          providers: ['claude', 'codex'],
          unavailableModels: ['opus-5.6'],
          sameTurn: true,
          verdict: VERDICT,
        },
        received: {
          threadId: 't1',
          prompt: 'fix the typo',
          providers: ['claude', 'codex'],
          unavailableModels: ['opus-5.6'],
          sameTurn: true,
          verdict: VERDICT,
        },
        request: {
          type: 'data:route_model',
          threadId: 't1',
          prompt: 'fix the typo',
          providers: ['claude', 'codex'],
          unavailableModels: ['opus-5.6'],
          sameTurn: true,
          verdict: VERDICT,
        },
      },
    ],
  },
};
