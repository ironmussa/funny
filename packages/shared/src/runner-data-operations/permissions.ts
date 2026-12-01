import { z } from 'zod';

import { defineDataOperation, returns, type DataAck, type Row } from './define.js';
import { id, optionalText, principal, struct, text } from './fields.js';
import { decodeStruct } from './struct-codec.js';
import { readRulePayload, sendPayload } from './wire.js';

export const PERMISSION_OPERATIONS = [
  defineDataOperation({
    name: 'data:create_pending_permission_request',
    kind: 'createPendingPermission',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({ payload: struct }),
    output: returns<DataAck>(),
    toWire: (_input, payload) => ({ permission: payload }),
    fromWire: (value) => ({ payload: decodeStruct(value.permission) }),
  }),
  defineDataOperation({
    name: 'data:resolve_pending_permission_request',
    kind: 'resolvePendingPermission',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({ payload: z.object({ requestId: id, decision: id }) }),
    output: returns<DataAck>(),
    toWire: (_input, payload) => ({
      permissionRequestId: payload.requestId,
      decision: payload.decision,
    }),
    fromWire: (value) => ({
      payload: { requestId: value.permissionRequestId, decision: value.decision },
    }),
  }),
  defineDataOperation({
    name: 'data:expire_pending_permission_request',
    kind: 'expirePendingPermission',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({ payload: z.object({ requestId: id }) }),
    output: returns<DataAck>(),
    toWire: (_input, payload) => ({ permissionRequestId: payload.requestId }),
    fromWire: (value) => ({ payload: { requestId: value.permissionRequestId } }),
  }),
  // The durable rules belong to the runner's user: the wire carries no user
  // id (a caller's is dropped), and the server adds the principal's.
  defineDataOperation({
    name: 'data:create_permission_rule',
    kind: 'createPermissionRule',
    scope: 'user',
    sandbox: 'allowed',
    persistent: true,
    input: z.object({
      payload: z.object({
        projectPath: id,
        toolName: id,
        pattern: optionalText,
        decision: id,
        userId: principal,
      }),
    }),
    output: returns<{ type: 'data:create_permission_rule_response'; rule: Row }>(),
    toWire: sendPayload,
    wireFields: (value) => ({
      projectPath: value.projectPath,
      toolName: value.toolName,
      pattern: value.pattern ?? undefined,
      decision: value.decision,
    }),
    fromWire: readRulePayload,
  }),
  defineDataOperation({
    name: 'data:find_permission_rule',
    kind: 'findPermissionRule',
    scope: 'user',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({
      payload: z.object({
        projectPath: text,
        toolName: text,
        toolInput: optionalText,
        userId: principal,
      }),
    }),
    output: returns<{ type: 'data:find_permission_rule_response'; rule: Row | null }>(),
    toWire: sendPayload,
    wireFields: (value) => ({
      projectPath: value.projectPath,
      toolName: value.toolName,
      toolInput: value.toolInput ?? undefined,
    }),
    fromWire: readRulePayload,
  }),
  defineDataOperation({
    name: 'data:list_permission_rules',
    kind: 'listPermissionRules',
    scope: 'user',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ payload: z.object({ projectPath: optionalText, userId: principal }) }),
    output: returns<{ type: 'data:list_permission_rules_response'; rules: Row[] }>(),
    toWire: sendPayload,
    wireFields: (value) => ({ projectPath: value.projectPath ?? undefined }),
    fromWire: readRulePayload,
  }),
] as const;
