/**
 * @domain subdomain: Code Tours
 * @domain subdomain-type: supporting
 * @domain type: handler
 * @domain layer: application
 *
 * Executors for runner → server data messages about code tours
 * (`funny-tour`), part of the dispatch table in `data-message-handlers.ts`.
 */

import { codeTourService } from './code-tours/index.js';
import type { DataOperationHandlers } from './data-message-handler-types.js';

export const CODE_TOUR_DATA_HANDLERS = {
  'data:upsert_code_tour': async ({ ownerId, input }) => {
    const type = 'data:upsert_code_tour_response';
    const targetThreadId = input.targetThreadId || input.threadId;
    const saved = await codeTourService.upsertFromAgent(
      ownerId,
      targetThreadId,
      input.documentJson,
    );
    return saved.isOk()
      ? { type, ...saved.value }
      : { type, error: saved.error.kind, message: saved.error.message };
  },
  'data:get_code_tour': async ({ ownerId, input }) => {
    const type = 'data:get_code_tour_response';
    const targetThreadId = input.targetThreadId || input.threadId;
    const got = await codeTourService.getFromAgent(ownerId, targetThreadId);
    return got.isOk()
      ? { type, codeTour: got.value }
      : { type, error: got.error.kind, message: got.error.message };
  },
} satisfies Partial<DataOperationHandlers>;
