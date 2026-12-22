/**
 * Messages other threads sent to one of the caller's threads (openspec
 * thread-to-thread-messages), for the `threadMessages` tRPC router. The
 * procedure authorized `owner` on the receiving thread; the delivery service
 * checks the message belongs to it.
 */

import { failure, type ApiFailure, type ThreadMessagesPort } from '@funny/api';

import { log } from '../../lib/logger.js';
import { threadMessages, type ThreadMessageError } from '../../services/thread-messages/index.js';
import type { ThreadMessageDeliveryService } from '../../services/thread-messages/thread-message-delivery.js';

function messageFailure(error: ThreadMessageError): ApiFailure {
  if (error.kind === 'storage') {
    log.error('Thread messages storage failure', {
      namespace: 'thread-messages',
      error: error.message,
    });
    return failure(500, 'Internal error');
  }
  return failure(error.kind === 'not-found' ? 404 : 409, error.message);
}

function createThreadMessagesPort(
  delivery: () => ThreadMessageDeliveryService = () => threadMessages().delivery,
): ThreadMessagesPort {
  return {
    async listHeldThreads(userId) {
      return delivery().heldThreadIds(userId).mapErr(messageFailure);
    },
    async listHeld(userId, threadId) {
      return delivery().listHeld(userId, threadId).mapErr(messageFailure);
    },
    async send(userId, threadId, messageId) {
      return delivery().release(userId, threadId, messageId).mapErr(messageFailure);
    },
    async discard(userId, threadId, messageId) {
      return delivery().discard(userId, threadId, messageId).mapErr(messageFailure);
    },
    async setDirect(_userId, threadId, direct) {
      return delivery()
        .setDirect(threadId, direct)
        .map(() => ({ direct }))
        .mapErr(messageFailure);
    },
  };
}

export const threadMessagesPort = createThreadMessagesPort();
