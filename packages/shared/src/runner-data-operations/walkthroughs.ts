/**
 * Review walkthroughs: a thread's agent saves or reads the thread's native
 * code/PR review walkthrough via the runner's `funny-walkthrough` command.
 * The server validates the document, persists it, appends a timeline card, and
 * broadcasts `walkthrough:updated` to connected clients.
 */

import { z } from 'zod';

import { defineDataOperation, returns, type AgentToolAnswer } from './define.js';
import { id, text } from './fields.js';

export interface WalkthroughSummaryValue {
  id: string;
  title: string;
  version: number;
  stepCount: number;
  riskCount: number;
  fileCount: number;
  checkedStepCount: number;
  checkedFileCount: number;
}

export const WALKTHROUGH_OPERATIONS = [
  defineDataOperation({
    name: 'data:upsert_walkthrough',
    kind: 'upsertWalkthrough',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ threadId: id, documentJson: text }),
    output: returns<
      AgentToolAnswer<
        'data:upsert_walkthrough_response',
        {
          id: string;
          title: string;
          version: number;
          stepCount: number;
          riskCount: number;
          fileCount: number;
        }
      >
    >(),
    toWire: (input) => ({
      threadId: input.threadId,
      documentJson: input.documentJson,
    }),
    fromWire: (value) => ({
      threadId: value.threadId,
      documentJson: value.documentJson,
    }),
  }),
  defineDataOperation({
    name: 'data:get_walkthrough',
    kind: 'getWalkthrough',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ threadId: id }),
    output:
      returns<
        AgentToolAnswer<
          'data:get_walkthrough_response',
          { walkthrough: WalkthroughSummaryValue | null }
        >
      >(),
    toWire: (input) => ({ threadId: input.threadId }),
    fromWire: (value) => ({ threadId: value.threadId }),
  }),
] as const;
