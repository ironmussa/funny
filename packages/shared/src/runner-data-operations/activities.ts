import { z } from 'zod';

import { defineDataOperation, returns, type DataRefusal } from './define.js';
import { id, struct } from './fields.js';
import { decodeStruct } from './struct-codec.js';
import { readIdPatchPayload } from './wire.js';

/**
 * Background activities (track-background-activities). The server takes the
 * user and the runner from the session, never from the payload.
 */
export const ACTIVITY_OPERATIONS = [
  // An activity with neither a thread nor a project is projectless work, which
  // the scope guard decides from the request (`isProjectlessWork`).
  defineDataOperation({
    name: 'data:activity_start',
    kind: 'activityStart',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({ payload: struct }),
    output: returns<
      { type: 'data:activity_start_response'; ok: true; applied: boolean } | DataRefusal
    >(),
    toWire: (_input, payload) => ({ activity: payload }),
    fromWire: (value) => ({ payload: decodeStruct(value.activity) }),
  }),
  // Only the row's own runner can write it (compare-and-set on runner_id).
  defineDataOperation({
    name: 'data:activity_update',
    kind: 'activityUpdate',
    scope: 'user',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({ payload: z.object({ id, patch: struct }) }),
    output: returns<
      { type: 'data:activity_update_response'; ok: true; applied: boolean } | DataRefusal
    >(),
    toWire: (_input, payload) => ({ activityId: payload.id, patch: payload.patch }),
    fromWire: readIdPatchPayload('activityId'),
  }),
  // Touches only the calling runner's rows.
  defineDataOperation({
    name: 'data:activity_reconcile',
    kind: 'activityReconcile',
    scope: 'user',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({ payload: z.object({ liveIds: z.array(z.string()) }) }),
    output: returns<{ type: 'data:activity_reconcile_response'; ok: true; interrupted: number }>(),
    toWire: (_input, payload) => ({ liveActivityIds: payload.liveIds ?? [] }),
    // proto3 sends no field for an empty list.
    fromWire: (value) => ({
      payload: { liveIds: Array.isArray(value.liveActivityIds) ? value.liveActivityIds : [] },
    }),
  }),
] as const;
