/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: handler
 * @domain layer: application
 *
 * Executor for the runner → server data message that starts a thread in
 * another project of the thread's owner, or in a sandbox, part of the dispatch table in
 * `data-message-handlers.ts`. `spawnThreadInProject` takes the owner from the
 * thread row and decides every refusal.
 */

import { spawnThreadInProject } from './agent-spawn-thread.js';
import type { DataOperationHandlers } from './data-message-handler-types.js';

export const SPAWN_THREAD_DATA_HANDLERS = {
  // An agent starts a thread in another project of its owner, or a sandbox thread
  // (agent-spawn-thread). The service takes the owner from the thread's row and
  // decides every refusal; a refusal is an answer the agent reads.
  'data:spawn_thread': async ({ runnerId, ownerId, input }) => {
    const type = 'data:spawn_thread_response';
    const spawned = await spawnThreadInProject({
      runnerId,
      runnerOwnerId: ownerId,
      threadId: input.threadId,
      project: input.project,
      title: input.title,
      prompt: input.prompt,
      mode: input.mode,
      model: input.model,
    });
    return spawned.isOk()
      ? { type, ...spawned.value }
      : { type, error: spawned.error.kind, message: spawned.error.message };
  },
} satisfies Partial<DataOperationHandlers>;
