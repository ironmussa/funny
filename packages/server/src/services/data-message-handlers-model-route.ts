/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: supporting
 * @domain type: handler
 * @domain layer: application
 *
 * Executor for the runner's question which provider and model a turn of a
 * thread set to the automatic model runs on, part of the dispatch table in
 * `data-message-handlers.ts`.
 */
import { relayToThreadStream, relayToUser } from './browser-events.js';
import type { DataOperationHandlers } from './data-message-handler-types.js';
import { chooseThreadModel } from './model-router/index.js';

export const MODEL_ROUTE_DATA_HANDLERS = {
  'data:route_model': async ({ ownerId, input }) => {
    const { threadId } = input;
    const { provider, model, messageId, level } = await chooseThreadModel(input);
    const data = messageId ? { provider, routedModel: model } : { provider };
    const event = { type: 'thread:updated', threadId, data };
    relayToUser(ownerId, event);
    relayToThreadStream(threadId, event);
    return { type: 'data:route_model_response', provider, model, level };
  },
} satisfies Partial<DataOperationHandlers>;
