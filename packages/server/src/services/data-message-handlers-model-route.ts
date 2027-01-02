/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: supporting
 * @domain type: handler
 * @domain layer: application
 *
 * Executor for the runner's question which model a turn of a thread set to
 * `auto` runs on, part of the dispatch table in `data-message-handlers.ts`.
 */
import { relayToThreadStream, relayToUser } from './browser-events.js';
import type { DataOperationHandlers } from './data-message-handler-types.js';
import { chooseThreadModel, recordRoutedModel } from './model-router/index.js';

export const MODEL_ROUTE_DATA_HANDLERS = {
  'data:route_model': async ({ ownerId, input: { threadId, prompt } }) => {
    const model = await chooseThreadModel(threadId, prompt);
    if (await recordRoutedModel(threadId, model)) {
      const event = { type: 'thread:updated', threadId, data: { routedModel: model } };
      relayToUser(ownerId, event);
      relayToThreadStream(threadId, event);
    }
    return { type: 'data:route_model_response', model };
  },
} satisfies Partial<DataOperationHandlers>;
