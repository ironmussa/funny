import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { DATA_OPERATION_SAMPLES } from '@funny/shared/runner-data-operations/samples';

import * as schema from '../../db/schema.js';
/**
 * The data scope decision of EVERY runner data operation, as a literal table
 * written from the hand-kept `DATA_SCOPE_RULES`, `SANDBOX_ONLY_TYPES` and
 * `NEVER_FROM_SANDBOX_TYPES` before the rules were derived from the operation
 * catalog. Declaring the operations in one place must not change who may ask
 * what, so this table is never regenerated from the catalog.
 *
 * Each operation's request is its first sample (`runner-data-operations`
 * samples): it names thread `t1` of project `p1`, or an entity of that thread.
 * Four runners of the same user send it:
 *
 * - `general`: a general runner, which serves `p1` (not pinned);
 * - `elsewhere`: a dedicated runner pinned to `p2`, so `p1` is out of its scope;
 * - `sandboxOwn`: the sandbox runner of `t1`;
 * - `sandboxOther`: the sandbox runner of `t2` (project `p2`).
 */
import { resetDataOwnershipCache } from '../../services/data-ownership.js';
import {
  DATA_SCOPE_RULES,
  assertRunnerDataScope,
  filterDataResponse,
  resetDataScopeCache,
  type DataScopeRule,
} from '../../services/data-scope.js';
import { resetRunnerScopeCache, setProjectRunner } from '../../services/runner-scope.js';
import {
  seedMessage,
  seedMessageQueue,
  seedProject,
  seedRunner,
  seedThread,
  seedToolCall,
} from '../helpers/test-db.js';

const OWNER = 'user-1';
/** The rules by name, read as the plain strings the table below holds. */
const RULES: { readonly [type: string]: string } = { ...DATA_SCOPE_RULES };
const RUNNERS = ['general', 'elsewhere', 'sandboxOwn', 'sandboxOther'] as const;

/** `'ok'`, or the reason the request is refused with. */
type Answer = string;
type Row = readonly [
  rule: DataScopeRule,
  general: Answer,
  elsewhere: Answer,
  sandboxOwn: Answer,
  sandboxOther: Answer,
];

