/**
 * Integration tests for data-handler.ts using the server DB singleton
 * backed by in-memory SQLite (same pattern as createTestApp).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import { eq } from 'drizzle-orm';

import { repos } from '../../db/repos.js';
import { setIO } from '../../services/browser-events.js';
import {
  expirePendingPermissionRequestsForRunner,
  handleDataMessageWithAck,
} from '../../services/data-handler.js';
import { resetDataOwnershipCache } from '../../services/data-ownership.js';
import { resetDataScopeCache } from '../../services/data-scope.js';
import { SqlOperationIdempotencyStore } from '../../services/grpc/operation-idempotency.js';
import { startTurn } from '../../services/model-router/turn-log.js';
import { upsertProfile } from '../../services/profile-service.js';
import { resetRunnerScopeCache } from '../../services/runner-scope.js';
import { lineHasSteerShare, OWN_LINEAGE, threadLineage } from '../../services/thread-lineage.js';
import { createMockIo } from '../helpers/socketio-test-mocks.js';
import {
  seedProject,
  seedThread,
  seedMessage,
  seedToolCall,
  seedProjectMember,
  seedMessageQueue,
  seedRunner,
} from '../helpers/test-db.js';

describe('data-handler handleDataMessageWithAck', () => {
  let db: (typeof import('../../db/index.js'))['db'];
  let schema: typeof import('../../db/schema.js');

  beforeAll(async () => {
    const { initDatabase } = await import('../../db/index.js');
    await initDatabase({ sqlitePath: ':memory:' });
    const { autoMigrate } = await import('../../db/migrate.js');
    await autoMigrate();
    const dbModule = await import('../../db/index.js');
    db = dbModule.db;
    schema = await import('../../db/schema.js');
  });

  beforeEach(() => {
    const tables = [
      'watchers',
      'jobs',
      'pending_permission_requests',
      'tool_calls',
      'messages',
      'message_queue',
      'stage_history',
      'thread_events',
      'thread_shares',
      'threads',
      'agent_templates',
      'project_agent_profile_bindings',
      'agent_execution_profiles',
      'runner_project_assignments',
      'runner_tasks',
      'runner_operation_idempotency',
      'runners',
      'user_profiles',
      'project_members',
      'startup_commands',
      'projects',
    ];
    for (const table of tables) {
      try {
        db.run(`DELETE FROM ${table}`);
      } catch {
        // ignore
      }
    }
    resetRunnerScopeCache();
    resetDataScopeCache();
    resetDataOwnershipCache();
    // The authenticated runner sending every request below (a general runner).
    seedRunner(db, { id: 'runner-1', userId: 'user-1', token: 'token-runner-1' });
    seedProject(db, { id: 'p1', userId: 'user-1', path: '/tmp/repo' });
    seedThread(db, {
      id: 't1',
      projectId: 'p1',
      userId: 'user-1',
      title: 'Thread',
    });
  });

  afterAll(async () => {
    const { closeDatabase } = await import('../../db/index.js');
    await closeDatabase?.();
  });

  test('rejects cross-tenant userId on data:create_thread', async () => {
    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:create_thread',
      payload: { userId: 'user-2', threadId: 't-new', projectId: 'p1' },
    });

    expect(res).toEqual({
      type: 'data:ack',
      success: false,
      error: 'Forbidden',
    });
  });

  test('create_project persists the project and assigns it to the creating runner', async () => {
    // Regression: project-scoped routing (terminal/PTY via findRunnerForProject)
    // needs a runner_project_assignments row. Creating the project must write
    // that row on the same round-trip — relying only on the runner's separate
    // runner:assign_project message orphaned projects whenever it was lost,
    // which surfaced as "No runner available to handle terminal request".
    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:create_project',
      name: 'My New Project',
      path: '/tmp/new-repo',
      userId: 'user-1',
    });

    expect(res.type).toBe('data:create_project_response');
    expect(res.error).toBeUndefined();
    expect(res.project?.id).toBeTruthy();

    const assignment = await db
      .select()
      .from(schema.runnerProjectAssignments)
      .where(eq(schema.runnerProjectAssignments.projectId, res.project.id))
      .get();
    expect(assignment?.runnerId).toBe('runner-1');
    expect(assignment?.localPath).toBe('/tmp/new-repo');
  });

  test('insert_message persists and returns messageId', async () => {
    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:insert_message',
      threadId: 't1',
      payload: {
        threadId: 't1',
        role: 'assistant',
        content: 'Hello from runner',
      },
    });

    expect(res.type).toBe('data:insert_message_response');
    expect(res.messageId).toBeTruthy();

    const row = await db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.id, res.messageId))
      .get();
    expect(row?.content).toBe('Hello from runner');
  });

  test('get_thread returns thread for owner', async () => {
    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_thread',
      threadId: 't1',
    });

    expect(res.type).toBe('data:get_thread_response');
    expect(res.thread?.id).toBe('t1');
    expect(res.thread?.userId).toBe('user-1');
  });

  test('rejects get_thread for another user thread', async () => {
    seedThread(db, {
      id: 't2',
      projectId: 'p1',
      userId: 'user-2',
      title: 'Theirs',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_thread',
      threadId: 't2',
    });

    expect(res).toEqual({
      type: 'data:ack',
      success: false,
      error: 'Forbidden',
    });
  });

  test('get_thread_by_external_request_id returns an owned thread', async () => {
    seedThread(db, {
      id: 't-external',
      projectId: 'p1',
      userId: 'user-1',
      externalRequestId: 'claude:session-1',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_thread_by_external_request_id',
      externalRequestId: 'claude:session-1',
    });

    expect(res.type).toBe('data:get_thread_by_external_request_id_response');
    expect(res.thread?.id).toBe('t-external');
  });

  test('get_thread_by_external_request_id returns null when no thread exists', async () => {
    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_thread_by_external_request_id',
      externalRequestId: 'claude:missing',
    });

    expect(res).toEqual({
      type: 'data:get_thread_by_external_request_id_response',
      thread: null,
    });
  });

  test('rejects get_thread_by_external_request_id for another user thread', async () => {
    seedThread(db, {
      id: 't-external-other',
      projectId: 'p1',
      userId: 'user-2',
      externalRequestId: 'claude:other',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_thread_by_external_request_id',
      externalRequestId: 'claude:other',
    });

    expect(res).toEqual({
      type: 'data:ack',
      success: false,
      error: 'Forbidden',
    });
  });

  test('get_thread_by_session_id returns an owned thread', async () => {
    seedThread(db, {
      id: 't-session',
      projectId: 'p1',
      userId: 'user-1',
      sessionId: 'session-1',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_thread_by_session_id',
      sessionId: 'session-1',
    });

    expect(res.type).toBe('data:get_thread_by_session_id_response');
    expect(res.thread?.id).toBe('t-session');
  });

  test('rejects get_thread_by_session_id for another user thread', async () => {
    seedThread(db, {
      id: 't-session-other',
      projectId: 'p1',
      userId: 'user-2',
      sessionId: 'session-other',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_thread_by_session_id',
      sessionId: 'session-other',
    });

    expect(res).toEqual({
      type: 'data:ack',
      success: false,
      error: 'Forbidden',
    });
  });

  test('enqueue_message returns queued row', async () => {
    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:enqueue_message',
      threadId: 't1',
      payload: { content: 'queued prompt', model: 'sonnet' },
    });

    expect(res.type).toBe('data:enqueue_message_response');
    expect(res.queued?.content).toBe('queued prompt');
    expect(res.queued?.threadId).toBe('t1');
  });

  test('update_message requires message ownership', async () => {
    seedThread(db, {
      id: 't2',
      projectId: 'p1',
      userId: 'user-2',
      title: 'Theirs',
    });
    seedMessage(db, { id: 'm2', threadId: 't2', content: 'secret' });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:update_message',
      threadId: 't2',
      payload: { messageId: 'm2', content: 'hacked' },
    });

    expect(res).toEqual({
      type: 'data:ack',
      success: false,
      error: 'Forbidden',
    });
  });

  test('persistent fire-and-forget mutation returns a replayable acknowledgement', async () => {
    seedMessage(db, { id: 'm1', threadId: 't1', content: 'before' });
    const store = new SqlOperationIdempotencyStore({ retentionMs: 60_000 });
    const input = {
      runnerId: 'runner-1',
      operationKind: 'updateMessage',
      idempotencyKey: 'update-message-1',
      request: { messageId: 'm1', content: 'after' },
    };

    const first = await store.execute(input, () =>
      handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:update_message',
        threadId: 't1',
        payload: input.request,
      }),
    );
    const replay = await store.execute<{ type: string; success: boolean }>(input, async () => {
      throw new Error('replayed mutation must not execute');
    });

    expect(first).toEqual({
      kind: 'executed',
      outcome: { type: 'data:ack', success: true },
    });
    expect(replay).toEqual({
      kind: 'replayed',
      outcome: { type: 'data:ack', success: true },
    });
    const claim = await db
      .select()
      .from(schema.runnerOperationIdempotency)
      .where(eq(schema.runnerOperationIdempotency.idempotencyKey, input.idempotencyKey))
      .get();
    expect(claim?.status).toBe('completed');
  });

  test('get_agent_template returns null for unknown template id', async () => {
    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_agent_template',
      templateId: 'tpl-does-not-exist',
    });

    expect(res.type).toBe('data:get_agent_template_response');
    expect(res.template).toBeNull();
  });

  test('get_agent_template returns custom row from database', async () => {
    const now = new Date().toISOString();
    db.insert(schema.agentTemplates)
      .values({
        id: 'tpl-custom',
        userId: 'user-1',
        name: 'My Agent',
        systemPromptMode: 'prepend',
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_agent_template',
      templateId: 'tpl-custom',
    });

    expect(res.type).toBe('data:get_agent_template_response');
    expect(res.template?.id).toBe('tpl-custom');
    expect(res.template?.name).toBe('My Agent');
  });

  test('get_startup_command returns command scoped to project', async () => {
    const now = new Date().toISOString();
    db.insert(schema.startupCommands)
      .values({
        id: 'cmd-dev',
        projectId: 'p1',
        label: 'Dev',
        command: 'bun dev',
        sortOrder: 0,
        createdAt: now,
      })
      .run();

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_startup_command',
      projectId: 'p1',
      cmdId: 'cmd-dev',
    });

    expect(res.type).toBe('data:get_startup_command_response');
    expect(res.command?.id).toBe('cmd-dev');
    expect(res.command?.projectId).toBe('p1');
  });

  test('get_startup_command does not return command from another project', async () => {
    const now = new Date().toISOString();
    seedProject(db, { id: 'p2', userId: 'user-1', path: '/tmp/repo-2' });
    db.insert(schema.startupCommands)
      .values({
        id: 'cmd-dev',
        projectId: 'p2',
        label: 'Dev',
        command: 'bun dev',
        sortOrder: 0,
        createdAt: now,
      })
      .run();

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_startup_command',
      projectId: 'p1',
      cmdId: 'cmd-dev',
    });

    expect(res.type).toBe('data:get_startup_command_response');
    expect(res.command).toBeNull();
  });

  test('mark_and_list_stale_threads marks running threads interrupted', async () => {
    seedRunner(db, {
      id: 'runner-2',
      userId: 'user-2',
      token: 'token-runner-2',
    });
    seedThread(db, {
      id: 'stale-1',
      projectId: 'p1',
      userId: 'user-1',
      status: 'running',
      runnerId: 'runner-1',
      provider: 'claude',
    });
    seedThread(db, {
      id: 'stale-2',
      projectId: 'p1',
      userId: 'user-1',
      status: 'running',
      runnerId: 'runner-1',
      provider: 'claude',
    });
    seedThread(db, {
      id: 'external-run',
      projectId: 'p1',
      userId: 'user-1',
      status: 'running',
      runnerId: 'runner-1',
      provider: 'external',
    });
    seedThread(db, {
      id: 'other-runner',
      projectId: 'p1',
      userId: 'user-1',
      status: 'running',
      runnerId: 'runner-2',
      provider: 'claude',
    });

    const listed = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:mark_and_list_stale_threads',
      listOnly: true,
    });
    expect(listed.marked).toBe(false);
    expect(listed.threads).toHaveLength(2);

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:mark_and_list_stale_threads',
    });

    expect(res.marked).toBe(true);
    expect(res.type).toBe('data:mark_and_list_stale_threads_response');
    expect(res.threads.map((t: { id: string }) => t.id).sort()).toEqual(['stale-1', 'stale-2']);

    const stale1 = await db
      .select()
      .from(schema.threads)
      .where(eq(schema.threads.id, 'stale-1'))
      .get();
    expect(stale1?.status).toBe('interrupted');
    const external = await db
      .select()
      .from(schema.threads)
      .where(eq(schema.threads.id, 'external-run'))
      .get();
    expect(external?.status).toBe('running');
  });

  test('unknown type is refused (no project-scope rule → fail closed)', async () => {
    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:totally_unknown',
    });

    expect(res).toEqual({ type: 'data:ack', success: false, error: 'Forbidden' });
  });

  test('insert_tool_call persists and returns toolCallId', async () => {
    seedMessage(db, {
      id: 'm1',
      threadId: 't1',
      role: 'assistant',
      content: 'hi',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:insert_tool_call',
      threadId: 't1',
      payload: {
        messageId: 'm1',
        name: 'Read',
        input: JSON.stringify({ path: 'src/a.ts' }),
      },
    });

    expect(res.type).toBe('data:insert_tool_call_response');
    expect(res.toolCallId).toBeTruthy();

    const row = await db
      .select()
      .from(schema.toolCalls)
      .where(eq(schema.toolCalls.id, res.toolCallId))
      .get();
    expect(row?.name).toBe('Read');
  });

  test('insert_tool_call rejects a message owned by another user', async () => {
    seedProject(db, { id: 'p2', userId: 'user-2', path: '/tmp/other' });
    seedThread(db, { id: 't2', projectId: 'p2', userId: 'user-2' });
    seedMessage(db, { id: 'foreign-message', threadId: 't2' });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:insert_tool_call',
      payload: { messageId: 'foreign-message', name: 'Read', input: '{}' },
    });

    expect(res).toEqual({ type: 'data:ack', success: false, error: 'Forbidden' });
    expect(
      await db
        .select()
        .from(schema.toolCalls)
        .where(eq(schema.toolCalls.messageId, 'foreign-message'))
        .get(),
    ).toBeUndefined();
  });

  test('resolve_pending_permission rejects a request belonging to another user', async () => {
    seedProject(db, { id: 'p2', userId: 'user-2', path: '/tmp/other' });
    seedThread(db, { id: 't2', projectId: 'p2', userId: 'user-2' });
    await db.insert(schema.pendingPermissionRequests).values({
      requestId: 'permission-2',
      threadId: 't2',
      runId: 'run-2',
      transport: 'codex-acp',
      toolCallId: 'tool-2',
      toolName: 'Write',
      canAlwaysAllow: 0,
      canDeny: 1,
      status: 'active',
      createdAt: new Date().toISOString(),
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:resolve_pending_permission_request',
      payload: { requestId: 'permission-2', decision: 'allow_once' },
    });

    expect(res).toEqual({ type: 'data:ack', success: false, error: 'Forbidden' });
    expect(
      await db
        .select({ status: schema.pendingPermissionRequests.status })
        .from(schema.pendingPermissionRequests)
        .where(eq(schema.pendingPermissionRequests.requestId, 'permission-2'))
        .get(),
    ).toEqual({ status: 'active' });
  });

  test('get_tool_call returns tool call for owner', async () => {
    seedMessage(db, { id: 'm1', threadId: 't1' });
    seedToolCall(db, { id: 'tc-1', messageId: 'm1', name: 'Write' });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_tool_call',
      toolCallId: 'tc-1',
    });

    expect(res.type).toBe('data:get_tool_call_response');
    expect(res.toolCall?.id).toBe('tc-1');
    expect(res.toolCall?.name).toBe('Write');
  });

  test('find_tool_call returns matching tool call by messageId, name, and input', async () => {
    const input = JSON.stringify({ file: 'src/a.ts' });
    seedMessage(db, { id: 'm1', threadId: 't1' });
    seedToolCall(db, {
      id: 'tc-find',
      messageId: 'm1',
      name: 'Read',
      input,
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:find_tool_call',
      payload: { messageId: 'm1', name: 'Read', input },
    });

    expect(res.type).toBe('data:find_tool_call_response');
    expect(res.toolCall?.id).toBe('tc-find');
  });

  test('find_tool_call returns null when no match', async () => {
    seedMessage(db, { id: 'm1', threadId: 't1' });
    seedToolCall(db, {
      id: 'tc-1',
      messageId: 'm1',
      name: 'Read',
      input: JSON.stringify({ file: 'a.ts' }),
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:find_tool_call',
      payload: { messageId: 'm1', name: 'Write', input: '{}' },
    });

    expect(res.type).toBe('data:find_tool_call_response');
    expect(res.toolCall).toBeNull();
  });

  test('rejects find_tool_call for cross-tenant message', async () => {
    seedThread(db, {
      id: 't2',
      projectId: 'p1',
      userId: 'user-2',
      title: 'Theirs',
    });
    seedMessage(db, { id: 'm2', threadId: 't2' });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:find_tool_call',
      payload: { messageId: 'm2', name: 'Read', input: '{}' },
    });

    expect(res).toEqual({
      type: 'data:ack',
      success: false,
      error: 'Forbidden',
    });
  });

  test('find_last_unanswered_interactive_tool_call returns latest unanswered', async () => {
    seedMessage(db, {
      id: 'm-old',
      threadId: 't1',
      timestamp: '2026-01-01T00:00:00.000Z',
    });
    seedToolCall(db, {
      id: 'tc-old',
      messageId: 'm-old',
      name: 'AskUserQuestion',
      output: null,
    });
    seedMessage(db, {
      id: 'm-new',
      threadId: 't1',
      timestamp: '2026-01-02T00:00:00.000Z',
    });
    seedToolCall(db, {
      id: 'tc-new',
      messageId: 'm-new',
      name: 'ExitPlanMode',
      output: null,
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:find_last_unanswered_interactive_tool_call',
      threadId: 't1',
    });

    expect(res.type).toBe('data:find_last_unanswered_interactive_tool_call_response');
    expect(res.toolCall?.id).toBe('tc-new');
    expect(res.toolCall?.name).toBe('ExitPlanMode');
  });

  test('find_last_unanswered_interactive_tool_call returns null when all answered', async () => {
    seedMessage(db, { id: 'm1', threadId: 't1' });
    seedToolCall(db, {
      id: 'tc-1',
      messageId: 'm1',
      name: 'AskUserQuestion',
      output: 'user picked A',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:find_last_unanswered_interactive_tool_call',
      threadId: 't1',
    });

    expect(res.type).toBe('data:find_last_unanswered_interactive_tool_call_response');
    expect(res.toolCall).toBeNull();
  });

  test('rejects find_last_unanswered_interactive_tool_call for foreign thread', async () => {
    seedThread(db, {
      id: 't2',
      projectId: 'p1',
      userId: 'user-2',
      title: 'Theirs',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:find_last_unanswered_interactive_tool_call',
      threadId: 't2',
    });

    expect(res).toEqual({
      type: 'data:ack',
      success: false,
      error: 'Forbidden',
    });
  });

  test('rejects get_tool_call for cross-tenant tool call', async () => {
    seedThread(db, {
      id: 't2',
      projectId: 'p1',
      userId: 'user-2',
      title: 'Theirs',
    });
    seedMessage(db, { id: 'm2', threadId: 't2' });
    seedToolCall(db, { id: 'tc-2', messageId: 'm2' });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_tool_call',
      toolCallId: 'tc-2',
    });

    expect(res).toEqual({
      type: 'data:ack',
      success: false,
      error: 'Forbidden',
    });
  });

  test('update_tool_call_output persists output for owned tool call', async () => {
    seedMessage(db, { id: 'm1', threadId: 't1' });
    seedToolCall(db, { id: 'tc-1', messageId: 'm1', output: null });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:update_tool_call_output',
      threadId: 't1',
      payload: { toolCallId: 'tc-1', output: 'done' },
    });

    expect(res).toEqual({ type: 'data:ack', success: true });

    const row = await db
      .select()
      .from(schema.toolCalls)
      .where(eq(schema.toolCalls.id, 'tc-1'))
      .get();
    expect(row?.output).toBe('done');
  });

  test('save_thread_event returns a serializable acknowledgement', async () => {
    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:save_thread_event',
      threadId: 't1',
      payload: { threadId: 't1', eventType: 'agent:test', data: { ok: true } },
    });

    expect(res).toEqual({ type: 'data:ack', success: true });
  });

  test('create_thread persists thread for runner user', async () => {
    const now = new Date().toISOString();
    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:create_thread',
      payload: {
        id: 't-new',
        projectId: 'p1',
        userId: 'user-1',
        title: 'From runner',
        mode: 'local',
        provider: 'claude',
        permissionMode: 'autoEdit',
        status: 'pending',
        model: 'sonnet',
        createdAt: now,
        updatedAt: now,
      },
    });

    expect(res).toEqual({ type: 'data:ack', success: true });

    const row = await db.select().from(schema.threads).where(eq(schema.threads.id, 't-new')).get();
    expect(row?.title).toBe('From runner');
    expect(row?.userId).toBe('user-1');
  });

  describe('what a runner says about where a thread came from', () => {
    const now = new Date().toISOString();
    const createChild = async (over: Record<string, unknown>) => {
      await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:create_thread',
        payload: {
          id: 't-child',
          projectId: 'p1',
          userId: 'user-1',
          title: 'Child',
          mode: 'local',
          provider: 'claude',
          permissionMode: 'autoEdit',
          status: 'pending',
          model: 'sonnet',
          source: 'agent-spawn',
          createdAt: now,
          updatedAt: now,
          ...over,
        },
      });
      return db.select().from(schema.threads).where(eq(schema.threads.id, 't-child')).get();
    };

    test('a parent the runner acts on is stored', async () => {
      expect((await createChild({ parentThreadId: 't1' }))?.parentThreadId).toBe('t1');
    });

    test("another user's thread, or a missing one, is not stored as the parent", async () => {
      seedProject(db, { id: 'p-other', userId: 'user-2', path: '/tmp/other' });
      seedThread(db, { id: 't-foreign', projectId: 'p-other', userId: 'user-2' });
      expect((await createChild({ parentThreadId: 't-foreign' }))?.parentThreadId).toBeNull();
      await db.delete(schema.threads).where(eq(schema.threads.id, 't-child'));
      expect((await createChild({ parentThreadId: 'missing' }))?.parentThreadId).toBeNull();
    });

    test('the source of a stored thread cannot be changed', async () => {
      await createChild({ parentThreadId: 't1' });
      await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:update_thread',
        threadId: 't-child',
        payload: { threadId: 't-child', updates: { source: 'web', title: 'New' } },
      });
      const row = await db
        .select()
        .from(schema.threads)
        .where(eq(schema.threads.id, 't-child'))
        .get();
      expect(row?.title).toBe('New');
      expect(row?.source).toBe('agent-spawn');
    });
  });

  describe('threadLineage', () => {
    const child = (id: string, parentThreadId: string | null, source = 'agent-spawn') =>
      seedThread(db, { id, projectId: 'p1', userId: 'user-1', source, parentThreadId });

    test('climbs forks and spawned threads up to the one its owner started', async () => {
      child('t-auto', null, 'automation');
      child('t-mid', 't-auto');
      child('t-leaf', 't-mid', 'fork');
      expect(await threadLineage('t-leaf')).toEqual({
        ancestorIds: ['t-mid', 't-auto'],
        sources: ['agent-spawn', 'automation'],
        complete: true,
      });
      child('t-own', 't-auto', 'web');
      expect(await threadLineage('t-own')).toEqual(OWN_LINEAGE);
    });

    test("is unknown when an ancestor is gone, another user's, or in a loop", async () => {
      child('t-orphan', 'gone');
      expect((await threadLineage('t-orphan')).complete).toBe(false);
      seedThread(db, { id: 't-theirs', projectId: 'p1', userId: 'user-2' });
      child('t-under-theirs', 't-theirs');
      expect((await threadLineage('t-under-theirs')).complete).toBe(false);
      child('t-loop', 't-loop');
      expect((await threadLineage('t-loop')).complete).toBe(false);
    });

    test('a steer share of an ancestor counts for the whole line', async () => {
      child('t-kid', 't1');
      expect(await lineHasSteerShare('t-kid')).toBe(false);
      await db.insert(schema.threadShares).values({
        threadId: 't1',
        sharedByUserId: 'user-1',
        sharedWithUserId: 'user-2',
        level: 'steer',
        createdAt: new Date().toISOString(),
      });
      expect(await lineHasSteerShare('t-kid')).toBe(true);
    });
  });

  test('a thread the runner creates is resumed after that runner restarts', async () => {
    // Regression: threads created by the runner itself (spawned by an agent,
    // ingested) had no runner_id, so the restart recovery skipped them and
    // they stayed `running` with no agent process.
    const now = new Date().toISOString();
    await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:create_thread',
      payload: {
        id: 't-spawned',
        projectId: 'p1',
        userId: 'user-1',
        // A payload value must not choose the runner.
        runnerId: 'runner-other',
        title: 'Spawned by an agent',
        mode: 'local',
        provider: 'claude',
        permissionMode: 'autoEdit',
        status: 'running',
        model: 'sonnet',
        source: 'agent-spawn',
        createdAt: now,
        updatedAt: now,
      },
    });

    const created = await db
      .select()
      .from(schema.threads)
      .where(eq(schema.threads.id, 't-spawned'))
      .get();
    expect(created?.runnerId).toBe('runner-1');

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:mark_and_list_stale_threads',
    });
    expect(res.threads.map((t: { id: string }) => t.id)).toEqual(['t-spawned']);

    const after = await db
      .select()
      .from(schema.threads)
      .where(eq(schema.threads.id, 't-spawned'))
      .get();
    expect(after?.status).toBe('interrupted');
  });

  test('delete_thread removes thread owned by runner user', async () => {
    seedThread(db, {
      id: 't-del',
      projectId: 'p1',
      userId: 'user-1',
      title: 'Delete me',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:delete_thread',
      threadId: 't-del',
    });

    expect(res).toEqual({ type: 'data:ack', success: true });

    const row = await db.select().from(schema.threads).where(eq(schema.threads.id, 't-del')).get();
    expect(row).toBeUndefined();
  });

  test('rejects delete_thread for another user', async () => {
    seedThread(db, {
      id: 't2',
      projectId: 'p1',
      userId: 'user-2',
      title: 'Theirs',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:delete_thread',
      threadId: 't2',
    });

    expect(res).toEqual({
      type: 'data:ack',
      success: false,
      error: 'Forbidden',
    });
  });

  test('delete_messages_after removes messages after anchor', async () => {
    seedMessage(db, {
      id: 'm1',
      threadId: 't1',
      content: 'one',
      timestamp: '2024-01-01T00:00:00.000Z',
    });
    seedMessage(db, {
      id: 'm2',
      threadId: 't1',
      content: 'two',
      timestamp: '2024-01-01T00:00:01.000Z',
    });
    seedMessage(db, {
      id: 'm3',
      threadId: 't1',
      content: 'three',
      timestamp: '2024-01-01T00:00:02.000Z',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:delete_messages_after',
      threadId: 't1',
      payload: { threadId: 't1', anchorMessageId: 'm1' },
    });

    expect(res.type).toBe('data:delete_messages_after_response');
    expect(res.deletedCount).toBeGreaterThan(0);

    const remaining = await db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.threadId, 't1'))
      .all();
    expect(remaining.some((m: any) => m.id === 'm1')).toBe(true);
    expect(remaining.some((m: any) => m.id === 'm3')).toBe(false);
  });

  test('get_profile returns profile for user', async () => {
    await upsertProfile('user-1', {
      gitName: 'Test User',
      gitEmail: 'test@example.com',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_profile',
      userId: 'user-1',
    });

    expect(res.type).toBe('data:get_profile_response');
    expect(res.profile?.gitName).toBe('Test User');
    expect(res.profile?.gitEmail).toBe('test@example.com');
  });

  test('get_github_token returns stored token', async () => {
    await upsertProfile('user-1', { githubToken: 'ghp_test_token_123' });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_github_token',
      userId: 'user-1',
    });

    expect(res.type).toBe('data:get_github_token_response');
    expect(res.token).toBe('ghp_test_token_123');
  });

  test("a user's GitHub connection never reaches a runner, by any credential operation", async () => {
    const { connectionStore } = await import('../../services/github-app/user-connection.js');
    await connectionStore.connect(
      'user-1',
      '42',
      { githubUserId: '1', login: 'octo' },
      {
        accessToken: 'ghu_never_on_a_runner',
        accessExpiresAt: null,
        refreshToken: 'ghr_never_on_a_runner',
        refreshExpiresAt: null,
      },
    );
    const ask = (message: { type: string } & Record<string, unknown>) =>
      handleDataMessageWithAck('runner-1', 'user-1', { userId: 'user-1', ...message });
    expect((await ask({ type: 'data:get_github_token' })).token).toBeNull();
    expect((await ask({ type: 'data:get_provider_key', provider: 'github' })).key).toBeNull();
    const all = [
      await ask({ type: 'data:get_profile' }),
      await ask({ type: 'data:get_github_app_token', threadId: 't1' }),
    ];
    expect(JSON.stringify(all)).not.toContain('never_on_a_runner');
  });

  test('rejects get_github_token for mismatched userId', async () => {
    await upsertProfile('user-1', { githubToken: 'ghp_secret' });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_github_token',
      userId: 'user-2',
    });

    expect(res).toEqual({
      type: 'data:ack',
      success: false,
      error: 'Forbidden',
    });
  });

  test('resolve_agent_execution_profile returns bound profile env for runner owner', async () => {
    const now = new Date().toISOString();
    await db.insert(schema.agentExecutionProfiles).values({
      id: 'profile-1',
      userId: 'user-1',
      name: 'Work Claude',
      provider: 'claude',
      config: JSON.stringify({
        claude: { configDir: '/home/user-1/.claude-work' },
      }),
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(schema.projectAgentProfileBindings).values({
      projectId: 'p1',
      userId: 'user-1',
      profileId: 'profile-1',
      createdAt: now,
      updatedAt: now,
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:resolve_agent_execution_profile',
      projectId: 'p1',
      userId: 'user-1',
    });

    expect(res.type).toBe('data:resolve_agent_execution_profile_response');
    expect(res.profile?.id).toBe('profile-1');
    expect(res.env).toEqual({ CLAUDE_CONFIG_DIR: '/home/user-1/.claude-work' });
  });

  test('rejects resolve_agent_execution_profile for mismatched userId', async () => {
    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:resolve_agent_execution_profile',
      projectId: 'p1',
      userId: 'user-2',
    });

    expect(res).toEqual({
      type: 'data:ack',
      success: false,
      error: 'Forbidden',
    });
  });

  test('builtin providers default to null (no override)', async () => {
    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_builtin_providers',
    });

    expect(res.type).toBe('data:get_builtin_providers_response');
    expect(res.active).toBeNull();
  });

  test('set_builtin_providers persists selection and survives reload', async () => {
    const setRes = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:set_builtin_providers',
      active: ['codex', 'gemini'],
    });
    expect(setRes).toEqual({ type: 'data:ack', success: true });

    // A second handler call simulates the runner fetching on startup after a
    // restart — the selection must come back instead of defaulting to all-on.
    const getRes = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_builtin_providers',
    });
    expect(getRes.type).toBe('data:get_builtin_providers_response');
    expect(getRes.active).toEqual(['codex', 'gemini']);
  });

  test('rejects set_builtin_providers for runner with no owning user', async () => {
    const res = await handleDataMessageWithAck('runner-1', null, {
      type: 'data:set_builtin_providers',
      active: ['codex'],
    });

    expect(res).toEqual({
      type: 'data:ack',
      success: false,
      error: 'Forbidden',
    });
  });

  test('get_provider_key returns provider secret', async () => {
    await upsertProfile('user-1', {
      providerKey: { id: 'openai', value: 'oa-key' },
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_provider_key',
      userId: 'user-1',
      provider: 'openai',
    });

    expect(res.type).toBe('data:get_provider_key_response');
    expect(res.key).toBe('oa-key');
  });

  test('get_provider_key never hands a server-only key (LLM proxy credential) to a runner', async () => {
    const { upsertProfile } = await import('../../services/profile-service.js');
    await upsertProfile('user-1', {
      providerKey: { id: 'claude-subscription', value: 'sk-ant-oat01-secret' },
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_provider_key',
      userId: 'user-1',
      provider: 'claude-subscription',
    });

    expect(res.type).toBe('data:get_provider_key_response');
    expect(res.key).toBeNull();
  });

  test('list_projects returns only projects owned by userId', async () => {
    seedProject(db, {
      id: 'p2',
      userId: 'user-1',
      name: 'Mine B',
      path: '/b',
    });
    seedProject(db, {
      id: 'p3',
      userId: 'user-2',
      name: 'Theirs',
      path: '/c',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:list_projects',
      userId: 'user-1',
    });

    expect(res.type).toBe('data:list_projects_response');
    expect(res.projects).toHaveLength(2);
    expect(res.projects.map((p: { id: string }) => p.id).sort()).toEqual(['p1', 'p2']);
  });

  test('get_project returns project for owner', async () => {
    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_project',
      projectId: 'p1',
    });

    expect(res.type).toBe('data:get_project_response');
    expect(res.project?.id).toBe('p1');
    expect(res.project?.userId).toBe('user-1');
  });

  test('rejects get_project for foreign project', async () => {
    seedProject(db, {
      id: 'p-foreign',
      userId: 'user-2',
      path: '/other',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_project',
      projectId: 'p-foreign',
    });

    expect(res).toEqual({
      type: 'data:ack',
      success: false,
      error: 'Forbidden',
    });
  });

  test('update_thread applies allowed field updates', async () => {
    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:update_thread',
      threadId: 't1',
      payload: {
        threadId: 't1',
        updates: { status: 'running', title: 'Renamed from runner' },
      },
    });

    expect(res).toEqual({ type: 'data:update_thread_response', ok: true });

    const row = await db.select().from(schema.threads).where(eq(schema.threads.id, 't1')).get();
    expect(row?.status).toBe('running');
    expect(row?.title).toBe('Renamed from runner');
  });

  test('the end of a turn closes the record of its automatic model', async () => {
    await startTurn({
      threadId: 't1',
      messageId: null,
      userId: 'user-1',
      provider: 'claude',
      model: 'haiku-5.5',
      level: 'light',
      reason: 'judged',
      costBefore: 0,
    });
    await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:update_thread',
      threadId: 't1',
      payload: { threadId: 't1', updates: { status: 'completed', cost: 0.5 } },
    });
    // Closed after the answer, which does not wait for it.
    const turn = async () => (await db.select().from(schema.autoModelTurns))[0];
    for (let i = 0; i < 100 && (await turn())?.state === 'running'; i++) await Bun.sleep(5);
    expect(await turn()).toMatchObject({ state: 'completed', cost: 0.5 });
  });

  // The factory takes a thread an interrupted step started by its title, and a
  // role's only when read-only: a runner that could write either would have its
  // implementing thread answer as its own reviewer.
  test('update_thread cannot pass a factory thread off as another', async () => {
    await db
      .update(schema.threads)
      .set({ source: 'factory', title: '[Factory] #7 Fix it' })
      .where(eq(schema.threads.id, 't1'));
    await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:update_thread',
      threadId: 't1',
      payload: {
        threadId: 't1',
        updates: { status: 'running', title: '[Factory review] #7', readOnly: 1, toolPolicy: '{}' },
      },
    });
    const row = await db.select().from(schema.threads).where(eq(schema.threads.id, 't1')).get();
    expect(row).toMatchObject({ status: 'running', title: '[Factory] #7 Fix it', readOnly: 0 });
    expect(row?.toolPolicy).not.toBe('{}');
  });

  test('update_thread cannot reassign the thread to another owner or project', async () => {
    seedProject(db, { id: 'victim-project', userId: 'victim-user', path: '/tmp/victim' });
    const before = await db.select().from(schema.threads).where(eq(schema.threads.id, 't1')).get();
    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:update_thread',
      threadId: 't1',
      payload: {
        threadId: 't1',
        updates: {
          status: 'running',
          userId: 'victim-user',
          projectId: 'victim-project',
          isScratch: 1,
          createdBy: 'victim-user',
        },
      },
    });

    expect(res).toEqual({ type: 'data:update_thread_response', ok: true });
    const row = await db.select().from(schema.threads).where(eq(schema.threads.id, 't1')).get();
    expect(row?.status).toBe('running');
    expect(row?.userId).toBe(before?.userId);
    expect(row?.projectId).toBe(before?.projectId);
    expect(row?.isScratch).toBe(before?.isScratch);
  });

  describe('update_thread terminal-status broadcast', () => {
    // The live agent:result relay is lossy (runner tunnel blips, per-socket
    // rate limit). The data-channel persistence write is the reliable signal
    // that a run ended, so it must mirror terminal statuses to the owner's
    // browsers — otherwise a lost result event leaves the UI stuck on
    // "processing" while the DB already says completed.
    let capture: ReturnType<typeof createMockIo>['capture'];

    beforeEach(() => {
      const mockIo = createMockIo();
      capture = mockIo.capture;
      setIO(mockIo.io);
    });

    afterAll(() => {
      setIO(null!);
    });

    test('persisting a terminal status relays thread:updated to the owner', async () => {
      const res = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:update_thread',
        threadId: 't1',
        payload: { threadId: 't1', updates: { status: 'completed' } },
      });

      expect(res).toEqual({ type: 'data:update_thread_response', ok: true });
      const userEmit = capture.userRoomEmits.find((e) => e.room === 'user:user-1');
      expect(userEmit?.event).toBe('thread:updated');
      expect(userEmit?.payload).toMatchObject({
        type: 'thread:updated',
        threadId: 't1',
        data: { status: 'completed' },
      });
      // Sharee stream room gets the mirror too (steer/view sharees).
      expect(capture.userRoomEmits.some((e) => e.room === 'thread:t1:stream')).toBe(true);
    });

    test('persisting a terminal status completes the automation run of that thread', async () => {
      const now = new Date().toISOString();
      db.insert(schema.automations)
        .values({
          id: 'auto-1',
          projectId: 'p1',
          userId: 'user-1',
          name: 'Nightly',
          prompt: 'look',
          schedule: '0 9 * * *',
          createdAt: now,
          updatedAt: now,
        })
        .run();
      db.insert(schema.automationRuns)
        .values({
          id: 'run-1',
          automationId: 'auto-1',
          threadId: 't1',
          status: 'running',
          startedAt: now,
        })
        .run();

      await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:update_thread',
        threadId: 't1',
        payload: { threadId: 't1', updates: { status: 'completed' } },
      });
      await Bun.sleep(20); // completion runs after the ack

      const run = db
        .select()
        .from(schema.automationRuns)
        .where(eq(schema.automationRuns.id, 'run-1'))
        .get();
      expect(run?.status).toBe('completed');
      expect(capture.userRoomEmits.some((e) => e.event === 'automation:run_completed')).toBe(true);
    });

    test('non-terminal status updates do not broadcast', async () => {
      // 'running' arrives via the live relay; 'waiting' must never be
      // re-broadcast from here because this payload lacks waitingReason/
      // permissionRequest and would clobber an on-screen permission prompt.
      for (const status of ['running', 'waiting']) {
        await handleDataMessageWithAck('runner-1', 'user-1', {
          type: 'data:update_thread',
          threadId: 't1',
          payload: { threadId: 't1', updates: { status } },
        });
      }

      expect(capture.userRoomEmits).toHaveLength(0);
    });

    test('non-status updates do not broadcast', async () => {
      await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:update_thread',
        threadId: 't1',
        payload: { threadId: 't1', updates: { title: 'Renamed' } },
      });

      expect(capture.userRoomEmits).toHaveLength(0);
    });
  });

  test('rejects update_thread for another user thread', async () => {
    seedThread(db, {
      id: 't2',
      projectId: 'p1',
      userId: 'user-2',
      title: 'Theirs',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:update_thread',
      threadId: 't2',
      payload: { threadId: 't2', updates: { status: 'running' } },
    });

    expect(res).toEqual({
      type: 'data:ack',
      success: false,
      error: 'Forbidden',
    });
  });

  // Regression: without it the runner answered a sandbox thread's git status
  // with the state of the project's folder on its own machine.
  test('list_project_threads says where each thread runs', async () => {
    seedThread(db, { id: 't-box', projectId: 'p1', userId: 'user-1', runtime: 'sandbox' });
    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:list_project_threads',
      projectId: 'p1',
    });
    const box = res.threads.find((thread: { id: string }) => thread.id === 't-box');
    expect(box).toMatchObject({ runtime: 'sandbox' });
  });

  test('list_project_threads returns non-archived threads for owned project', async () => {
    seedThread(db, {
      id: 't-active',
      projectId: 'p1',
      userId: 'user-1',
      archived: 0,
      mode: 'worktree',
      worktreePath: '/tmp/worktree',
      branch: 'feature/sidebar-diffs',
      baseBranch: 'main',
    });
    seedThread(db, {
      id: 't-archived',
      projectId: 'p1',
      userId: 'user-1',
      archived: 1,
      title: 'Old',
    });
    seedThread(db, {
      id: 't-foreign',
      projectId: 'p1',
      userId: 'user-2',
      archived: 0,
    });
    seedThread(db, {
      id: 't-scratch',
      projectId: 'p1',
      userId: 'user-1',
      archived: 0,
      isScratch: 1,
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:list_project_threads',
      projectId: 'p1',
    });

    expect(res.type).toBe('data:list_project_threads_response');
    const ids = res.threads.map((t: { id: string }) => t.id);
    expect(ids).toContain('t-active');
    expect(ids).toContain('t1');
    expect(ids).not.toContain('t-archived');
    expect(ids).not.toContain('t-foreign');
    expect(ids).not.toContain('t-scratch');
    expect(res.threads.find((thread: { id: string }) => thread.id === 't-active')).toMatchObject({
      projectId: 'p1',
      mode: 'worktree',
      worktreePath: '/tmp/worktree',
      branch: 'feature/sidebar-diffs',
      baseBranch: 'main',
    });
  });

  test('get_thread_messages returns paginated messages for owner', async () => {
    seedMessage(db, {
      id: 'm1',
      threadId: 't1',
      content: 'first',
      timestamp: '2024-01-01T00:00:00.000Z',
    });
    seedMessage(db, {
      id: 'm2',
      threadId: 't1',
      content: 'second',
      timestamp: '2024-01-01T00:00:01.000Z',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_thread_messages',
      threadId: 't1',
      limit: 1,
    });

    expect(res.type).toBe('data:get_thread_messages_response');
    expect(res.messages).toHaveLength(1);
    expect(res.hasMore).toBe(true);
  });

  test('rejects get_thread_messages for foreign thread', async () => {
    seedThread(db, {
      id: 't2',
      projectId: 'p1',
      userId: 'user-2',
      title: 'Theirs',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_thread_messages',
      threadId: 't2',
    });

    expect(res).toEqual({
      type: 'data:ack',
      success: false,
      error: 'Forbidden',
    });
  });

  test('search_threads finds messages by text, scoped to the runner user', async () => {
    seedThread(db, {
      id: 't2',
      projectId: 'p1',
      userId: 'user-2',
      title: 'Theirs',
    });
    seedMessage(db, {
      id: 'm-mine',
      threadId: 't1',
      content: 'deploy the pipeline today',
      timestamp: '2026-01-01T00:00:00.000Z',
    });
    seedMessage(db, {
      id: 'm-theirs',
      threadId: 't2',
      content: 'deploy the pipeline now',
      timestamp: '2026-01-01T00:00:00.000Z',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:search_threads',
      query: 'pipeline',
    });

    expect(res.type).toBe('data:search_threads_response');
    const ids = res.results.map((r: { messageId: string }) => r.messageId);
    expect(ids).toContain('m-mine');
    expect(ids).not.toContain('m-theirs'); // cross-tenant isolation
    expect(res.results[0].threadTitle).toBe('Thread');
    expect(res.results[0].snippet).toContain('pipeline');
  });

  test('search_threads filters by time range', async () => {
    seedMessage(db, {
      id: 'm-old',
      threadId: 't1',
      content: 'old note',
      timestamp: '2025-01-01T00:00:00.000Z',
    });
    seedMessage(db, {
      id: 'm-new',
      threadId: 't1',
      content: 'new note',
      timestamp: '2026-06-01T00:00:00.000Z',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:search_threads',
      since: '2026-01-01T00:00:00.000Z',
    });

    const ids = res.results.map((r: { messageId: string }) => r.messageId);
    expect(ids).toContain('m-new');
    expect(ids).not.toContain('m-old');
  });

  test('search_threads filters by author', async () => {
    db.insert(schema.messages)
      .values({
        id: 'm-auth',
        threadId: 't1',
        role: 'assistant',
        content: 'from claude',
        author: 'claude-opus-4-8',
        timestamp: '2026-02-01T00:00:00.000Z',
      })
      .run();
    db.insert(schema.messages)
      .values({
        id: 'm-noauth',
        threadId: 't1',
        role: 'user',
        content: 'from user',
        author: 'argenis',
        timestamp: '2026-02-01T00:00:01.000Z',
      })
      .run();

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:search_threads',
      author: 'claude',
    });

    const ids = res.results.map((r: { messageId: string }) => r.messageId);
    expect(ids).toContain('m-auth');
    expect(ids).not.toContain('m-noauth');
  });

  test('search_threads returns empty when no filter is provided', async () => {
    seedMessage(db, { id: 'm1', threadId: 't1', content: 'whatever' });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:search_threads',
    });

    expect(res.type).toBe('data:search_threads_response');
    expect(res.results).toEqual([]);
  });

  test('resolve_project_path returns owner project path', async () => {
    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:resolve_project_path',
      projectId: 'p1',
      userId: 'user-1',
    });

    expect(res).toEqual({
      type: 'data:resolve_project_path_response',
      ok: true,
      path: '/tmp/repo',
    });
  });

  test('resolve_project_path returns member local path for shared project', async () => {
    seedProject(db, {
      id: 'p-shared',
      userId: 'user-2',
      path: '/owner/path',
    });
    seedProjectMember(db, {
      projectId: 'p-shared',
      userId: 'user-1',
      localPath: '/member/checkout',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:resolve_project_path',
      projectId: 'p-shared',
      userId: 'user-1',
    });

    expect(res).toEqual({
      type: 'data:resolve_project_path_response',
      ok: true,
      path: '/member/checkout',
    });
  });

  test('rejects resolve_project_path for foreign project', async () => {
    seedProject(db, {
      id: 'p-foreign',
      userId: 'user-2',
      path: '/other',
    });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:resolve_project_path',
      projectId: 'p-foreign',
      userId: 'user-1',
    });

    expect(res).toEqual({
      type: 'data:ack',
      success: false,
      error: 'Forbidden',
    });
  });

  test('get_thread_with_messages returns thread and messages', async () => {
    seedMessage(db, { id: 'm1', threadId: 't1', content: 'hello' });

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_thread_with_messages',
      threadId: 't1',
      messageLimit: 10,
    });

    expect(res.type).toBe('data:get_thread_with_messages_response');
    expect(res.thread?.id).toBe('t1');
    expect(res.thread?.messages?.length).toBeGreaterThanOrEqual(1);
  });

  test('get_thread_with_messages without a limit loads a capped window, not the whole thread', async () => {
    const { DEFAULT_RUNNER_MESSAGE_LIMIT } = await import('../../services/runner-message-limit.js');
    const count = DEFAULT_RUNNER_MESSAGE_LIMIT + 5;
    for (let i = 0; i < count; i++) {
      seedMessage(db, {
        id: `cap-${i}`,
        threadId: 't1',
        role: i === 0 ? 'user' : 'assistant',
        content: `m${i}`,
        timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
      });
    }

    const res = await handleDataMessageWithAck('runner-1', 'user-1', {
      type: 'data:get_thread_with_messages',
      threadId: 't1',
    });

    expect(res.thread?.messages?.length).toBe(DEFAULT_RUNNER_MESSAGE_LIMIT);
    expect(res.thread?.hasMore).toBe(true);
    expect(res.thread?.total).toBe(count);
    // The newest messages, and the latest user prompt from outside the window.
    expect(res.thread?.messages?.at(-1)?.id).toBe(`cap-${count - 1}`);
    expect(res.thread?.lastUserMessage?.id).toBe('cap-0');
  });

  describe('set_generated_title', () => {
    const setTitle = (threadId: string, expectedTitle: string) =>
      handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:set_generated_title',
        threadId,
        expectedTitle,
        title: 'Fix the login form',
      });
    const titleOf = async (id: string) =>
      (await db.select().from(schema.threads).where(eq(schema.threads.id, id)))[0].title;

    test('replaces the title the runner read', async () => {
      seedThread(db, { id: 't-new', projectId: 'p1', userId: 'user-1', title: 'please fix it' });

      expect(await setTitle('t-new', 'please fix it')).toMatchObject({ applied: true });
      expect(await titleOf('t-new')).toBe('Fix the login form');
    });

    test('keeps a title the user changed while it was generated', async () => {
      seedThread(db, { id: 't-new', projectId: 'p1', userId: 'user-1', title: 'My name' });

      expect(await setTitle('t-new', 'please fix it')).toMatchObject({ applied: false });
      expect(await titleOf('t-new')).toBe('My name');
    });
  });

  describe('copy_thread_messages (fork)', () => {
    const copy = (sourceThreadId: string) =>
      handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:copy_thread_messages',
        threadId: 't-fork',
        sourceThreadId,
        messageId: 'm1',
      });

    beforeEach(() => {
      seedThread(db, { id: 't-fork', projectId: 'p1', userId: 'user-1', title: 'Fork' });
      seedMessage(db, { id: 'm1', threadId: 't1', role: 'user', content: 'hello' });
    });

    test("copies the runner owner's thread into the fork", async () => {
      const res = await copy('t1');

      expect(res.type).toBe('data:copy_thread_messages_response');
      expect(res.messages).toEqual([{ sourceId: 'm1', newId: expect.any(String), role: 'user' }]);
      const copied = await db
        .select()
        .from(schema.messages)
        .where(eq(schema.messages.threadId, 't-fork'));
      expect(copied.map((m) => m.content)).toEqual(['hello']);
    });

    test("never copies another user's thread, or one of another project", async () => {
      seedProject(db, { id: 'p-other', userId: 'user-2', path: '/tmp/other' });
      seedThread(db, { id: 't-foreign', projectId: 'p-other', userId: 'user-2', title: 'Theirs' });
      seedMessage(db, { id: 'm-foreign', threadId: 't-foreign', role: 'user', content: 'secret' });
      seedProject(db, { id: 'p2', userId: 'user-1', path: '/tmp/repo-2' });
      seedThread(db, { id: 't-p2', projectId: 'p2', userId: 'user-1', title: 'Other project' });

      for (const source of ['t-foreign', 't-p2', 'missing']) {
        const res = await copy(source);
        expect({ source, error: res.error }).toEqual({ source, error: 'source-not-found' });
      }
      const copied = await db
        .select()
        .from(schema.messages)
        .where(eq(schema.messages.threadId, 't-fork'));
      expect(copied).toEqual([]);
    });
  });

  describe('message queue via handleDataMessageWithAck', () => {
    test('queue_count returns zero for empty queue', async () => {
      const res = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:queue_count',
        threadId: 't1',
      });

      expect(res.type).toBe('data:queue_count_response');
      expect(res.count).toBe(0);
    });

    test('dequeue_message returns null when queue is empty', async () => {
      const res = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:dequeue_message',
        threadId: 't1',
      });

      expect(res.type).toBe('data:dequeue_message_response');
      expect(res.dequeued).toBeNull();
    });

    test('dequeue_message returns FIFO head and removes it', async () => {
      await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:enqueue_message',
        threadId: 't1',
        payload: { content: 'first' },
      });
      await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:enqueue_message',
        threadId: 't1',
        payload: { content: 'second' },
      });

      const dequeued = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:dequeue_message',
        threadId: 't1',
      });

      expect(dequeued.type).toBe('data:dequeue_message_response');
      expect(dequeued.dequeued?.content).toBe('first');

      const count = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:queue_count',
        threadId: 't1',
      });
      expect(count.count).toBe(1);
    });

    test('peek_message returns head without removing', async () => {
      await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:enqueue_message',
        threadId: 't1',
        payload: { content: 'peek-me' },
      });

      const peeked = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:peek_message',
        threadId: 't1',
      });

      expect(peeked.type).toBe('data:peek_message_response');
      expect(peeked.peeked?.content).toBe('peek-me');

      const count = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:queue_count',
        threadId: 't1',
      });
      expect(count.count).toBe(1);
    });

    test('list_queue returns items in sort order', async () => {
      await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:enqueue_message',
        threadId: 't1',
        payload: { content: 'A' },
      });
      await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:enqueue_message',
        threadId: 't1',
        payload: { content: 'B' },
      });

      const listed = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:list_queue',
        threadId: 't1',
      });

      expect(listed.type).toBe('data:list_queue_response');
      expect(listed.items.map((i: { content: string }) => i.content)).toEqual(['A', 'B']);
    });

    test('cancel_queued_message removes entry for owner', async () => {
      const queued = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:enqueue_message',
        threadId: 't1',
        payload: { content: 'cancel me' },
      });

      const res = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:cancel_queued_message',
        messageId: queued.queued.id,
      });

      expect(res.type).toBe('data:cancel_queued_message_response');
      expect(res.success).toBe(true);

      const count = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:queue_count',
        threadId: 't1',
      });
      expect(count.count).toBe(0);
    });

    test('update_queued_message changes content for owner', async () => {
      const queued = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:enqueue_message',
        threadId: 't1',
        payload: { content: 'old text' },
      });

      const res = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:update_queued_message',
        messageId: queued.queued.id,
        content: 'new text',
      });

      expect(res.type).toBe('data:update_queued_message_response');
      expect(res.updated?.content).toBe('new text');
    });

    test('rejects cancel_queued_message for cross-tenant queue row', async () => {
      seedThread(db, {
        id: 't2',
        projectId: 'p1',
        userId: 'user-2',
        title: 'Theirs',
      });
      const row = seedMessageQueue(db, {
        id: 'q-foreign',
        threadId: 't2',
        content: 'secret',
      });

      const res = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:cancel_queued_message',
        messageId: row.id,
      });

      expect(res).toEqual({
        type: 'data:ack',
        success: false,
        error: 'Forbidden',
      });

      const stillThere = await db
        .select()
        .from(schema.messageQueue)
        .where(eq(schema.messageQueue.id, 'q-foreign'))
        .get();
      expect(stillThere).toBeTruthy();
    });
  });

  describe('data:search_threads', () => {
    test('matches by text and only within the runner-user threads', async () => {
      // Owned thread/messages.
      seedMessage(db, {
        id: 'm-own-1',
        threadId: 't1',
        role: 'user',
        content: 'detect faces at native resolution',
        timestamp: '2026-06-10T12:00:00Z',
      });
      // Foreign user's thread with the same term — must NOT leak.
      seedThread(db, {
        id: 't-foreign',
        projectId: 'p1',
        userId: 'user-2',
        title: 'Other',
      });
      seedMessage(db, {
        id: 'm-foreign-1',
        threadId: 't-foreign',
        role: 'user',
        content: 'detect faces elsewhere',
        timestamp: '2026-06-10T12:00:00Z',
      });

      const res = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:search_threads',
        query: 'faces',
      });

      expect(res.type).toBe('data:search_threads_response');
      expect(res.results).toHaveLength(1);
      expect(res.results[0].messageId).toBe('m-own-1');
      expect(res.results[0].threadId).toBe('t1');
      expect(res.results[0].snippet).toContain('faces');
    });

    test('filters by author and time range', async () => {
      seedMessage(db, {
        id: 'm-old',
        threadId: 't1',
        role: 'user',
        author: 'argenis',
        content: 'old note',
        timestamp: '2026-05-01T00:00:00Z',
      });
      seedMessage(db, {
        id: 'm-new-argenis',
        threadId: 't1',
        role: 'user',
        author: 'argenis',
        content: 'recent note',
        timestamp: '2026-06-10T00:00:00Z',
      });
      seedMessage(db, {
        id: 'm-new-other',
        threadId: 't1',
        role: 'assistant',
        author: 'opus',
        content: 'recent reply',
        timestamp: '2026-06-10T01:00:00Z',
      });

      const res = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:search_threads',
        author: 'argenis',
        since: '2026-06-01T00:00:00Z',
      });

      expect(res.results).toHaveLength(1);
      expect(res.results[0].messageId).toBe('m-new-argenis');
    });

    test('returns [] when no filter is given (never dumps full history)', async () => {
      seedMessage(db, {
        id: 'm-x',
        threadId: 't1',
        content: 'anything',
      });

      const res = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:search_threads',
      });

      expect(res.results).toEqual([]);
    });
  });
  describe('runner data channel is scoped to the runner owner (C2/C4)', () => {
    const FORBIDDEN = { type: 'data:ack', success: false, error: 'Forbidden' };
    const now = () => new Date().toISOString();
    const watcherRow = (overrides: Record<string, unknown> = {}) => ({
      id: 'w-1',
      threadId: 't1',
      key: 'k',
      label: 'wake',
      nextWakeAt: Date.now() + 60_000,
      lastDelayMs: 60_000,
      wakeCount: 0,
      maxWakes: 20,
      deadline: null,
      status: 'pending',
      createdAt: now(),
      updatedAt: now(),
      ...overrides,
    });
    const jobRow = (overrides: Partial<(typeof schema)['jobs']['$inferInsert']> = {}) => ({
      id: 'j-1',
      threadId: 't1',
      command: 'sleep 1',
      cwd: null,
      label: null,
      pid: 4242,
      logPath: '/home/user-1/.funny/jobs/j-1/log',
      exitPath: '/home/user-1/.funny/jobs/j-1/exit',
      status: 'running',
      exitCode: null,
      startedAt: now(),
      updatedAt: now(),
      ...overrides,
    });

    beforeEach(() => {
      // A thread owned by another tenant, inside a project this runner may
      // reach, so ONLY the ownership check stands between the forgery and it.
      seedThread(db, { id: 't-victim', projectId: 'p1', userId: 'user-2', title: 'V' });
    });

    const allWatchers = () => db.select().from(schema.watchers).all();
    const allJobs = () => db.select().from(schema.jobs).all();

    test('watcher_insert whose row points at another user thread is refused', async () => {
      const res = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:watcher_insert',
        payload: { threadId: 't1', row: watcherRow({ threadId: 't-victim', userId: 'user-2' }) },
      });
      expect(res).toEqual(FORBIDDEN);
      expect(allWatchers()).toHaveLength(0);
    });

    test('watcher_insert on another user thread is refused', async () => {
      const res = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:watcher_insert',
        payload: { threadId: 't-victim', row: watcherRow({ threadId: 't-victim' }) },
      });
      expect(res).toEqual(FORBIDDEN);
      expect(allWatchers()).toHaveLength(0);
    });

    test('watcher_insert claiming another owner is stored as the runner owner', async () => {
      const res = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:watcher_insert',
        payload: { threadId: 't1', row: watcherRow({ userId: 'user-2' }) },
      });
      expect(res).toEqual({ type: 'data:watcher_insert_response', ok: true });
      expect(allWatchers().map((w) => w.userId)).toEqual(['user-1']);
    });

    test('watcher_insert on an own thread is persisted with the runner owner', async () => {
      const res = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:watcher_insert',
        payload: { threadId: 't1', row: watcherRow() },
      });
      expect(res).toEqual({ type: 'data:watcher_insert_response', ok: true });
      const rows = allWatchers();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.userId).toBe('user-1');
    });

    test('job_insert whose row points at another user thread is refused', async () => {
      const res = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:job_insert',
        payload: {
          threadId: 't1',
          row: jobRow({ threadId: 't-victim', userId: 'user-2', logPath: '/home/v/.ssh/id' }),
        },
      });
      expect(res).toEqual(FORBIDDEN);
      expect(allJobs()).toHaveLength(0);
    });

    test('job_insert claiming another owner is stored as the runner owner', async () => {
      const res = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:job_insert',
        payload: { threadId: 't1', row: jobRow({ userId: 'user-2' }) },
      });
      expect(res).toEqual({ type: 'data:job_insert_response', ok: true });
      expect(allJobs().map((j) => j.userId)).toEqual(['user-1']);
    });

    test('job_update cannot set the pid of every process', async () => {
      await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:job_insert',
        payload: { threadId: 't1', row: jobRow() },
      });
      await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:job_update',
        payload: { id: 'j-1', patch: { pid: 1 } },
      });
      expect(allJobs()[0]?.pid).toBe(4242);
    });

    test('job_update cannot change logPath, exitPath, userId or threadId', async () => {
      await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:job_insert',
        payload: { threadId: 't1', row: jobRow() },
      });
      const res = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:job_update',
        payload: {
          id: 'j-1',
          patch: {
            logPath: '/home/user-2/.ssh/id_ed25519',
            exitPath: '/etc/passwd',
            userId: 'user-2',
            threadId: 't-victim',
            command: 'rm -rf ~',
            status: 'exited',
            exitCode: 0,
          },
        },
      });
      expect(res).toEqual({ type: 'data:job_update_response', ok: true, applied: true });
      const [row] = allJobs();
      expect(row?.logPath).toBe('/home/user-1/.funny/jobs/j-1/log');
      expect(row?.exitPath).toBe('/home/user-1/.funny/jobs/j-1/exit');
      expect(row?.userId).toBe('user-1');
      expect(row?.threadId).toBe('t1');
      expect(row?.command).toBe('sleep 1');
      expect(row?.status).toBe('exited');
      expect(row?.exitCode).toBe(0);
    });

    test('job_update turns a command into a service, never back', async () => {
      await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:job_insert',
        payload: { threadId: 't1', row: jobRow() },
      });
      await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:job_update',
        payload: { id: 'j-1', patch: { kind: 'service' } },
      });
      expect(allJobs()[0]?.kind).toBe('service');

      await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:job_update',
        payload: { id: 'j-1', patch: { kind: 'command' } },
      });
      expect(allJobs()[0]?.kind).toBe('service');
    });

    test('watcher_update cannot reassign owner or thread', async () => {
      await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:watcher_insert',
        payload: { threadId: 't1', row: watcherRow() },
      });
      await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:watcher_update',
        payload: {
          id: 'w-1',
          patch: { userId: 'user-2', threadId: 't-victim', label: 'x', status: 'fired' },
        },
      });
      const [row] = allWatchers();
      expect(row?.userId).toBe('user-1');
      expect(row?.threadId).toBe('t1');
      expect(row?.label).toBe('wake');
      expect(row?.status).toBe('fired');
    });

    test('job_update / job_get on another user job are refused', async () => {
      db.insert(schema.jobs)
        .values({ ...jobRow({ id: 'j-victim', threadId: 't-victim' }), userId: 'user-2' })
        .run();
      const upd = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:job_update',
        payload: { id: 'j-victim', patch: { pid: 1 } },
      });
      expect(upd).toEqual(FORBIDDEN);
      const get = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:job_get',
        payload: { id: 'j-victim' },
      });
      expect(get).toEqual(FORBIDDEN);
      expect(allJobs()[0]?.pid).toBe(4242);
    });

    test('*_delete_by_thread without a threadId is refused (no unscoped delete)', async () => {
      for (const type of ['data:watcher_delete_by_thread', 'data:job_delete_by_thread']) {
        const res = await handleDataMessageWithAck('runner-1', 'user-1', { type, payload: {} });
        expect(res).toEqual(FORBIDDEN);
      }
    });

    test('list_projects without a userId returns only the runner owner projects', async () => {
      seedProject(db, { id: 'p-other', userId: 'user-2', name: 'Theirs', path: '/o' });
      const res = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:list_projects',
      });
      expect(res.type).toBe('data:list_projects_response');
      expect(res.projects.map((p: { id: string }) => p.id)).toEqual(['p1']);
    });

    test('listProjects("") lists nothing (no "all projects" mode)', async () => {
      seedProject(db, { id: 'p-other', userId: 'user-2', name: 'Theirs', path: '/o' });
      const { listProjects } = await import('../../services/project-repository.js');
      expect(await listProjects('')).toEqual([]);
    });

    test('get_agent_template hides another user private template, allows shared', async () => {
      const ts = now();
      db.insert(schema.agentTemplates)
        .values([
          {
            id: 'tpl-private',
            userId: 'user-2',
            name: 'Private',
            systemPromptMode: 'prepend',
            createdAt: ts,
            updatedAt: ts,
          },
          {
            id: 'tpl-shared',
            userId: 'user-2',
            name: 'Shared',
            systemPromptMode: 'prepend',
            shared: true,
            createdAt: ts,
            updatedAt: ts,
          },
        ])
        .run();
      const priv = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:get_agent_template',
        templateId: 'tpl-private',
      });
      expect(priv.template).toBeNull();
      const shared = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:get_agent_template',
        templateId: 'tpl-shared',
      });
      expect(shared.template?.id).toBe('tpl-shared');
      const anonymous = await handleDataMessageWithAck('runner-1', null, {
        type: 'data:get_agent_template',
        templateId: 'tpl-shared',
      });
      expect(anonymous.template).toBeNull();
    });

    test('create_project refuses an org the runner owner is not a member of', async () => {
      const res = await handleDataMessageWithAck('runner-1', 'user-1', {
        type: 'data:create_project',
        name: 'Sneaky',
        path: '/tmp/sneaky',
        orgId: 'org-victim',
      });
      expect(res.type).toBe('data:create_project_response');
      expect(res.project).toBeUndefined();
      expect(res.errorType).toBe('FORBIDDEN');
      const rows = db
        .select()
        .from(schema.projects)
        .where(eq(schema.projects.name, 'Sneaky'))
        .all();
      expect(rows).toHaveLength(0);
    });
  });

  describe('pending permission requests and runner sessions', () => {
    const request = (requestId: string, runId: string) => ({
      requestId,
      threadId: 't1',
      runId,
      transport: 'codex-acp' as const,
      toolCallId: `call-${requestId}`,
      toolName: 'Bash',
      canAlwaysAllow: true,
      canDeny: true,
    });
    const status = (requestId: string) =>
      db
        .select({ status: schema.pendingPermissionRequests.status })
        .from(schema.pendingPermissionRequests)
        .where(eq(schema.pendingPermissionRequests.requestId, requestId))
        .get()?.status;
    let capture: ReturnType<typeof createMockIo>['capture'];

    beforeEach(() => {
      // The expiry finds a runner's requests through the thread's runner.
      db.update(schema.threads)
        .set({ runnerId: 'runner-1' })
        .where(eq(schema.threads.id, 't1'))
        .run();
      const mockIo = createMockIo();
      capture = mockIo.capture;
      setIO(mockIo.io);
    });

    afterAll(() => {
      setIO(null!);
    });

    test("expiring an old run's request keeps a newer run's approval card", async () => {
      await repos.pendingPermissions().create({
        ...request('old', 'run-1'),
        requestedAt: '2026-01-01T00:00:00.000Z',
      });
      await repos.pendingPermissions().create({
        ...request('new', 'run-2'),
        requestedAt: '2026-01-01T00:02:00.000Z',
      });
      await repos.threads().updateThread('t1', { status: 'waiting' });

      // The runner reconnected at 00:01: only the old session's request expires.
      const expired = await expirePendingPermissionRequestsForRunner(
        'runner-1',
        '2026-01-01T00:01:00.000Z',
      );

      expect(expired.map((e) => e.requestId)).toEqual(['old']);
      expect(status('new')).toBe('active');
      const thread = await repos.threads().getThread('t1');
      expect(thread?.contextRecoveryReason ?? null).toBeNull();
      expect(capture.userRoomEmits.some((e) => e.event === 'agent:status')).toBe(false);
    });

    test('the recovery event is still sent when no newer request waits', async () => {
      await repos.pendingPermissions().create({
        ...request('old', 'run-1'),
        requestedAt: '2026-01-01T00:00:00.000Z',
      });

      await expirePendingPermissionRequestsForRunner('runner-1', '2026-01-01T00:01:00.000Z');

      const thread = await repos.threads().getThread('t1');
      expect(thread?.contextRecoveryReason).toBe('permission-request-expired');
      expect(capture.userRoomEmits.some((e) => e.event === 'agent:status')).toBe(true);
    });

    const create = (sessionCurrent: () => boolean) =>
      handleDataMessageWithAck(
        'runner-1',
        'user-1',
        {
          type: 'data:create_pending_permission_request',
          payload: request('late', 'run-1'),
        },
        { sessionCurrent },
      );

    test('a request from a session superseded while it waited is not stored', async () => {
      const res = await create(() => false);

      expect(res).toMatchObject({ type: 'data:ack', success: false });
      expect(status('late')).toBeUndefined();
    });

    test('a request whose session ends while it is written is expired', async () => {
      // Current when the write starts, gone once it lands: the offline expiry
      // may already have looked for active requests before the row existed.
      let checks = 0;
      const res = await create(() => checks++ === 0);

      expect(res).toMatchObject({ type: 'data:ack', success: false });
      expect(status('late')).toBe('expired');
    });

    test('a request from the active session is stored', async () => {
      const res = await create(() => true);

      expect(res).toEqual({ type: 'data:ack', success: true });
      expect(status('late')).toBe('active');
    });
  });
});
