/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: handler
 * @domain layer: application
 *
 * Executors for the runner → server data messages of the `funny` MCP thread
 * tools, part of the dispatch table in `data-message-handlers.ts`: a message to
 * another thread of the owner (`funny_send_to_thread`) and a kanban stage move
 * (`funny_thread_set_stage`), the removal of a queued message
 * (`funny_remove_queued_message`), and a read of the owner's settings
 * (`funny_settings_get`). Each service takes the owner from the sending
 * thread's row and decides every refusal. Also the title a runner generated for
 * a new thread.
 */

import { repos } from '../db/repos.js';
import { relayToThreadStream, relayToUser } from './browser-events.js';
import type { DataOperationHandlers } from './data-message-handler-types.js';

export const THREAD_TOOL_DATA_HANDLERS = {
  // A message to another thread of the owner (thread-to-thread-messages). The
  // service takes the sender and the owner from the thread's row; a refusal is
  // an answer the agent reads.
  'data:send_to_thread': async ({ runnerId, ownerId, input }) => {
    const type = 'data:send_to_thread_response';
    const { threadMessageMode, threadMessages } = await import('./thread-messages/index.js');
    const { service, delivery } = threadMessages();
    const sent = await service
      .send({
        runnerId,
        runnerOwnerId: ownerId,
        fromThreadId: input.threadId,
        target: input.target,
        content: input.content,
        chainDepth: input.chainDepth ?? 1,
        mode: input.mode,
      })
      // The service refused an unknown mode.
      .andThen((record) => delivery.accepted(record, threadMessageMode(input.mode) ?? 'queue'));
    if (sent.isErr()) return { type, error: sent.error.kind, message: sent.error.message };
    const { record, outcome } = sent.value;
    return {
      type,
      id: record.id,
      state: record.state,
      toThreadId: record.toThreadId,
      ...(outcome ? { outcome } : null),
      ...(record.failure ? { failure: record.failure } : null),
    };
  },
  // An agent moves another thread of its owner to a kanban stage
  // (funny_thread_set_stage). A refusal is an answer the agent reads.
  'data:set_thread_stage': async ({ runnerId, ownerId, input }) => {
    const type = 'data:set_thread_stage_response';
    const { setThreadStageForAgent } = await import('./agent-thread-stage.js');
    const moved = await setThreadStageForAgent({
      runnerId,
      runnerOwnerId: ownerId,
      threadId: input.threadId,
      target: input.target,
      stage: input.stage,
    });
    return moved.isOk()
      ? { type, ...moved.value }
      : { type, error: moved.error.kind, message: moved.error.message };
  },
  // An agent removes a message from the queue of a thread of its owner
  // (funny_remove_queued_message). A refusal is an answer the agent reads.
  'data:remove_queued_message': async ({ runnerId, ownerId, input }) => {
    const type = 'data:remove_queued_message_response';
    const { removeQueuedMessageForAgent } = await import('./agent-thread-queue.js');
    const removed = await removeQueuedMessageForAgent({
      ...input,
      runnerId,
      runnerOwnerId: ownerId,
    });
    return removed.isOk()
      ? { type, ...removed.value }
      : { type, error: removed.error.kind, message: removed.error.message };
  },
  // An agent reads its owner's settings (funny_settings_get): an allowlist,
  // credentials only as configured or not. A refusal is an answer the agent reads.
  'data:get_settings': async ({ runnerId, ownerId, input }) => {
    const type = 'data:get_settings_response';
    const { agentSettings } = await import('./agent-settings/index.js');
    const read = await agentSettings()({
      runnerId,
      runnerOwnerId: ownerId,
      threadId: input.threadId,
    });
    return read.isOk()
      ? { type, settings: read.value }
      : { type, error: read.error.kind, message: read.error.message };
  },
  // Written only while the title is still the one the runner read, so a rename
  // made while the model ran is kept.
  'data:set_generated_title': async ({ ownerId, input }) => {
    const { threadId, expectedTitle, title } = input;
    const applied = await repos.threads().replaceTitle(threadId, expectedTitle, title);
    if (applied) {
      const event = { type: 'thread:updated', threadId, data: { title } };
      relayToUser(ownerId, event);
      relayToThreadStream(threadId, event);
    }
    return { type: 'data:set_generated_title_response', applied };
  },
} satisfies Partial<DataOperationHandlers>;
