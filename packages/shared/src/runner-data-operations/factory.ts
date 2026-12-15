import { z } from 'zod';

import type { JsonFields } from '../json.js';
import { defineDataOperation, returns, type AgentToolAnswer, type Row } from './define.js';
import { id, optionalText, text, threadCommand } from './fields.js';
import type { FromWire, ToWire } from './wire.js';
import { readThreadId, sendInputThreadId } from './wire.js';

const runOfThread = z.object({ threadId: id, runId: id });
const sendRunId: ToWire = (input) => ({ threadId: input.threadId, runId: input.runId });
const readRunId: FromWire = (value) => ({ threadId: value.threadId, runId: value.runId });

/**
 * The issue factory from a thread's agent (factory-agent-tools). `refs` ties
 * the request to a thread this runner serves; the handler takes the actor and
 * the project from that thread. Never from a sandbox runner: what runs in a
 * sandbox is readable and steerable by others.
 */
export const FACTORY_OPERATIONS = [
  defineDataOperation({
    name: 'data:factory_list_runs',
    kind: 'factoryListRuns',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: threadCommand,
    output:
      returns<
        AgentToolAnswer<'data:factory_list_runs_response', { factory: boolean; runs: Row[] }>
      >(),
    toWire: sendInputThreadId,
    fromWire: readThreadId,
  }),
  defineDataOperation({
    name: 'data:factory_control_run',
    kind: 'factoryControlRun',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    // An unknown action is refused by the handler, with an answer the agent reads.
    input: z.object({ threadId: id, runId: id, action: text, reason: optionalText }),
    output: returns<AgentToolAnswer<'data:factory_control_run_response', { run: Row }>>(),
    toWire: (input) => {
      const value: JsonFields = {
        threadId: input.threadId,
        runId: input.runId,
        action: input.action,
      };
      // Only a hold carries a reason; proto3 reads a missing one as empty.
      if (input.reason) value.reason = input.reason;
      return value;
    },
    fromWire: (value) => ({
      threadId: value.threadId,
      runId: value.runId,
      action: value.action,
      ...(value.reason && { reason: value.reason }),
    }),
  }),
  defineDataOperation({
    name: 'data:factory_request_approval',
    kind: 'factoryRequestApproval',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: runOfThread,
    output: returns<AgentToolAnswer<'data:factory_request_approval_response'>>(),
    toWire: sendRunId,
    fromWire: readRunId,
  }),
  defineDataOperation({
    name: 'data:factory_get_run',
    kind: 'factoryGetRun',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: runOfThread,
    output: returns<AgentToolAnswer<'data:factory_get_run_response', { run: Row }>>(),
    toWire: sendRunId,
    fromWire: readRunId,
  }),
  // Asked when an agent starts: the factory tools are listed only to a thread
  // whose owner has a factory in its project.
  defineDataOperation({
    name: 'data:factory_status',
    kind: 'factoryStatus',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: threadCommand,
    output: returns<AgentToolAnswer<'data:factory_status_response', { factory: boolean }>>(),
    toWire: sendInputThreadId,
    fromWire: readThreadId,
  }),
  // Issues of the project's repository sent to the owner's factory
  // (`funny_factory_send_issues`), as the Issues tab's send. Without `flowName`
  // the service uses the flow the board picks by default. The count and the
  // flow name are checked by the service, with an answer the agent reads.
  defineDataOperation({
    name: 'data:factory_submit_issues',
    kind: 'factorySubmitIssues',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: z.object({
      threadId: id,
      issueNumbers: z.array(z.number().int()),
      flowName: optionalText,
    }),
    output:
      returns<
        AgentToolAnswer<
          'data:factory_submit_issues_response',
          { accepted: number[]; refused: Row[]; flowName: string }
        >
      >(),
    toWire: (input) => {
      const value: JsonFields = { threadId: input.threadId, issueNumbers: input.issueNumbers };
      // proto3 reads a missing flow as empty: the factory's default.
      if (input.flowName) value.flowName = input.flowName;
      return value;
    },
    fromWire: (value) => ({
      threadId: value.threadId,
      // proto3 drops an empty list; the service refuses a send of none.
      issueNumbers: Array.isArray(value.issueNumbers) ? value.issueNumbers : [],
      ...(value.flowName && { flowName: value.flowName }),
    }),
  }),
] as const;
