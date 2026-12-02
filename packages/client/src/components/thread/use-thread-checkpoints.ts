/**
 * Thread-checkpoint actions: fork, rewind, fork-and-rewind.
 *
 * Extracted from use-thread-handlers so messaging concerns (send, follow-up,
 * approve, stop) stay in one hook and code/conversation rewind concerns
 * stay in another. The 3 handlers share the same `forkingMessageId`
 * in-flight guard (they're mutually exclusive — only one can run at a
 * time per thread).
 *
 * Scratch threads MUST be gated at the call-site (ThreadChatView) via
 * `canDoGitOps(thread)` — the API endpoints here all assume a project +
 * repo and the navigation paths point at `/projects/...`.
 */

import { useCallback, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { openThreadBesideInGrid } from '@/components/live-columns/grid-thread-opener';
import { toast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { createClientLogger } from '@/lib/client-logger';
import { buildPath } from '@/lib/url';
import type { ThreadCore } from '@/stores/thread-context';
import { invalidateThreadData } from '@/stores/thread-machine-bridge';
import { invalidateSelectThread, useThreadStore } from '@/stores/thread-store';
import { findPersistedEchoId, isLocalEchoUserMessage } from '@/stores/thread-store-messages';

const log = createClientLogger('ThreadCheckpoints');

interface Refs {
  activeThreadRef: RefObject<ThreadCore | null>;
}

export interface UseThreadCheckpointsResult {
  /** messageId currently being forked/rewound, or null when idle. */
  forkingMessageId: string | null;
  handleFork: (messageId: string) => Promise<void>;
  handleRewind: (messageId: string) => Promise<void>;
  handleForkAndRewind: (messageId: string) => Promise<void>;
}

/** Latest messages read to find the persisted copy of a just-sent message. */
const ECHO_LOOKUP_MESSAGE_LIMIT = 50;

/**
 * The id the server knows a message by. A just-sent prompt is shown under a
 * local id (`optimistic-…` / `dequeued-…`) until the thread is refetched, and
 * the fork / rewind routes answer 404 for it, so the persisted copy is looked
 * up first. Returns the given id unchanged when it is not a local echo.
 */
async function resolvePersistedMessageId(
  threadId: string,
  messageId: string,
): Promise<string | undefined> {
  const local = useThreadStore.getState().threadDataById[threadId]?.messages ?? [];
  const message = local.find((m) => m.id === messageId);
  if (!message || !isLocalEchoUserMessage(message)) return messageId;
  const fresh = await api.getThread(threadId, ECHO_LOOKUP_MESSAGE_LIMIT);
  const persistedId = fresh.isOk()
    ? findPersistedEchoId(local, messageId, fresh.value.messages ?? [])
    : undefined;
  if (!persistedId) {
    log.warn('No persisted copy of a just-sent message', {
      threadId,
      messageId,
      error: fresh.isErr() ? fresh.error.message : undefined,
    });
  }
  return persistedId;
}

/**
 * Show a fresh fork: beside its source in a new grid column when the grid is
 * shown (the user stays in the grid), otherwise in the single thread view.
 */
async function openFork(
  source: ThreadCore,
  forkId: string,
  navigate: (path: string) => void,
): Promise<void> {
  await useThreadStore.getState().loadThreadsForProject(source.projectId);
  if (openThreadBesideInGrid(forkId, source.id)) return;
  useThreadStore.setState({ selectedThreadId: forkId });
  navigate(buildPath(`/projects/${source.projectId}/threads/${forkId}`));
}

export function useThreadCheckpoints(refs: Refs): UseThreadCheckpointsResult {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [forkingMessageId, setForkingMessageId] = useState<string | null>(null);

  const handleFork = useCallback(
    async (messageId: string) => {
      const thread = refs.activeThreadRef.current;
      if (!thread || forkingMessageId) return;
      setForkingMessageId(messageId);
      const progressToast = toast.loading(t('thread.forking'));
      await (async () => {
        const persistedId = await resolvePersistedMessageId(thread.id, messageId);
        if (!persistedId) {
          toast.error(t('thread.messageNotPersisted'));
          return;
        }
        const result = await api.forkThread(thread.id, persistedId);
        if (result.isErr()) {
          log.error('forkThread failed', {
            threadId: thread.id,
            messageId,
            error: result.error.message,
          });
          toast.error(
            result.error.message || t('thread.forkFailed', 'Failed to fork conversation'),
          );
          return;
        }
        const newThread = result.value;
        await openFork(thread, newThread.id, navigate);
        toast.success(t('thread.forkSuccess', 'Forked conversation'));
      })().finally(() => {
        toast.dismiss(progressToast);
        setForkingMessageId(null);
      });
    },
    [forkingMessageId, navigate, refs, t],
  );

  const handleRewind = useCallback(
    async (messageId: string) => {
      const thread = refs.activeThreadRef.current;
      if (!thread || forkingMessageId) return;
      setForkingMessageId(messageId);
      const progressToast = toast.loading(t('thread.rewinding'));
      await (async () => {
        const persistedId = await resolvePersistedMessageId(thread.id, messageId);
        if (!persistedId) {
          toast.error(t('thread.messageNotPersisted'));
          return;
        }
        const result = await api.rewindCode(thread.id, persistedId);
        if (result.isErr()) {
          log.error('rewindCode failed', {
            threadId: thread.id,
            messageId,
            error: result.error.message,
          });
          toast.error(
            result.error.type === 'INTERNAL'
              ? t('thread.rewindFailed', 'Failed to rewind code')
              : t('thread.rewindFailedGeneric', { error: result.error.message }),
          );
          return;
        }
        // Force-refresh the thread so the truncated transcript replaces the
        // current in-memory message list.
        invalidateThreadData(thread.id);
        invalidateSelectThread();
        await useThreadStore.getState().selectThread(thread.id);
        const filesChanged = result.value.rewind.filesChanged?.length ?? 0;
        toast.success(
          t('thread.rewindSuccess', {
            count: filesChanged,
            defaultValue_one: 'Rewound 1 file',
            defaultValue_other: 'Rewound {{count}} files',
            defaultValue: 'Code rewound',
          }),
        );
      })().finally(() => {
        toast.dismiss(progressToast);
        setForkingMessageId(null);
      });
    },
    [forkingMessageId, refs, t],
  );

  const handleForkAndRewind = useCallback(
    async (messageId: string) => {
      const thread = refs.activeThreadRef.current;
      if (!thread || forkingMessageId) return;
      setForkingMessageId(messageId);
      const progressToast = toast.loading(t('thread.forkingAndRewinding'));
      await (async () => {
        const persistedId = await resolvePersistedMessageId(thread.id, messageId);
        if (!persistedId) {
          toast.error(t('thread.messageNotPersisted'));
          return;
        }
        const result = await api.forkAndRewind(thread.id, persistedId);
        if (result.isErr()) {
          log.error('forkAndRewind failed', {
            threadId: thread.id,
            messageId,
            error: result.error.message,
          });
          toast.error(
            result.error.message || t('thread.forkAndRewindFailed', 'Failed to fork and rewind'),
          );
          return;
        }
        const newThread = result.value.thread;
        await openFork(thread, newThread.id, navigate);
        toast.success(t('thread.forkAndRewindSuccess', 'Forked and rewound code'));
      })().finally(() => {
        toast.dismiss(progressToast);
        setForkingMessageId(null);
      });
    },
    [forkingMessageId, navigate, refs, t],
  );

  return { forkingMessageId, handleFork, handleRewind, handleForkAndRewind };
}
