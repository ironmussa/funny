/**
 * What the server and the model router's child process say to each other
 * (openspec `auto-model-routing`). Both ends parse it: the child is a separate
 * program and may be one of another build.
 */
import { z } from 'zod';

const textPart = z.object({ type: z.literal('text'), text: z.string() });
const toolCallPart = z.object({
  type: z.literal('tool_call'),
  id: z.string(),
  name: z.string(),
  arguments: z.record(z.string(), z.json()),
});
const toolResultPart = z.object({
  type: z.literal('tool_result'),
  tool_call_id: z.string(),
  content: z.array(textPart),
  is_error: z.boolean(),
});

/** One message of the conversation, in Switchyard's format. */
const routingMessageSchema = z.object({
  role: z.enum(['user', 'assistant', 'tool']),
  content: z.array(z.union([textPart, toolCallPart, toolResultPart])),
});

export const routeRequestSchema = z.object({
  id: z.number().int(),
  /** The message the turn starts with, which the classifier scores. */
  prompt: z.string(),
  /** What the agent did before it, oldest first, ending in the prompt. */
  messages: z.array(routingMessageSchema),
  /** The thread already runs on the capable tier, and stays there. */
  pinned: z.boolean(),
});

const engineTierSchema = z.enum(['capable', 'efficient']);

const engineVerdictSchema = z.object({
  tier: engineTierSchema,
  /** The classifier's calibrated score: 0 trivial, 1 hard. */
  difficulty: z.number().min(0).max(1),
});

export const workerMessageSchema = z.union([
  z.object({ kind: z.literal('ready') }),
  z.object({ kind: z.literal('failed'), message: z.string() }),
  z.object({ kind: z.literal('verdict'), id: z.number().int(), verdict: engineVerdictSchema }),
  z.object({ kind: z.literal('refused'), id: z.number().int(), message: z.string() }),
]);

export type RoutingMessage = z.infer<typeof routingMessageSchema>;
export type RouteRequest = z.infer<typeof routeRequestSchema>;
export type EngineVerdict = z.infer<typeof engineVerdictSchema>;
export type WorkerMessage = z.infer<typeof workerMessageSchema>;
