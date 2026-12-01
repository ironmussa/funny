import { z } from 'zod';

import type { JsonFields } from '../json.js';
import { defineDataOperation, returns, type AgentToolAnswer, type Row } from './define.js';
import { id, optionalText, struct, text, threadCommand } from './fields.js';
import { decodeStruct } from './struct-codec.js';
import type { FromWire, ToWire } from './wire.js';
import { readThreadId, sendInputThreadId } from './wire.js';

const automationOfThread = z.object({ threadId: id, automationId: id });
const sendAutomationId: ToWire = (input) => ({
  threadId: input.threadId,
  automationId: input.automationId,
});
const readAutomationId: FromWire = (value) => ({
  threadId: value.threadId,
  automationId: value.automationId,
});

/**
 * Automations from a thread's agent (automation-agent-tools). `refs` ties the
 * request to a thread this runner serves; the handler takes the actor and the
 * project from that thread. Never from a sandbox runner.
 */
export const AUTOMATION_OPERATIONS = [
  defineDataOperation({
    name: 'data:automation_list',
    kind: 'automationList',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: threadCommand,
    output: returns<AgentToolAnswer<'data:automation_list_response', { automations: Row[] }>>(),
    toWire: sendInputThreadId,
    fromWire: readThreadId,
  }),
  defineDataOperation({
    name: 'data:automation_create',
    kind: 'automationCreate',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    // The handler checks the fields and answers what is wrong with them.
    input: z.object({
      threadId: id,
      name: text,
      prompt: text,
      schedule: text,
      model: optionalText,
      permissionMode: optionalText,
    }),
    output: returns<AgentToolAnswer<'data:automation_create_response', { automation: Row }>>(),
    toWire: (input) => {
      const value: JsonFields = {
        threadId: input.threadId,
        name: input.name,
        prompt: input.prompt,
        schedule: input.schedule,
      };
      if (input.model !== undefined) value.model = input.model;
      if (input.permissionMode !== undefined) value.permissionMode = input.permissionMode;
      return value;
    },
    fromWire: (value) => ({
      threadId: value.threadId,
      name: value.name,
      prompt: value.prompt,
      schedule: value.schedule,
      ...(value.model !== undefined && { model: value.model }),
      ...(value.permissionMode !== undefined && { permissionMode: value.permissionMode }),
    }),
  }),
  defineDataOperation({
    name: 'data:automation_update',
    kind: 'automationUpdate',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: z.object({ threadId: id, automationId: id, patch: struct }),
    output: returns<AgentToolAnswer<'data:automation_update_response', { automation: Row }>>(),
    toWire: (input) => ({
      threadId: input.threadId,
      automationId: input.automationId,
      patch: input.patch,
    }),
    fromWire: (value) => ({
      threadId: value.threadId,
      automationId: value.automationId,
      patch: decodeStruct(value.patch),
    }),
  }),
  defineDataOperation({
    name: 'data:automation_delete',
    kind: 'automationDelete',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: automationOfThread,
    output: returns<AgentToolAnswer<'data:automation_delete_response'>>(),
    toWire: sendAutomationId,
    fromWire: readAutomationId,
  }),
  defineDataOperation({
    name: 'data:automation_trigger',
    kind: 'automationTrigger',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: automationOfThread,
    output: returns<AgentToolAnswer<'data:automation_trigger_response'>>(),
    toWire: sendAutomationId,
    fromWire: readAutomationId,
  }),
] as const;
