/**
 * @domain subdomain: Projects
 * @domain subdomain-type: supporting
 * @domain type: handler
 * @domain layer: application
 *
 * Executors for runner → server data messages about secret requests
 * (openspec agent-secret-requests), part of the dispatch table in
 * `data-message-handlers.ts`.
 */

import type { DataOperationHandlers } from './data-message-handler-types.js';

export const SECRET_REQUEST_DATA_HANDLERS = {
  // Secret requests (agent-secret-requests). Data scope checked the runner may
  // serve the thread's project; the service adds that it is the thread owner's
  // runner or the thread's own sandbox. A refusal is an answer the agent reads.
  'data:secret_request_create': async ({ runnerId, ownerId, input }) => {
    const type = 'data:secret_request_create_response';
    const { secretRequests } = await import('./secret-requests/index.js');
    const created = await secretRequests().create({
      threadId: input.threadId,
      runnerId,
      runnerOwnerId: ownerId,
      name: input.name,
      reason: input.reason,
      delivery: input.delivery,
    });
    return created.isOk()
      ? {
          type,
          id: created.value.id,
          name: created.value.name,
          delivery: created.value.delivery,
          expiresAt: created.value.expiresAt,
        }
      : { type, error: created.error.kind, message: created.error.message };
  },
  'data:secret_files_take': async ({ runnerId, ownerId, input }) => {
    const type = 'data:secret_files_take_response';
    const { secretRequests } = await import('./secret-requests/index.js');
    const taken = await secretRequests().takeFiles({
      threadId: input.threadId,
      runnerId,
      runnerOwnerId: ownerId,
    });
    return taken.isOk()
      ? { type, files: taken.value }
      : { type, error: taken.error.kind, message: taken.error.message };
  },
} satisfies Partial<DataOperationHandlers>;
