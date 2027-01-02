/**
 * The automatic model (openspec `auto-model-routing`): at the start of a turn
 * of a thread set to `auto`, the runner asks the server which Claude model it
 * runs on. The server always answers a model; a runner that gets none in time
 * uses the default one.
 */

import { z } from 'zod';

import { defineDataOperation, returns } from './define.js';
import { id, text } from './fields.js';

export const MODEL_ROUTE_OPERATIONS = [
  defineDataOperation({
    name: 'data:route_model',
    kind: 'routeModel',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ threadId: id, prompt: text }),
    output: returns<{ type: 'data:route_model_response'; model: string }>(),
    toWire: (input) => ({ threadId: input.threadId, prompt: input.prompt }),
    fromWire: (value) => ({ threadId: value.threadId, prompt: value.prompt }),
  }),
] as const;