const WRITTEN_BEFORE_THE_CATALOG: { readonly [type: string]: Row } = {
  'data:get_thread': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:get_thread_by_external_request_id': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:get_thread_by_session_id': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:get_thread_with_messages': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:get_thread_messages': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:search_threads': ['list', 'ok', 'project p1 outside runner scope', 'ok', 'ok'],
  'data:create_thread': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'sandbox runners cannot create threads',
    'sandbox runners cannot create threads',
  ],
  'data:update_thread': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:delete_thread': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:mark_and_list_stale_threads': ['user', 'ok', 'ok', 'ok', 'ok'],
  'data:save_thread_event': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:insert_comment': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:delete_messages_after': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:insert_message': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:update_message': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:insert_tool_call': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:get_tool_call': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:find_tool_call': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:update_tool_call_output': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:find_last_unanswered_interactive_tool_call': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:create_pending_permission_request': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:resolve_pending_permission_request': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:expire_pending_permission_request': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:create_permission_rule': ['user', 'ok', 'ok', 'ok', 'ok'],
  'data:find_permission_rule': ['user', 'ok', 'ok', 'ok', 'ok'],
  'data:list_permission_rules': ['user', 'ok', 'ok', 'ok', 'ok'],
  'data:get_project': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'project p1 outside sandbox runner scope',
  ],
  'data:get_startup_command': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'project p1 outside sandbox runner scope',
  ],
  'data:get_agent_template': ['user', 'ok', 'ok', 'ok', 'ok'],
  'data:list_projects': ['list', 'ok', 'ok', 'ok', 'ok'],
  'data:list_project_threads': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'project p1 outside sandbox runner scope',
  ],
  'data:resolve_project_path': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'project p1 outside sandbox runner scope',
  ],
  'data:create_project': [
    'projectless',
    'ok',
    'data:create_project is projectless work (default runner only)',
    'data:create_project is projectless work (sandbox runner)',
    'data:create_project is projectless work (sandbox runner)',
  ],
  'data:resolve_agent_execution_profile': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'project p1 outside sandbox runner scope',
  ],
  'data:enqueue_message': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:dequeue_message': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:peek_message': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:queue_count': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:list_queue': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:cancel_queued_message': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:update_queued_message': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:get_profile': ['user', 'ok', 'ok', 'ok', 'ok'],
  'data:get_provider_key': ['user', 'ok', 'ok', 'ok', 'ok'],
  'data:get_github_token': [
    'user',
    'ok',
    'project p1 outside runner scope',
    'data:get_github_token: GitHub credentials never go to a sandbox runner',
    'data:get_github_token: GitHub credentials never go to a sandbox runner',
  ],
  'data:get_github_app_token': [
    'refs',
    'data:get_github_app_token is for sandbox runners only',
    'data:get_github_app_token is for sandbox runners only',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:get_project_secrets': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:route_model': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:get_minimax_api_key': ['user', 'ok', 'ok', 'ok', 'ok'],
  'data:update_profile': [
    'user',
    'ok',
    'ok',
    'data:update_profile is not available to a sandbox runner',
    'data:update_profile is not available to a sandbox runner',
  ],
  'data:get_builtin_providers': ['user', 'ok', 'ok', 'ok', 'ok'],
  'data:set_builtin_providers': [
    'user',
    'ok',
    'ok',
    'data:set_builtin_providers is not available to a sandbox runner',
    'data:set_builtin_providers is not available to a sandbox runner',
  ],
  'data:watcher_insert': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:watcher_get': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:watcher_get_live_by_thread_key': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:watcher_list_pending': ['list', 'ok', 'ok', 'ok', 'ok'],
  'data:watcher_list_due': ['list', 'ok', 'ok', 'ok', 'ok'],
  'data:watcher_list_by_user': ['list', 'ok', 'ok', 'ok', 'ok'],
  'data:watcher_update': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:watcher_delete_by_thread': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:job_insert': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:job_get': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:job_list_running': ['list', 'ok', 'ok', 'ok', 'ok'],
  'data:job_list_by_user': ['list', 'ok', 'ok', 'ok', 'ok'],
  'data:job_update': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:job_delete_by_thread': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:activity_start': [
    'refs',
    'ok',
    'data:activity_start is projectless work (default runner only)',
    'data:activity_start is projectless work (sandbox runner)',
    'data:activity_start is projectless work (sandbox runner)',
  ],
  'data:activity_update': ['user', 'ok', 'ok', 'ok', 'ok'],
  'data:activity_reconcile': ['user', 'ok', 'ok', 'ok', 'ok'],
  'data:factory_list_runs': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:factory_list_runs is not available to a sandbox runner',
    'data:factory_list_runs is not available to a sandbox runner',
  ],
  'data:factory_control_run': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:factory_control_run is not available to a sandbox runner',
    'data:factory_control_run is not available to a sandbox runner',
  ],
  'data:factory_request_approval': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:factory_request_approval is not available to a sandbox runner',
    'data:factory_request_approval is not available to a sandbox runner',
  ],
  'data:factory_get_run': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:factory_get_run is not available to a sandbox runner',
    'data:factory_get_run is not available to a sandbox runner',
  ],
  'data:factory_status': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:factory_status is not available to a sandbox runner',
    'data:factory_status is not available to a sandbox runner',
  ],
  'data:factory_submit_issues': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:factory_submit_issues is not available to a sandbox runner',
    'data:factory_submit_issues is not available to a sandbox runner',
  ],
  'data:issue_list': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:issue_list is not available to a sandbox runner',
    'data:issue_list is not available to a sandbox runner',
  ],
  'data:issue_read': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:issue_read is not available to a sandbox runner',
    'data:issue_read is not available to a sandbox runner',
  ],
  'data:issue_create': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:issue_create is not available to a sandbox runner',
    'data:issue_create is not available to a sandbox runner',
  ],
  'data:issue_comment': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:issue_comment is not available to a sandbox runner',
    'data:issue_comment is not available to a sandbox runner',
  ],
  'data:issue_update': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:issue_update is not available to a sandbox runner',
    'data:issue_update is not available to a sandbox runner',
  ],
  'data:factory_report_finding': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:factory_dismiss_finding': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:factory_dismiss_finding is not available to a sandbox runner',
    'data:factory_dismiss_finding is not available to a sandbox runner',
  ],
  'data:factory_subscribe': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:factory_subscribe is not available to a sandbox runner',
    'data:factory_subscribe is not available to a sandbox runner',
  ],
  'data:factory_unsubscribe': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:factory_unsubscribe is not available to a sandbox runner',
    'data:factory_unsubscribe is not available to a sandbox runner',
  ],
  'data:automation_list': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:automation_list is not available to a sandbox runner',
    'data:automation_list is not available to a sandbox runner',
  ],
  'data:automation_create': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:automation_create is not available to a sandbox runner',
    'data:automation_create is not available to a sandbox runner',
  ],
  'data:automation_update': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:automation_update is not available to a sandbox runner',
    'data:automation_update is not available to a sandbox runner',
  ],
  'data:automation_delete': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:automation_delete is not available to a sandbox runner',
    'data:automation_delete is not available to a sandbox runner',
  ],
  'data:automation_trigger': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:automation_trigger is not available to a sandbox runner',
    'data:automation_trigger is not available to a sandbox runner',
  ],
};

