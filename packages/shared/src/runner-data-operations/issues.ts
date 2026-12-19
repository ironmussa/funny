import { z } from 'zod';

import type { JsonFields } from '../json.js';
import { defineDataOperation, returns, type AgentToolAnswer, type Row } from './define.js';
import { id, optionalText, struct, text } from './fields.js';
import { decodeStruct } from './struct-codec.js';

const issueNumber = z.number().int();
const labels = z.array(z.string());
/** proto3 drops an empty list and a zero number: read back as `[]` and `0`. */
const wireLabels = z.array(z.string()).catch([]);
const wireNumber = z.number().catch(0);
const listOf = wireLabels.parse.bind(wireLabels);
const numberOf = wireNumber.parse.bind(wireNumber);

/**
 * The issues of a thread's project, from its agent (project-orchestrator-tools).
 * `refs` ties the request to a thread this runner serves; the handler takes
 * the actor, the project and the repository from that thread and decides every
 * refusal. Never from a sandbox runner: what runs in a sandbox is readable and
 * steerable by others, and issue text is written outside funny.
 */
export const ISSUE_OPERATIONS = [
  defineDataOperation({
    name: 'data:issue_list',
    kind: 'issueList',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: z.object({
      threadId: id,
      state: text,
      labels,
      cursor: text,
      limit: z.number().int().nonnegative(),
    }),
    output: returns<
      AgentToolAnswer<
        'data:issue_list_response',
        {
          issues: Row[];
          nextCursor: string | null;
          blockersAvailable: boolean;
          factory: boolean;
        }
      >
    >(),
    toWire: (input) => {
      const value: JsonFields = { threadId: input.threadId, labels: input.labels };
      if (input.state) value.state = input.state;
      if (input.cursor) value.cursor = input.cursor;
      if (input.limit) value.limit = input.limit;
      return value;
    },
    fromWire: (value) => ({
      threadId: value.threadId,
      state: value.state ?? '',
      labels: listOf(value.labels),
      cursor: value.cursor ?? '',
      limit: numberOf(value.limit),
    }),
  }),
  defineDataOperation({
    name: 'data:issue_read',
    kind: 'issueRead',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: z.object({ threadId: id, issueNumber }),
    output: returns<AgentToolAnswer<'data:issue_read_response', { issue: Row }>>(),
    toWire: (input) => ({ threadId: input.threadId, issueNumber: input.issueNumber }),
    fromWire: (value) => ({ threadId: value.threadId, issueNumber: numberOf(value.issueNumber) }),
  }),
  defineDataOperation({
    name: 'data:issue_create',
    kind: 'issueCreate',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: z.object({
      threadId: id,
      title: text,
      body: text,
      labels,
      findingId: optionalText,
    }),
    output:
      returns<
        AgentToolAnswer<
          'data:issue_create_response',
          { number: number; url: string; alreadyOpened?: boolean }
        >
      >(),
    toWire: (input) => {
      const value: JsonFields = {
        threadId: input.threadId,
        title: input.title,
        body: input.body,
        labels: input.labels,
      };
      if (input.findingId) value.findingId = input.findingId;
      return value;
    },
    fromWire: (value) => ({
      threadId: value.threadId,
      title: value.title ?? '',
      body: value.body ?? '',
      labels: listOf(value.labels),
      ...(value.findingId && { findingId: value.findingId }),
    }),
  }),
  defineDataOperation({
    name: 'data:issue_comment',
    kind: 'issueComment',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: z.object({ threadId: id, issueNumber, body: text }),
    output: returns<AgentToolAnswer<'data:issue_comment_response', { issueNumber: number }>>(),
    toWire: (input) => ({
      threadId: input.threadId,
      issueNumber: input.issueNumber,
      body: input.body,
    }),
    fromWire: (value) => ({
      threadId: value.threadId,
      issueNumber: numberOf(value.issueNumber),
      body: value.body ?? '',
    }),
  }),
  defineDataOperation({
    name: 'data:issue_update',
    kind: 'issueUpdate',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    // The changes are checked by the handler, with an answer the agent reads.
    input: z.object({ threadId: id, issueNumber, changes: struct }),
    output:
      returns<
        AgentToolAnswer<'data:issue_update_response', { issueNumber: number; applied: string[] }>
      >(),
    toWire: (input) => ({
      threadId: input.threadId,
      issueNumber: input.issueNumber,
      changes: input.changes,
    }),
    fromWire: (value) => ({
      threadId: value.threadId,
      issueNumber: numberOf(value.issueNumber),
      changes: decodeStruct(value.changes),
    }),
  }),
] as const;
