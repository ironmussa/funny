/**
 * @domain subdomain: Projects
 * @domain subdomain-type: supporting
 * @domain type: handler
 * @domain layer: application
 *
 * Executors for runner → server data messages about secret requests
 * and about deleting a project secret (openspec agent-secret-requests), part of the dispatch table in
 * `data-message-handlers.ts`.
 */

import type { DataOperationHandlers } from './data-message-handler-types.js';

export const SECRET_REQUEST_DATA_HANDLERS = {
  // Secret requests (agent-secret-requests). Data scope checked the runner may
  // serve the thread's project; the service adds that it is the thread owner's
  // runner or the thread's own sandbox. A refusal is an answer the agent reads.
  'data:secret_request_create': async ({ runnerId, ownerId, input }) => {
    const type = 'data:secret_request_create_response';
    const { secretRequests, isExistingFile, fileExpiresAt } =
      await import('./secret-requests/index.js');
    const created = await secretRequests().create({
      threadId: input.threadId,
      runnerId,
      runnerOwnerId: ownerId,
      name: input.name,
      reason: input.reason,
      delivery: input.delivery,
    });
    if (created.isErr()) {
      return { type, error: created.error.kind, message: created.error.message };
    }
    const row = created.value;
    // A live file the owner already gave: no card, the agent is told where it is.
    if (isExistingFile(row)) {
      return {
        type,
        id: row.id,
        name: row.name,
        delivery: row.delivery,
        expiresAt: fileExpiresAt(row) ?? row.expiresAt,
        existing: row.state === 'saved' ? ('saved' as const) : ('delivered' as const),
      };
    }
    return { type, id: row.id, name: row.name, delivery: row.delivery, expiresAt: row.expiresAt };
  },
  // An agent asks its owner to delete a project secret (funny_delete_secret):
  // the owner approves on a card. The service decides every refusal.
  'data:request_secret_deletion': async ({ runnerId, ownerId, input }) => {
    const type = 'data:request_secret_deletion_response';
    const { requestSecretDeletionForAgent } = await import('./agent-secret-deletion.js');
    const asked = await requestSecretDeletionForAgent({
      threadId: input.threadId,
      runnerId,
      runnerOwnerId: ownerId,
      name: input.name,
      scope: input.scope,
      reason: input.reason,
    });
    return asked.isOk()
      ? { type, ...asked.value }
      : { type, error: asked.error.kind, message: asked.error.message };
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