// Added with its operation (thread-to-thread-messages), after the table above was written.
const ADDED: { readonly [type: string]: Row } = {
  'data:copy_thread_messages': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:copy_thread_messages is not available to a sandbox runner',
    'data:copy_thread_messages is not available to a sandbox runner',
  ],
  'data:send_to_thread': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  // agent-secret-access: the service adds the owner check on top of these.
  'data:secret_request_create': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:secret_files_take': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  // funny_delete_secret: the scope covers the asking thread; the service decides
  // from its row. Never from a sandbox.
  'data:request_secret_deletion': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:request_secret_deletion is not available to a sandbox runner',
    'data:request_secret_deletion is not available to a sandbox runner',
  ],
  // form-artifacts: a sandbox agent must not publish a page in the owner's name.
  'data:create_form_artifact': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:create_form_artifact is not available to a sandbox runner',
    'data:create_form_artifact is not available to a sandbox runner',
  ],
  'data:get_artifact_answers': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:get_artifact_answers is not available to a sandbox runner',
    'data:get_artifact_answers is not available to a sandbox runner',
  ],
  'data:upsert_code_tour': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  'data:get_code_tour': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'ok',
    'thread t1 outside sandbox runner scope',
  ],
  // A title generated for a new thread: never from a sandbox, which has no utility model.
  'data:set_generated_title': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:set_generated_title is not available to a sandbox runner',
    'data:set_generated_title is not available to a sandbox runner',
  ],
  // funny_thread_set_stage: the scope covers the sending thread; the service
  // decides the target from the owner. Never from a sandbox.
  'data:set_thread_stage': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:set_thread_stage is not available to a sandbox runner',
    'data:set_thread_stage is not available to a sandbox runner',
  ],
  // funny_remove_queued_message: as funny_thread_set_stage.
  'data:remove_queued_message': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:remove_queued_message is not available to a sandbox runner',
    'data:remove_queued_message is not available to a sandbox runner',
  ],
  // funny_settings_get: the scope covers the asking thread; the service decides
  // from its row. Never from a sandbox.
  'data:get_settings': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:get_settings is not available to a sandbox runner',
    'data:get_settings is not available to a sandbox runner',
  ],
  // mcp-sign-in-for-every-agent: the scope covers the project; the service adds
  // the owner and `steer`. Never from a sandbox: it would hold the tokens.
  'data:list_mcp_connections': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:list_mcp_connections is not available to a sandbox runner',
    'data:list_mcp_connections is not available to a sandbox runner',
  ],
  'data:get_mcp_token': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:get_mcp_token is not available to a sandbox runner',
    'data:get_mcp_token is not available to a sandbox runner',
  ],
  'data:settle_mcp_renewal': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:settle_mcp_renewal is not available to a sandbox runner',
    'data:settle_mcp_renewal is not available to a sandbox runner',
  ],
  'data:save_mcp_connection': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:save_mcp_connection is not available to a sandbox runner',
    'data:save_mcp_connection is not available to a sandbox runner',
  ],
  // agent-spawn-thread: the scope covers the parent thread; the service
  // decides the target project from the owner's role and the runner's scope.
  'data:spawn_thread': [
    'refs',
    'ok',
    'project p1 outside runner scope',
    'data:spawn_thread is not available to a sandbox runner',
    'data:spawn_thread is not available to a sandbox runner',
  ],
};

