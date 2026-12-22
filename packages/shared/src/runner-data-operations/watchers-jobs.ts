import { z } from 'zod';

import { isJobId, isJobPid } from '../job-kinds.js';
import type { JsonFields } from '../json.js';
import { defineDataOperation, returns, type Row } from './define.js';
import { id, noFields, principal, struct, text } from './fields.js';
import { decodeStruct } from './struct-codec.js';
import {
  readEmptyPayload,
  readIdPatchPayload,
  readPrincipalPayload,
  readThreadIdPayload,
  readThreadRowPayload,
  sendNothing,
  sendPayload,
  sendPayloadThreadId,
} from './wire.js';

const rowInsert = z.object({ payload: z.object({ threadId: id, row: struct }) });
/**
 * A job as a runner inserts it. The server replaces `userId` with the runner's owner; `logPath` / `exitPath`
 * are shown, and no runner opens them (`runtime/services/job-files.ts`).
 */
const jobRow = z.object({
  id: z.string().refine(isJobId, 'not a job id'),
  threadId: id,
  userId: z.string().optional(),
  command: z.string(),
  cwd: z.string().nullish(),
  label: z.string().nullish(),
  pid: z.number().refine(isJobPid, 'not a job pid').nullish(),
  logPath: z.string(),
  exitPath: z.string(),
  kind: z.enum(['command', 'service', 'agent_task']).optional(),
  status: z.literal('running'),
  exitCode: z.null().optional(),
  startedAt: z.string(),
  updatedAt: z.string(),
});
const jobInsert = z.object({ payload: z.object({ threadId: id, row: jobRow }) });
const byId = z.object({ payload: z.object({ id }) });
const byThread = z.object({ payload: z.object({ threadId: id }) });
const emptyPayload = z.object({ payload: noFields });
const principalPayload = z.object({ payload: z.object({ userId: principal }) });

