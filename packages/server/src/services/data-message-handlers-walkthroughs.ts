/**
 * @domain subdomain: Review Walkthroughs
 * @domain subdomain-type: supporting
 * @domain type: handler
 * @domain layer: application
 *
 * Executors for runner → server data messages about review walkthroughs
 * (`funny-walkthrough`), part of the dispatch table in `data-message-handlers.ts`.
 */

import type { DataOperationHandlers } from './data-message-handler-types.js';
import { walkthroughService } from './walkthroughs/index.js';

export const WALKTHROUGH_DATA_HANDLERS = {
  'data:upsert_walkthrough': async ({ ownerId, input }) => {
    const type = 'data:upsert_walkthrough_response';
    const saved = await walkthroughService.upsertFromAgent(
      ownerId,
      input.threadId,
      input.documentJson,
    );
    return saved.isOk()
      ? { type, ...saved.value }
      : { type, error: saved.error.kind, message: saved.error.message };
  },
  'data:get_walkthrough': async ({ ownerId, input }) => {
    const type = 'data:get_walkthrough_response';
    const got = await walkthroughService.getFromAgent(ownerId, input.threadId);
    return got.isOk()
      ? { type, walkthrough: got.value }
      : { type, error: got.error.kind, message: got.error.message };
  },
} satisfies Partial<DataOperationHandlers>;