/**
 * Changed on purpose after the table was written (security audit 2026-12): `t1`
 * is bound to a sandbox runner, and the jobs and watchers of such a thread are
 * its own runner's only, no longer any general runner's of its owner.
 */
const SANDBOX_WORK: Row = [
  'refs',
  'thread t1 runs in its own sandbox',
  'project p1 outside runner scope',
  'ok',
  'thread t1 outside sandbox runner scope',
];
const CHANGED: { readonly [type: string]: Row } = {
  'data:watcher_insert': SANDBOX_WORK,
  'data:watcher_get': SANDBOX_WORK,
  'data:watcher_get_live_by_thread_key': SANDBOX_WORK,
  'data:watcher_update': SANDBOX_WORK,
  'data:watcher_delete_by_thread': SANDBOX_WORK,
  'data:job_insert': SANDBOX_WORK,
  'data:job_get': SANDBOX_WORK,
  'data:job_update': SANDBOX_WORK,
  'data:job_delete_by_thread': SANDBOX_WORK,
};

const EXPECTED: { readonly [type: string]: Row } = {
  ...WRITTEN_BEFORE_THE_CATALOG,
  ...ADDED,
  ...CHANGED,
};

/** The response field each `list` operation filters down to the runner's projects. */
const LIST_FILTERS: { readonly [type: string]: string } = {
  'data:list_projects': 'projects',
  'data:search_threads': 'results',
  'data:watcher_list_pending': 'watchers',
  'data:watcher_list_due': 'watchers',
  'data:watcher_list_by_user': 'watchers',
  'data:job_list_running': 'jobs',
  'data:job_list_by_user': 'jobs',
};

