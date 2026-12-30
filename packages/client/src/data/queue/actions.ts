import type { DomainError } from '@funny/shared/errors';
import type { ResultAsync } from 'neverthrow';

import { threadsApi } from '@/lib/api/threads';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import {
  applyQueuePaused,
  applyQueueSummary,
  markQueueListStale,
  orderQueuedMessages,
  patchQueuedMessage,
  removeQueuedMessage,
} from './store';

/**
 * Queue edits. Each waits for the server, then records the confirmed change,
 * but the order, which shows where the user dropped the message at once.
 */

export function editQueuedMessage(
  threadId: string,
  messageId: string,
  content: string,
  layer: DataLayer = getDataLayer(),
): ResultAsync<void, DomainError> {
  return threadsApi
    .updateQueuedMessage(threadId, messageId, content)
    .map(() => patchQueuedMessage(threadId, messageId, content, layer));
}

export function cancelQueuedMessage(
  threadId: string,
  messageId: string,
  layer: DataLayer = getDataLayer(),
): ResultAsync<void, DomainError> {
  return threadsApi
    .cancelQueuedMessage(threadId, messageId)
    .map(({ queuedCount }) => removeQueuedMessage(threadId, messageId, queuedCount, layer));
}

export function pauseQueue(
  threadId: string,
  layer: DataLayer = getDataLayer(),
): ResultAsync<void, DomainError> {
  return threadsApi
    .pauseQueue(threadId)
    .map(({ paused }) => applyQueuePaused(threadId, paused, layer));
}

export function resumeQueue(
  threadId: string,
  layer: DataLayer = getDataLayer(),
): ResultAsync<void, DomainError> {
  return threadsApi.runQueue(threadId).map(() => applyQueuePaused(threadId, false, layer));
}

/** Send one queued message first and at once. The queue's events say when it left. */
export function sendQueuedNow(threadId: string, messageId: string): ResultAsync<void, DomainError> {
  return threadsApi.runQueue(threadId, messageId).map(() => undefined);
}

export function clearQueue(
  threadId: string,
  layer: DataLayer = getDataLayer(),
): ResultAsync<void, DomainError> {
  return threadsApi
    .clearQueue(threadId)
    .map(({ queuedCount }) => applyQueueSummary(threadId, queuedCount, undefined, layer));
}

export function reorderQueue(
  threadId: string,
  messageIds: string[],
  layer: DataLayer = getDataLayer(),
): ResultAsync<void, DomainError> {
  orderQueuedMessages(threadId, messageIds, layer);
  return threadsApi
    .reorderQueue(threadId, messageIds)
    .map(() => undefined)
    .mapErr((error) => {
      // What the server has, not what was dropped.
      markQueueListStale(threadId, layer);
      return error;
    });
}