export const WATCHER_JOB_OPERATIONS = [
  // ── Agent watchers (deferred-wake "snooze") ──────────────────
  defineDataOperation({
    name: 'data:watcher_insert',
    kind: 'watcherInsert',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: rowInsert,
    output: returns<{ type: 'data:watcher_insert_response'; ok: true }>(),
    toWire: (_input, payload) => ({ threadId: payload.threadId, watcher: payload.row }),
    fromWire: readThreadRowPayload('watcher'),
  }),
  defineDataOperation({
    name: 'data:watcher_get',
    kind: 'watcherGet',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: byId,
    output: returns<{ type: 'data:watcher_get_response'; watcher: Row | null }>(),
    toWire: (_input, payload) => ({ watcherId: payload.id }),
    fromWire: (value) => ({ payload: { id: value.watcherId } }),
  }),
  defineDataOperation({
    name: 'data:watcher_get_live_by_thread_key',
    kind: 'watcherGetLiveByThreadKey',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ payload: z.object({ threadId: id, key: text }) }),
    output: returns<{
      type: 'data:watcher_get_live_by_thread_key_response';
      watcher: Row | null;
    }>(),
    toWire: sendPayload,
    fromWire: (value) => ({ payload: { threadId: value.threadId, key: value.key } }),
  }),
  defineDataOperation({
    name: 'data:watcher_list_pending',
    kind: 'watcherListPending',
    scope: 'list',
    sandbox: 'allowed',
    persistent: false,
    input: emptyPayload,
    output: returns<{ type: 'data:watcher_list_pending_response'; watchers: readonly Row[] }>(),
    toWire: sendNothing,
    fromWire: readEmptyPayload,
  }),
  defineDataOperation({
    name: 'data:watcher_list_due',
    kind: 'watcherListDue',
    scope: 'list',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ payload: z.object({ now: z.number() }) }),
    output: returns<{ type: 'data:watcher_list_due_response'; watchers: readonly Row[] }>(),
    // A uint64 travels as a decimal string.
    toWire: (_input, payload) => ({ nowMs: String(payload.now) }),
    fromWire: (value) => ({ payload: { now: Number(value.nowMs) } }),
  }),
  defineDataOperation({
    name: 'data:watcher_list_by_user',
    kind: 'watcherListByUser',
    scope: 'list',
    sandbox: 'allowed',
    persistent: false,
    input: principalPayload,
    output: returns<{ type: 'data:watcher_list_by_user_response'; watchers: readonly Row[] }>(),
    toWire: sendNothing,
    fromWire: readPrincipalPayload,
  }),
  defineDataOperation({
    name: 'data:watcher_update',
    kind: 'watcherUpdate',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({
      payload: z.object({ id, patch: struct, expectedNextWakeAt: z.number().optional() }),
    }),
    output: returns<{ type: 'data:watcher_update_response'; ok: true; applied: boolean }>(),
    toWire: (_input, payload) => {
      const value: JsonFields = { watcherId: payload.id, patch: payload.patch };
      if (payload.expectedNextWakeAt !== undefined) {
        value.expectedNextWakeAtMs = String(payload.expectedNextWakeAt);
      }
      return value;
    },
    fromWire: (value) => ({
      payload: {
        id: value.watcherId,
        patch: decodeStruct(value.patch),
        expectedNextWakeAt:
          value.expectedNextWakeAtMs !== undefined ? Number(value.expectedNextWakeAtMs) : undefined,
      },
    }),
  }),
  defineDataOperation({
    name: 'data:watcher_delete_by_thread',
    kind: 'watcherDeleteByThread',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: byThread,
    output: returns<{ type: 'data:watcher_delete_by_thread_response'; ok: true }>(),
    toWire: sendPayloadThreadId,
    fromWire: readThreadIdPayload,
  }),

  // ── Agent jobs ───────────────────────────────────────────────
  defineDataOperation({
    name: 'data:job_insert',
    kind: 'jobInsert',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: jobInsert,
    output: returns<{ type: 'data:job_insert_response'; ok: true }>(),
    toWire: (_input, payload) => ({ threadId: payload.threadId, job: payload.row }),
    fromWire: readThreadRowPayload('job'),
  }),
  defineDataOperation({
    name: 'data:job_get',
    kind: 'jobGet',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: byId,
    output: returns<{ type: 'data:job_get_response'; job: Row | null }>(),
    toWire: (_input, payload) => ({ jobId: payload.id }),
    fromWire: (value) => ({ payload: { id: value.jobId } }),
  }),
  defineDataOperation({
    name: 'data:job_list_running',
    kind: 'jobListRunning',
    scope: 'list',
    sandbox: 'allowed',
    persistent: false,
    input: emptyPayload,
    output: returns<{ type: 'data:job_list_running_response'; jobs: readonly Row[] }>(),
    toWire: sendNothing,
    fromWire: readEmptyPayload,
  }),
  defineDataOperation({
    name: 'data:job_list_by_user',
    kind: 'jobListByUser',
    scope: 'list',
    sandbox: 'allowed',
    persistent: false,
    input: principalPayload,
    output: returns<{ type: 'data:job_list_by_user_response'; jobs: readonly Row[] }>(),
    toWire: sendNothing,
    fromWire: readPrincipalPayload,
  }),
  defineDataOperation({
    name: 'data:job_update',
    kind: 'jobUpdate',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({ payload: z.object({ id, patch: struct }) }),
    output: returns<{ type: 'data:job_update_response'; ok: true; applied: boolean }>(),
    toWire: (_input, payload) => ({ jobId: payload.id, patch: payload.patch }),
    fromWire: readIdPatchPayload('jobId'),
  }),
  defineDataOperation({
    name: 'data:job_delete_by_thread',
    kind: 'jobDeleteByThread',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: byThread,
    output: returns<{ type: 'data:job_delete_by_thread_response'; ok: true }>(),
    toWire: sendPayloadThreadId,
    fromWire: readThreadIdPayload,
  }),
] as const;