describe('data scope of every runner data operation', () => {
  let db: (typeof import('../../db/index.js'))['db'];

  beforeAll(async () => {
    const { initDatabase } = await import('../../db/index.js');
    await initDatabase({ sqlitePath: ':memory:' });
    const { autoMigrate } = await import('../../db/migrate.js');
    await autoMigrate();
    db = (await import('../../db/index.js')).db;
    resetRunnerScopeCache();
    resetDataScopeCache();
    resetDataOwnershipCache();

    const now = new Date().toISOString();
    seedProject(db, { id: 'p1', userId: OWNER, path: '/p1' });
    seedProject(db, { id: 'p2', userId: OWNER, path: '/p2' });
    seedThread(db, {
      id: 't1',
      projectId: 'p1',
      userId: OWNER,
      externalRequestId: 'ext1',
      sessionId: 's1',
    });
    seedThread(db, { id: 't2', projectId: 'p2', userId: OWNER });
    // In p2 too, and in no sandbox: `t1` and `t2` each have a sandbox runner.
    seedThread(db, { id: 't3', projectId: 'p2', userId: OWNER });
    seedMessage(db, { id: 'm1', threadId: 't1' });
    seedToolCall(db, { id: 'tc1', messageId: 'm1' });
    seedMessageQueue(db, { id: 'q1', threadId: 't1' });
    db.insert(schema.watchers)
      .values({
        id: 'w1',
        threadId: 't1',
        userId: OWNER,
        key: 'pr',
        label: 'l',
        nextWakeAt: 0,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    db.insert(schema.jobs)
      .values({
        id: 'j1',
        threadId: 't1',
        userId: OWNER,
        command: 'true',
        logPath: '/tmp/l',
        exitPath: '/tmp/e',
        startedAt: now,
        updatedAt: now,
      })
      .run();
    db.insert(schema.pendingPermissionRequests)
      .values({
        requestId: 'pr1',
        threadId: 't1',
        runId: 'r',
        transport: 't',
        toolCallId: 'tc',
        toolName: 'Bash',
        createdAt: now,
      })
      .run();

    seedRunner(db, { id: 'general', userId: OWNER, token: 'tok-g', hostname: 'g' });
    seedRunner(db, {
      id: 'elsewhere',
      userId: OWNER,
      token: 'tok-e',
      hostname: 'e',
      role: 'dedicated',
    });
    await setProjectRunner('p2', OWNER, 'elsewhere');
    seedRunner(db, {
      id: 'sandboxOwn',
      userId: OWNER,
      token: 'tok-so',
      hostname: 'so',
      role: 'sandbox',
      threadId: 't1',
    });
    seedRunner(db, {
      id: 'sandboxOther',
      userId: OWNER,
      token: 'tok-sx',
      hostname: 'sx',
      role: 'sandbox',
      threadId: 't2',
    });
    resetRunnerScopeCache();
  });

  afterAll(async () => {
    const { closeDatabase } = await import('../../db/index.js');
    await closeDatabase?.();
  });

  test('the table covers the 106 operations, and no other', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(Object.keys(DATA_OPERATION_SAMPLES).sort());
    expect(Object.keys(DATA_SCOPE_RULES).sort()).toEqual(Object.keys(EXPECTED).sort());
    expect(Object.keys(EXPECTED)).toHaveLength(106);
  });

  for (const type of Object.keys(DATA_OPERATION_SAMPLES)) {
    test(`${type}: rule and answer per runner`, async () => {
      const request = DATA_OPERATION_SAMPLES[type]!.cases[0]!.request;
      const answers: Answer[] = [];
      for (const runnerId of RUNNERS) {
        const decision = await assertRunnerDataScope(runnerId, request);
        answers.push(decision.ok ? 'ok' : decision.reason);
      }
      expect([RULES[type], ...answers]).toEqual([...(EXPECTED[type] ?? [])]);
    });
  }

  test('the thread a code tour is written on or read from is checked like the asking one', async () => {
    for (const type of ['data:upsert_code_tour', 'data:get_code_tour']) {
      const request = { type, threadId: 't1', targetThreadId: 't2', payload: {} };
      const answers: Answer[] = [];
      for (const runnerId of ['general', 'sandboxOwn'] as const) {
        const decision = await assertRunnerDataScope(runnerId, request);
        answers.push(decision.ok ? 'ok' : decision.reason);
      }
      expect(answers).toEqual([
        'project p2 outside runner scope',
        'thread t2 outside sandbox runner scope',
      ]);
    }
  });

  test('each list operation filters its own field, and only list operations filter', async () => {
    const mixed = () => ({
      projects: [{ id: 'p1' }, { id: 'p2' }],
      results: [{ threadId: 't1' }, { threadId: 't3' }],
      watchers: [{ threadId: 't1' }, { threadId: 't3', runnerId: 'elsewhere' }],
      jobs: [{ threadId: 't1' }, { threadId: 't3', runnerId: 'elsewhere' }],
    });
    for (const type of Object.keys(EXPECTED)) {
      const filtered = await filterDataResponse('elsewhere', type, mixed());
      const changed = Object.keys(mixed()).filter((field) => filtered[field].length !== 2);
      expect({ type, changed }).toEqual({
        type,
        changed: LIST_FILTERS[type] ? [LIST_FILTERS[type]] : [],
      });
      if (LIST_FILTERS[type]) {
        expect(JSON.stringify(filtered[LIST_FILTERS[type]])).toMatch(/p2|t3/);
        expect(EXPECTED[type]?.[0]).toBe('list');
      }
    }
  });
});
