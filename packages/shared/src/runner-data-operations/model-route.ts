/**
 * The automatic model (openspec `auto-model-routing`): at the start of a turn
 * of a thread set to it, the runner says which providers can run the turn and
 * asks the server which one, and which of its models, it runs on, with what its
 * own judge said of the message (`contracts/auto-model-judge.ts`). The server
 * always answers; a runner that gets nothing in time uses a default model.
 */

import { z } from 'zod';

import { judgeVerdictSchema } from '../contracts/auto-model-judge.js';
import type { AutoModelLevel, ModelChoice } from '../contracts/auto-model.js';
import { defineDataOperation, returns } from './define.js';
import { id, text } from './fields.js';

/** proto3 drops an empty list and a `false`, so an absent one reads as that. */
const names = z.array(z.string()).default([]);

export const MODEL_ROUTE_OPERATIONS = [
  defineDataOperation({
    name: 'data:route_model',
    kind: 'routeModel',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({
      threadId: id,
      prompt: text,
      /** The providers that can run this turn on the runner, under the thread's limits. */
      providers: names,
      /** Claude models the runner's Claude Code is too old for. */
      unavailableModels: names,
      /** The start goes on with the thread's last turn and keeps its choice. */
      sameTurn: z.boolean().default(false),
      /** What the runner's judge said; one this server does not understand counts as none. */
      verdict: judgeVerdictSchema.optional().catch(undefined),
    }),
    /** `level` is absent for a start that goes on with a turn. */
    output: returns<{ type: 'data:route_model_response'; level?: AutoModelLevel } & ModelChoice>(),
    toWire: ({ threadId, prompt, providers, unavailableModels, sameTurn, verdict }) => ({
      threadId,
      prompt,
      providers,
      unavailableModels,
      sameTurn,
      verdict,
    }),
    fromWire: ({ threadId, prompt, providers, unavailableModels, sameTurn, verdict }) => ({
      threadId,
      prompt,
      providers,
      unavailableModels,
      sameTurn,
      verdict,
    }),
  }),
] as const;
