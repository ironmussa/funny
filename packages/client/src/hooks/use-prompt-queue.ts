import type { QueuedMessage } from '@funny/shared';
import type { DomainError } from '@funny/shared/errors';
import type { ResultAsync } from 'neverthrow';
import { useMemo, type MutableRefObject } from 'react';

import {
  cancelQueuedMessage,
  clearQueue,
  editQueuedMessage,
  pauseQueue,
  reorderQueue,
  resumeQueue,
  sendQueuedNow,
} from '@/data/queue/actions';
import { useLoadedQueue } from '@/data/queue/hooks';
import { toastError } from '@/lib/toast-error';

import { buildPreviewQueue, pickRenderedQueue } from './prompt-queue-patches';

const EMPTY_QUEUED_MESSAGES: QueuedMessage[] = [];

/** What the user can do with the queue. */
export interface QueueControls {
  edit: (messageId: string, content: string) => void;
  remove: (messageId: string) => void;
  /** The ids of every message shown, in their new order. */
  reorder: (messageIds: string[]) => void;
  sendNow: (messageId: string) => void;
  setPaused: (paused: boolean) => void;
  clear: () => void;
}

/** The queue's controls, bound to the latest thread id. */
function useQueueControls(threadIdRef: MutableRefObject<string | undefined>): QueueControls {
  return useMemo(() => {
    const run = async (action: (threadId: string) => ResultAsync<void, DomainError>) => {
      const threadId = threadIdRef.current;
      if (!threadId) return;
      const result = await action(threadId);
      if (result.isErr()) toastError(result.error);
    };
    return {
      edit: (messageId, content) => void run((id) => editQueuedMessage(id, messageId, content)),
      remove: (messageId) => void run((id) => cancelQueuedMessage(id, messageId)),
      reorder: (messageIds) => void run((id) => reorderQueue(id, messageIds)),
      sendNow: (messageId) => void run((id) => sendQueuedNow(id, messageId)),
      setPaused: (paused) => void run((id) => (paused ? pauseQueue(id) : resumeQueue(id))),
      clear: () => void run((id) => clearQueue(id)),
    };
  }, [threadIdRef]);
}

interface UsePromptQueueArgs {
  effectiveThreadId: string | undefined;
  threadIdRef: MutableRefObject<string | undefined>;
}

/** Queue lifecycle for the composer: summary, lazy full fetch, and its controls. */
export function usePromptQueue({ effectiveThreadId, threadIdRef }: UsePromptQueueArgs) {
  const { row, loading } = useLoadedQueue(effectiveThreadId);
  const queuedCount = row?.count ?? 0;
  const queuedNextMessage = row?.next;

  // The loaded list is shown only while it still matches the summary's next
  // message (an event carries only its start); otherwise the preview row stands in until the refetch lands.
  const loaded = row?.messages ?? EMPTY_QUEUED_MESSAGES;
  const current =
    queuedCount > 0 && (!queuedNextMessage || loaded[0]?.content.startsWith(queuedNextMessage))
      ? loaded
      : EMPTY_QUEUED_MESSAGES;

  const queueControls = useQueueControls(threadIdRef);

  return {
    queuedCount,
    queuedMessages: pickRenderedQueue(
      current,
      buildPreviewQueue(effectiveThreadId, queuedCount, queuedNextMessage),
    ),
    queueLoading: loading,
    queuePaused: row?.paused ?? false,
    queueControls,
  };
}
