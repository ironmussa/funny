/**
 * The owner's decisions on held thread messages (openspec
 * thread-to-thread-messages). Not optimistic: the server decides whether the
 * message was still held (two tabs: one sends, the other is told it was
 * already sent), so the card waits for its answer and records it.
 */
import type { ThreadMessage } from '@funny/shared/contracts/thread-messages';
import type { DomainError } from '@funny/shared/errors';
import type { ResultAsync } from 'neverthrow';

import { threadMessagesApi } from '@/lib/api/thread-messages';
import { createClientLogger } from '@/lib/client-logger';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { refreshHeldThreadMessages, writeThreadMessage } from './queries';

const log = createClientLogger('thread-messages');

function decided(
  threadId: string,
  result: ResultAsync<ThreadMessage, DomainError>,
  action: 'send' | 'discard',
  layer: DataLayer,
): ResultAsync<ThreadMessage, DomainError> {
  return result
    .map((message) => {
      writeThreadMessage(message, layer);
      log.info('thread message decided', { threadId, action, state: message.state });
      return message;
    })
    .mapErr((error) => {
      // Already decided elsewhere: the list is read again to drop it.
      refreshHeldThreadMessages(threadId, layer);
      return error;
    });
}

/** Deliver a held message to the thread's agent. */
export function sendHeldThreadMessage(
  threadId: string,
  messageId: string,
  layer: DataLayer = getDataLayer(),
): ResultAsync<ThreadMessage, DomainError> {
  return decided(threadId, threadMessagesApi.send(threadId, messageId), 'send', layer);
}

/** Discard a held message: it never reaches the thread's agent. */
export function discardHeldThreadMessage(
  threadId: string,
  messageId: string,
  layer: DataLayer = getDataLayer(),
): ResultAsync<ThreadMessage, DomainError> {
  return decided(threadId, threadMessagesApi.discard(threadId, messageId), 'discard', layer);
}
