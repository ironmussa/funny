/**
 * Code tours: a thread's agent saves or reads the thread's native
 * code/PR code tour via the runner's `funny-tour` command.
 * The server validates the document, persists it, appends a timeline card, and
 * broadcasts `code_tour:updated` to connected clients.
 */

import { z } from 'zod';

import { defineDataOperation, returns, type AgentToolAnswer } from './define.js';
import { id, text } from './fields.js';

export interface CodeTourSummaryValue {
  id: string;
  title: string;
  version: number;
  stepCount: number;
  riskCount: number;
  fileCount: number;
  checkedStepCount: number;
  checkedFileCount: number;
}

export const CODE_TOUR_OPERATIONS = [
  defineDataOperation({
    name: 'data:upsert_code_tour',
    kind: 'upsertCodeTour',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ threadId: id, documentJson: text }),
    output: returns<
      AgentToolAnswer<
        'data:upsert_code_tour_response',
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
    name: 'data:get_code_tour',
    kind: 'getCodeTour',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ threadId: id }),
    output:
      returns<
        AgentToolAnswer<'data:get_code_tour_response', { codeTour: CodeTourSummaryValue | null }>
      >(),
    toWire: (input) => ({ threadId: input.threadId }),
    fromWire: (value) => ({ threadId: value.threadId }),
  }),
] as const;
